import { ConnectedSocket, OnGatewayInit, MessageBody, OnGatewayDisconnect, OnGatewayConnection, SubscribeMessage, WebSocketGateway, WebSocketServer, } from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import type { OnModuleDestroy } from '@nestjs/common';
import type { GameRoom } from './room.types.js';
import { CommunicationLogger } from '../logging/communication-logger.service.js';
import { BackendTokenVerifier } from '../auth/backend-token-verifier.js';
import { RoomsService } from './rooms.service.js';
import { allowGuestPacket } from './guest-access.js';
@WebSocketGateway({
    cors: {
        origin: (origin, callback) => {
            const allowed = (process.env.FRONTEND_ORIGINS ||
                'http://localhost:3000,http://127.0.0.1:3000,https://front.perabel.net')
                .split(',')
                .map((item) => item.trim());
            callback(null, !origin || allowed.includes(origin));
        },
    },
})
export class RoomsGateway implements OnGatewayDisconnect, OnGatewayConnection, OnGatewayInit, OnModuleDestroy {
    private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
    private shuttingDown = false;
    private readonly recoveries = new Map<string, {
        roomCode: string;
        playerId: string;
        deadline: number;
        timer: ReturnType<typeof setTimeout>;
    }>();
    private async recover(client: Socket) {
        const key = client.data.userId as string;
        const entry = this.recoveries.get(key);
        if (!entry)
            return null;
        const current = this.roomsService.findOne(entry.roomCode);
        if (entry.deadline <= Date.now() ||
            !current?.disconnected?.[entry.playerId])
            return null;
        this.roomsService.assertJoinAllowed(entry.roomCode, key);
        await client.join(entry.roomCode);
        if (!client.connected)
            return null;
        let room: GameRoom;
        try {
            this.roomsService.assertJoinAllowed(entry.roomCode, key);
            room = this.roomsService.resume(entry.roomCode, entry.playerId, client.id);
        } catch (error) {
            await client.leave(entry.roomCode);
            throw error;
        }
        clearTimeout(entry.timer);
        this.recoveries.delete(key);
        client.data.roomCode = room.roomCode;
        await client.leave('lobby');
        this.broadcastRoom(room);
        this.broadcastList();
        return room;
    }
    @SubscribeMessage('room:recover')
    async recoverRoom(
    @ConnectedSocket()
    client: Socket) {
        if (client.data.roomOperation)
            return { success: false, message: '방 이동 중이에요.' };
        client.data.roomOperation = true;
        try {
            const room = client.data.roomCode
                ? this.roomsService.member(client.data.roomCode, client.id)
                : await this.recover(client);
            return {
                success: true,
                room: room ? this.roomsService.view(room, client.id) : null,
            };
        }
        catch {
            return { success: false, message: '대국에 복귀하지 못했어요.' };
        }
        finally {
            delete client.data.roomOperation;
        }
    }
    private readonly accountConnections = new Map<string, Socket>();
    private readonly guestConnections = new Set<string>();
    presence() {
        return {
            guests: this.guestConnections.size,
            users: [...this.accountConnections.values()].filter(client => client.connected).map(client => ({
                userId: client.data.userId as string,
                roomCode: (client.data.roomCode as string | undefined) ?? null,
                connectedAt: client.data.connectedAt as number,
            })),
        };
    }
    @WebSocketServer()
    server!: Server;
    constructor(private readonly roomsService: RoomsService, private readonly auth: BackendTokenVerifier, private readonly communicationLogger: CommunicationLogger) { }
    private readonly authTimers = new Map<string, ReturnType<typeof setTimeout>>();
    afterInit(server: Server) {
        server.use((client, next) => {
            if (client.handshake.auth?.guest === true && !client.handshake.auth?.token) {
                client.data.guest = true;
                next();
                return;
            }
            void this.auth
                .verify(client.handshake.auth?.token)
                .then((identity) => {
                Object.assign(client.data, identity);
                next();
            })
                .catch(() => next(new Error('UNAUTHORIZED')));
        });
    }
    private expireAt(client: Socket, expiresAt: number) {
        clearTimeout(this.authTimers.get(client.id));
        const timer = setTimeout(() => {
            if (expiresAt <= Date.now()) {
                client.emit('auth:expired');
                client.disconnect(true);
                return;
            }
            const token = client.handshake.auth?.token;
            void this.auth
                .verify(token)
                .then((identity) => {
                if (client.connected && token === client.handshake.auth?.token)
                    this.expireAt(client, identity.expiresAt);
            })
                .catch(() => {
                if (client.connected && token === client.handshake.auth?.token) {
                    client.emit('auth:expired');
                    client.disconnect(true);
                }
            });
        }, Math.max(1, Math.min(5000, expiresAt - Date.now())));
        timer.unref();
        this.authTimers.set(client.id, timer);
    }
    @SubscribeMessage('auth:refresh')
    async refreshAuth(
    @ConnectedSocket()
    client: Socket, 
    @MessageBody()
    data: {
        token?: unknown;
    }) {
        try {
            const identity = await this.auth.verify(data?.token);
            if (identity.sessionId !== client.data.sessionId ||
                identity.userId !== client.data.userId)
                throw new Error('Session changed');
            client.handshake.auth.token = data.token;
            Object.assign(client.data, identity);
            this.expireAt(client, identity.expiresAt);
            return { success: true };
        }
        catch {
            client.emit('auth:expired');
            client.disconnect(true);
            return { success: false };
        }
    }
    handleConnection(client: Socket) {
        client.data.connectedAt = Date.now();
        if (client.data.guest) {
            this.guestConnections.add(client.id);
            client.use((packet, next) => allowGuestPacket(packet, next));
            void client.join('lobby');
            return;
        }
        const userId = client.data.userId as string;
        const previous = this.accountConnections.get(userId);
        this.accountConnections.set(userId, client);
        if (previous && previous !== client) {
            previous.emit('auth:replaced');
            previous.disconnect(true);
        }
        this.expireAt(client, client.data.expiresAt as number);
        client.use((_packet, next) => {
            const token = client.handshake.auth?.token;
            void this.auth
                .verify(token)
                .then(() => {
                if (client.connected)
                    next();
            })
                .catch(() => {
                // A renewal can finish while an older validation request is in flight.
                if (token !== client.handshake.auth?.token) {
                    void this.auth
                        .verify(client.handshake.auth?.token)
                        .then(() => {
                        if (client.connected)
                            next();
                    })
                        .catch(() => {
                        client.emit('auth:expired');
                        client.disconnect(true);
                    });
                }
                else {
                    client.emit('auth:expired');
                    client.disconnect(true);
                }
            });
        });
        this.communicationLogger.socket(client);
    }
    @SubscribeMessage('room:create')
    async create(
    @ConnectedSocket()
    client: Socket, 
    @MessageBody()
    data: {
        name: string;
        maxPlayers: number;
        gameType?: unknown;
        password?: unknown;
        boardSize?: unknown;
        gomokuTurnSeconds?: unknown;
        gomokuAllowUndo?: unknown;
        gomokuForbidDoubleThree?: unknown;
    }) {
        const name = typeof data?.name === 'string' ? data.name.trim() : '';
        const maxPlayers = data?.maxPlayers;
        if (!name ||
            name.length > 50 ||
            !Number.isInteger(maxPlayers) ||
            maxPlayers < 2 ||
            maxPlayers > 16) {
            return { success: false, message: 'The room settings are incorrect' };
        }
        if (client.data.roomCode || client.data.roomOperation) {
            return {
                success: false,
                message: 'You are already participating in another room',
            };
        }
        if (this.recoveries.has(client.data.userId as string))
            return {
                success: false,
                message: '진행 중인 대국에 먼저 복귀해 주세요.',
            };
        client.data.roomOperation = true;
        let roomCode: string | undefined;
        try {
            const room = this.roomsService.create(name, client.id, maxPlayers, data?.gameType, {
                password: data?.password,
                boardSize: data?.boardSize,
                gomokuTurnSeconds: data?.gomokuTurnSeconds,
                gomokuAllowUndo: data?.gomokuAllowUndo,
                gomokuForbidDoubleThree: data?.gomokuForbidDoubleThree,
            });
            roomCode = room.roomCode;
            await client.leave('lobby');
            await client.join(roomCode);
            if (!client.connected)
                throw new Error('Client disconnected');
            client.data.roomCode = roomCode;
            this.broadcastList();
            return { success: true, room: this.roomsService.view(room, client.id) };
        }
        catch (error) {
            if (roomCode) {
                this.roomsService.leave(roomCode, client.id);
                await client.leave(roomCode);
            }
            return {
                success: false,
                message: error instanceof Error ? error.message : 'Failed to create',
            };
        }
        finally {
            delete client.data.roomOperation;
        }
    }
    @SubscribeMessage('room:list')
    list(
    @ConnectedSocket()
    client?: Socket) {
        if (client && !client.data.roomCode)
            void client.join('lobby');
        return this.roomsService
            .findAll()
            .map((room) => this.roomsService.view(room, undefined, true));
    }
    @SubscribeMessage('room:join')
    async join(
    @ConnectedSocket()
    client: Socket, 
    @MessageBody()
    data: {
        roomCode: string;
        password?: unknown;
    }) {
        if (client.data.roomCode || client.data.roomOperation) {
            return {
                success: false,
                message: 'You are already participating in another room',
            };
        }
        const roomCode = typeof data?.roomCode === 'string'
            ? data.roomCode.trim().toUpperCase()
            : '';
        if (!/^(?:[1-9]\d{0,18}|[A-Z0-9]{6})$/.test(roomCode)) {
            return { success: false, message: 'Invalid room code' };
        }
        client.data.roomOperation = true;
        let joined = false;
        try {
            this.roomsService.assertJoinAllowed(roomCode, client.data.userId as string);
            if (this.roomsService.findOne(roomCode)?.hasPassword &&
                Date.now() - (client.data.lastJoinAt ?? 0) < 500)
                throw new Error('잠시 후 다시 입장해 주세요.');
            client.data.lastJoinAt = Date.now();
            const reservation = this.recoveries.get(client.data.userId as string);
            if (reservation &&
                reservation.roomCode !== roomCode &&
                reservation.deadline > Date.now())
                throw new Error('진행 중인 대국에 먼저 복귀해 주세요.');
            const recovered = await this.recover(client);
            const room = recovered ??
                this.roomsService.join(roomCode, client.id, data?.password, client.data.userId as string);
            joined = true;
            await client.leave('lobby');
            await client.join(room.roomCode);
            if (!client.connected)
                throw new Error('Client disconnected');
            client.data.roomCode = room.roomCode;
            this.broadcastRoom(room);
            this.broadcastList();
            return { success: true, room: this.roomsService.view(room, client.id) };
        }
        catch (error) {
            if (joined) {
                this.roomsService.leave(roomCode, client.id);
                await client.leave(roomCode);
            }
            return {
                success: false,
                message: error instanceof Error ? error.message : 'Failed to join',
            };
        }
        finally {
            delete client.data.roomOperation;
        }
    }
    @SubscribeMessage('room:profile')
    async updateProfile(
    @ConnectedSocket()
    client: Socket, 
    @MessageBody()
    data: {
        profile?: unknown;
    }) {
        try {
            const roomCode = client.data.roomCode;
            const account = await this.auth.profile(client.data.userId);
            if (!client.connected || roomCode !== client.data.roomCode) throw new Error("Room changed");
            const room = this.roomsService.updateMemberProfile(roomCode, client.id, { name: account.nickname || "나", photo: account.photo || "" }, true);
            this.broadcastRoom(room);
            return { success: true };
        }
        catch (error) {
            return {
                success: false,
                message: error instanceof Error
                    ? error.message
                    : '프로필을 저장하지 못했어요.',
            };
        }
    }
    @SubscribeMessage('room:leave')
    async leave(
    @ConnectedSocket()
    client: Socket) {
        if (client.data.roomOperation) {
            return { success: false, message: 'A room operation is in progress' };
        }
        client.data.roomOperation = true;
        try {
            await this.leaveCurrentRoom(client);
            return { success: true };
        }
        finally {
            delete client.data.roomOperation;
        }
    }
    async handleDisconnect(client: Socket) {
        if (client.data.guest) { this.guestConnections.delete(client.id); return; }
        const userId = client.data.userId as string;
        if (this.accountConnections.get(userId) === client)
            this.accountConnections.delete(userId);
        clearTimeout(this.authTimers.get(client.id));
        this.authTimers.delete(client.id);
        const code = client.data.roomCode as string | undefined;
        const deadline = Date.now() + 60000;
        const room = code
            ? this.roomsService.suspend(code, client.id, deadline)
            : null;
        if (room && !this.shuttingDown) {
            const timer = setTimeout(() => {
                const entry = this.recoveries.get(userId);
                if (!entry || entry.playerId !== client.id)
                    return;
                this.recoveries.delete(userId);
                const updated = this.roomsService.leave(room.roomCode, client.id);
                if (updated)
                    this.broadcastRoom(updated);
                this.broadcastList();
            }, 60000);
            timer.unref();
            this.recoveries.set(userId, {
                roomCode: room.roomCode,
                playerId: client.id,
                deadline,
                timer,
            });
            delete client.data.roomCode;
            this.broadcastRoom(room);
            this.broadcastList();
        }
        else
            await this.leaveCurrentRoom(client);
    }
    private broadcastList() {
        this.server.to('lobby').emit('room:list', this.list());
    }
    private broadcastRoom(room: GameRoom) {
        for (const [key, entry] of this.recoveries) {
            if (entry.roomCode === room.roomCode &&
                !room.disconnected?.[entry.playerId]) {
                clearTimeout(entry.timer);
                this.recoveries.delete(key);
            }
        }
        for (const playerId of this.roomsService.members(room)) {
            const view = this.roomsService.view(room, playerId);
            this.server.to(playerId).emit('room:update', view);
        }
        clearTimeout(this.timers.get(room.roomCode));
        this.timers.delete(room.roomCode);
        const endsAt = !Object.keys(room.disconnected ?? {}).length
            ? room.gameType === 'gomoku'
                ? room.gomoku?.endsAt
                : room.poker?.endsAt
            : undefined;
        if (!this.shuttingDown && endsAt) {
            const timer = setTimeout(async () => {
                this.timers.delete(room.roomCode);
                const previousStatus = room.status;
                let updated: GameRoom | undefined;
                try {
                    updated = await this.roomsService.gameCommand(room.roomCode, '', 'advance');
                }
                catch {
                    // An unavailable worker must not drop the authoritative turn deadline.
                    if (!this.shuttingDown && this.roomsService.findOne(room.roomCode) === room) {
                        const retry = setTimeout(() => this.broadcastRoom(room), 1000);
                        retry.unref();
                        this.timers.set(room.roomCode, retry);
                    }
                    return;
                }
                if (updated)
                    this.broadcastRoom(updated);
                else
                    for (const [key, entry] of this.recoveries) {
                        if (entry.roomCode === room.roomCode) {
                            clearTimeout(entry.timer);
                            this.recoveries.delete(key);
                        }
                    }
                if (!updated || previousStatus !== updated.status)
                    this.broadcastList();
            }, Math.max(1, endsAt - Date.now()));
            timer.unref();
            this.timers.set(room.roomCode, timer);
        }
    }
    onModuleDestroy() {
        this.shuttingDown = true;
        this.recoveries.forEach((entry) => clearTimeout(entry.timer));
        this.recoveries.clear();
        this.accountConnections.clear();
        this.guestConnections.clear();
        this.authTimers.forEach(clearTimeout);
        this.authTimers.clear();
        this.timers.forEach(clearTimeout);
        this.timers.clear();
    }
    private async action(client: Socket, operation: (roomCode: string) => GameRoom | Promise<GameRoom>, listChanged = false) {
        try {
            if (client.data.roomOperation)
                throw new Error('방 이동이 처리 중이에요.');
            const room = await operation(client.data.roomCode as string);
            this.broadcastRoom(room);
            if (listChanged)
                this.broadcastList();
            return { success: true };
        }
        catch (error) {
            return {
                success: false,
                message: error instanceof Error ? error.message : '요청에 실패했어요.',
            };
        }
    }
    @SubscribeMessage('room:settings')
    settings(
    @ConnectedSocket()
    client: Socket, 
    @MessageBody()
    data: {
        settings?: unknown;
    }) {
        return this.action(client, (code) => this.roomsService.configureRoom(code, client.id, data?.settings), true);
    }
    @SubscribeMessage('gomoku:move')
    gomokuMove(
    @ConnectedSocket()
    client: Socket, 
    @MessageBody()
    data: {
        id?: unknown;
        x?: unknown;
        y?: unknown;
        moveNumber?: unknown;
    }) {
        return this.action(client, (code) => this.roomsService.gameCommand(code, client.id, 'gomokuMove', data));
    }
    @SubscribeMessage('gomoku:resign')
    gomokuResign(
    @ConnectedSocket()
    client: Socket, 
    @MessageBody()
    data: {
        id?: unknown;
    }) {
        return this.action(client, (code) => this.roomsService.gameCommand(code, client.id, 'gomokuResign', data));
    }
    @SubscribeMessage('gomoku:undo')
    gomokuUndo(
    @ConnectedSocket()
    client: Socket, 
    @MessageBody()
    data: {
        id?: unknown;
        moveNumber?: unknown;
        action?: unknown;
    }) {
        return this.action(client, (code) => this.roomsService.gameCommand(code, client.id, 'gomokuUndo', data));
    }
    @SubscribeMessage('gomoku:draw')
    gomokuDraw(@ConnectedSocket() client: Socket, @MessageBody() data: {
        id?: unknown;
        moveNumber?: unknown;
        action?: unknown;
        requestId?: unknown;
    }) {
        return this.action(client, (code) => this.roomsService.gameCommand(code, client.id, 'gomokuDraw', data));
    }
    @SubscribeMessage('poker:action')
    pokerAction(
    @ConnectedSocket()
    client: Socket, 
    @MessageBody()
    data: {
        id?: unknown;
        action?: unknown;
        amount?: unknown;
    }) {
        return this.action(client, (code) => this.roomsService.gameCommand(code, client.id, 'pokerAction', data));
    }
    @SubscribeMessage('board:move')
    boardMove(
    @ConnectedSocket()
    client: Socket, 
    @MessageBody()
    data: unknown) {
        return this.action(client, code => this.roomsService.gameCommand(code, client.id, 'boardMove', data));
    }
    @SubscribeMessage('board:resign')
    boardResign(
    @ConnectedSocket()
    client: Socket, 
    @MessageBody()
    data: unknown) {
        return this.action(client, code => this.roomsService.gameCommand(code, client.id, 'boardResign', data));
    }
    @SubscribeMessage('room:chat')
    chat(
    @ConnectedSocket()
    client: Socket, 
    @MessageBody()
    data: {
        text?: unknown;
        clientMessageId?: unknown;
    }) {
        try {
            if (client.data.roomOperation)
                throw new Error('방 이동 중이에요.');
            if (Date.now() - (client.data.lastChatAt ?? 0) < 700)
                throw new Error('잠시 후 다시 보내 주세요.');
            const update = this.roomsService.chat(client.data.roomCode as string, client.id, data?.text, data?.clientMessageId);
            client.data.lastChatAt = Date.now();
            this.server.to(update.roomCode).emit('room:chat', update);
            return { success: true, roomCode: update.roomCode, message: update.message };
        }
        catch (error) {
            return {
                success: false,
                message: error instanceof Error ? error.message : '전송에 실패했어요.',
            };
        }
    }
    @SubscribeMessage('room:role')
    role(
    @ConnectedSocket()
    client: Socket, 
    @MessageBody()
    data: {
        role?: unknown;
        seat?: unknown;
        playerId?: unknown;
    }) {
        return this.action(client, (code) => this.roomsService.changeRole(code, client.id, data?.role, data?.playerId ?? client.id, data?.seat), true);
    }
    @SubscribeMessage('room:seat')
    seat(
    @ConnectedSocket()
    client: Socket, 
    @MessageBody()
    data: {
        seat?: unknown;
        playerId?: unknown;
    }) {
        return this.action(client, (code) => this.roomsService.changeSeat(code, client.id, data?.seat, data?.playerId ?? client.id), true);
    }
    @SubscribeMessage('room:host')
    transferHost(
    @ConnectedSocket()
    client: Socket, 
    @MessageBody()
    data: {
        playerId?: unknown;
    }) {
        return this.action(client, (code) => this.roomsService.transferHost(code, client.id, data?.playerId), true);
    }
    @SubscribeMessage('room:kick')
    async kick(
    @ConnectedSocket()
    client: Socket, 
    @MessageBody()
    data: {
        playerId?: unknown;
    }) {
        try {
            const room = this.roomsService.hostTarget(client.data.roomCode as string, client.id, data?.playerId);
            const target = this.server.sockets.sockets.get(data.playerId as string);
            if (!target || target.data.roomCode !== room.roomCode || target.data.roomOperation)
                throw new Error('지금은 내보낼 수 없어요.');
            target.data.roomOperation = true;
            try {
                this.roomsService.blockKickedAccount(room.roomCode, client.id, target.id, target.data.userId as string);
                await this.leaveCurrentRoom(target);
                target.emit('room:kicked', { roomCode: room.roomCode });
            }
            finally {
                delete target.data.roomOperation;
            }
            return { success: true };
        }
        catch (error) {
            return {
                success: false,
                message: error instanceof Error ? error.message : '강퇴에 실패했어요.',
            };
        }
    }
    @SubscribeMessage('room:game')
    selectGame(
    @ConnectedSocket()
    client: Socket, 
    @MessageBody()
    data: {
        gameType?: unknown;
    }) {
        return this.action(client, (code) => this.roomsService.selectGame(code, client.id, data?.gameType), true);
    }
    @SubscribeMessage('room:ready')
    ready(
    @ConnectedSocket()
    client: Socket, 
    @MessageBody()
    data: {
        ready?: unknown;
    }) {
        return this.action(client, (code) => this.roomsService.ready(code, client.id, data?.ready));
    }
    @SubscribeMessage('game:start')
    start(
    @ConnectedSocket()
    client: Socket) {
        return this.action(client, (code) => this.roomsService.gameCommand(code, client.id, 'start'), true);
    }
    @SubscribeMessage('game:stop')
    stop(
    @ConnectedSocket()
    client: Socket) {
        return this.action(client, (code) => {
            const room = this.roomsService.member(code, client.id);
            return this.roomsService.isFinished(room)
                ? this.roomsService.returnToRoom(code, client.id)
                : this.roomsService.reset(code, client.id, true);
        }, true);
    }
    @SubscribeMessage('game:return')
    returnToRoom(
    @ConnectedSocket()
    client: Socket) {
        return this.action(client, (code) => this.roomsService.returnToRoom(code, client.id), true);
    }
    @SubscribeMessage('game:reset')
    reset(
    @ConnectedSocket()
    client: Socket) {
        return this.action(client, (code) => this.roomsService.returnToRoom(code, client.id), true);
    }
    private async leaveCurrentRoom(client: Socket) {
        const roomCode = client.data.roomCode as string | undefined;
        if (!roomCode) {
            return;
        }
        await client.leave(roomCode);
        delete client.data.roomCode;
        if (client.connected)
            await client.join('lobby');
        const room = this.roomsService.leave(roomCode, client.id);
        if (room) {
            this.broadcastRoom(room);
        }
        else {
            clearTimeout(this.timers.get(roomCode));
            this.timers.delete(roomCode);
        }
        this.broadcastList();
    }
}
