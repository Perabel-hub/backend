import { RoomFrames } from './state/frames.js';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { GameOperation } from '../messaging/game-transport.js';
import { ConnectedSocket, OnGatewayInit, MessageBody, OnGatewayDisconnect, OnGatewayConnection, SubscribeMessage, WebSocketGateway, WebSocketServer, } from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Logger, type OnModuleDestroy } from '@nestjs/common';
import type { GameRoom } from './room.types.js';
import { CommunicationLogger } from '../logging/communication-logger.service.js';
import { BackendTokenVerifier } from '../auth/backend-token-verifier.js';
import { RoomsService } from './rooms.service.js';
import { SocketSessions } from './socket-sessions.js';
import { RoomDeadlines } from './room-deadlines.js';
import { BotDriver } from './bot-driver.js';
import { isBot } from './bots.js';
import { IDLE_SWEEP_MS, isInput } from './idle-rooms.js';
@WebSocketGateway({
    cors: {
        origin: (origin, callback) => {
            const allowed = (process.env.FRONTEND_ORIGINS ||
                'http://localhost:3000,http://127.0.0.1:3000,https://perabel.net')
                .split(',')
                .map((item) => item.trim());
            callback(null, !origin || allowed.includes(origin));
        },
    },
})
export class RoomsGateway implements OnGatewayDisconnect, OnGatewayConnection, OnGatewayInit, OnModuleDestroy {
    private readonly frames = new RoomFrames();
    private shuttingDown = false;
    private readonly logger = new Logger(RoomsGateway.name);
    private maintenanceTimer?: ReturnType<typeof setInterval>;
    private idleTimer?: ReturnType<typeof setInterval>;
    private maintenanceQueue: Promise<unknown> = Promise.resolve();
    private maintenanceTickPending = false;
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
    async recoverRoom(@ConnectedSocket() client: Socket) {
        if (client.data.roomOperation)
            return { success: false, message: '방 이동 중이에요.' };
        client.data.roomOperation = true;
        this.frames.forget(client);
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
    private readonly sessions: SocketSessions;
    private readonly deadlines: RoomDeadlines;
    private readonly bots: BotDriver;

    private pulse?: ReturnType<typeof setInterval>;
    private lastMode = '';
    private lastList?: unknown;
    private previous = new Map<string, string>();

    async onModuleInit() {
        const directory = this.roomsService.directory;
        if (!directory) return;
        this.roomsService.maintenance.shared = directory;
        await this.roomsService.restore((account, room, id, deadline) => this.reserve(account, room, id, deadline));
        this.pulse = setInterval(() => {
            if (this.shuttingDown) return;
            try {
                directory.publish(this.sessions.presence());
                const mode = this.roomsService.maintenance.snapshot();
                if (mode.mode !== this.lastMode) {
                    this.server.emit('server:maintenance', mode);
                    this.lastMode = mode.mode;
                }
                this.broadcastList();
                if (directory.routes().live !== directory.slot) {
                    for (const client of this.server.sockets.sockets.values()) {
                        if (!client.data.roomCode && !client.data.roomOperation &&
                            !this.recoveries.has(client.data.userId) &&
                            Date.now() - client.data.connectedAt > 5000) {
                            if (client.handshake.query.delta === '1') client.emit('release:lobby');
                            else client.disconnect(true);
                        }
                    }
                }
            } catch { this.logger.error('Room directory unavailable'); }
        }, 1000);
        this.pulse.unref();
    }

    presence() {
        const local = this.sessions.presence();
        for (const peer of this.roomsService.directory?.peers<typeof local>() ?? []) {
            local.guests += peer.guests;
            local.users.push(...peer.users);
        }
        return local;
    }

    @WebSocketServer()
    server!: Server;
    constructor(
        private readonly roomsService: RoomsService,
        private readonly auth: BackendTokenVerifier,
        communicationLogger: CommunicationLogger,
    ) {
        this.sessions = new SocketSessions(auth, communicationLogger);
        this.deadlines = new RoomDeadlines(roomsService, room => this.broadcastRoom(room), () => this.broadcastList());
        this.bots = new BotDriver(roomsService, room => this.broadcastRoom(room));
    }

    afterInit(server: Server) {
        this.sessions.afterInit(server);
        const directory = this.roomsService.directory;
        if (directory) {
            server.engine.generateId = () => directory.slot + '_' + randomUUID();
            server.use((client, next) => {
                try {
                    const preferred = client.data.userId && directory.owner(client.data.userId);
                    if (preferred && preferred !== directory.slot)
                        return next(new Error('ROOM_OWNER_' + preferred));
                    next();
                } catch { next(new Error('ROOM_DIRECTORY_UNAVAILABLE')); }
            });
        }
        this.maintenanceTimer = setInterval(() => {
            if (this.shuttingDown || this.maintenanceTickPending || this.roomsService.maintenance.snapshot().mode === 'normal') return;
            if (process.env.RELEASE_SLOT && !this.roomsService.directory) {
                try {
                    if (JSON.parse(readFileSync('/state/routes.json', 'utf8')).live !== process.env.RELEASE_SLOT) return;
                } catch { return; }
            }
            this.maintenanceTickPending = true;
            void this.queueMaintenance(() => this.sweepMaintenance()).catch(error => this.logger.error('Maintenance sweep failed', error)).finally(() => { this.maintenanceTickPending = false; });
        }, 1000);
        this.maintenanceTimer.unref();
        this.idleTimer = setInterval(() => {
            if (this.shuttingDown) return;
            void this.queueMaintenance(() => this.sweepIdle()).catch(error => this.logger.error('Idle sweep failed', error));
        }, IDLE_SWEEP_MS);
        this.idleTimer.unref();
    }

    @SubscribeMessage('auth:refresh')
    refreshAuth(@ConnectedSocket() client: Socket, @MessageBody() data: { token?: unknown }) {
        return this.sessions.refreshAuth(client, data);
    }

    handleConnection(client: Socket) {
        this.sessions.handleConnection(client);
        if (!client.data.guest) client.use(([event], next) => {
            if (client.data.roomCode && isInput(event)) this.roomsService.touch(client.data.roomCode);
            next();
        });
        if (client.handshake?.query?.delta === '1') void client.join('delta-v1');
        client.emit('server:maintenance', this.roomsService.maintenance.snapshot());
    }

    private queueMaintenance<T>(task: () => Promise<T>): Promise<T> {
        const next = this.maintenanceQueue.then(task);
        this.maintenanceQueue = next.catch(() => {});
        return next;
    }

    async setMaintenance(locked: boolean) {
        return this.queueMaintenance(async () => {
            const current = this.roomsService.maintenance.snapshot().mode;
            if (!locked || current === 'normal') await this.roomsService.maintenance.set(locked ? 'draining' : 'normal');
            this.server.emit('server:maintenance', this.roomsService.maintenance.snapshot());
            if (locked) await this.sweepMaintenance();
            return this.roomsService.maintenance.snapshot();
        });
    }

    private async sweepMaintenance() {
        if (this.roomsService.maintenance.snapshot().mode === 'normal') return;
        await this.sendAway(this.roomsService.closeInactiveRooms(), 'room:maintenance-closed');
        const directory = this.roomsService.directory;
        if ((!directory || (directory.routes().live === directory.slot && !directory.list().length)) &&
            this.roomsService.activeRooms().length === 0 && this.roomsService.maintenance.snapshot().mode === 'draining') {
            await this.roomsService.maintenance.set('maintenance');
            this.server.emit('server:maintenance', this.roomsService.maintenance.snapshot());
        }
    }

    private async sweepIdle() {
        await this.sendAway(this.roomsService.closeIdleRooms(), 'room:idle-closed');
    }

    /** Takes everybody out of rooms that the server has closed and tells them why. */
    private async sendAway(closed: GameRoom[], event: 'room:maintenance-closed' | 'room:idle-closed') {
        for (const room of closed) {
            this.deadlines.cancel(room.roomCode);
            this.bots.cancel(room.roomCode);
            for (const [account, entry] of this.recoveries) {
                if (entry.roomCode === room.roomCode) {
                    clearTimeout(entry.timer);
                    this.recoveries.delete(account);
                }
            }
            for (const id of this.roomsService.members(room)) {
                const client = this.server.sockets.sockets.get(id);
                if (!client) continue;
                if (client.data.roomCode === room.roomCode) delete client.data.roomCode;
                await client.leave(room.roomCode);
                this.frames.forget(client);
                if (client.connected) {
                    await client.join('lobby');
                    client.emit(event, { roomCode: room.roomCode });
                }
            }
        }
        if (closed.length) this.broadcastList();
    }

    @SubscribeMessage('room:create')
    async create(@ConnectedSocket() client: Socket, @MessageBody() data: {
        name: string;
        maxPlayers: number;
        gameType?: unknown;
        gameOptions?: unknown;
        password?: unknown;
        boardSize?: unknown;
        goHandicap?: unknown;
        goKomi?: unknown;
        goTurnSeconds?: unknown;
        boardTurnSeconds?: unknown;
        gomokuTurnSeconds?: unknown;
        gomokuAllowUndo?: unknown;
        gomokuForbidDoubleThree?: unknown;
    }) {
        const name = typeof data?.name === 'string' ? data.name.trim() : '';
        const maxPlayers = data?.maxPlayers;
        if (!name ||
            name.length > 20 ||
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
        const directory = this.roomsService.directory;
        if (directory && directory.routes().live !== directory.slot)
            return { success: false, owner: directory.routes().live, message: '새 서버로 연결합니다.' };
        client.data.roomOperation = true;
        let roomCode: string | undefined;
        try {
            const room = this.roomsService.create(name, client.id, maxPlayers, data?.gameType, {
                password: data?.password,
                gameOptions: data?.gameOptions,
                boardSize: data?.boardSize,
                goHandicap: data?.goHandicap,
                goKomi: data?.goKomi,
                goTurnSeconds: data?.goTurnSeconds,
                boardTurnSeconds: data?.boardTurnSeconds,
                gomokuTurnSeconds: data?.gomokuTurnSeconds,
                gomokuAllowUndo: data?.gomokuAllowUndo,
                gomokuForbidDoubleThree: data?.gomokuForbidDoubleThree,
            }, client.data.userId as string);
            roomCode = room.roomCode;
            await client.leave('lobby');
            await client.join(roomCode);
            if (!client.connected || !this.roomsService.findOne(roomCode))
                throw new Error('방 생성이 취소되었습니다.');
            client.data.roomCode = roomCode;
            this.broadcastList();
            return { success: true, room: this.roomsService.view(room, client.id) };
        }
        catch (error) {
            if (roomCode) {
                this.roomsService.leave(roomCode, client.id);
                await client.leave(roomCode);
                if (client.connected) await client.join('lobby');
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
    list(@ConnectedSocket() client?: Socket) {
        if (client && !client.data.roomCode)
            void client.join('lobby');
        return this.roomsService.directory?.list() ?? this.roomsService
            .findAll()
            .map((room) => this.roomsService.view(room, undefined, true));
    }

    @SubscribeMessage('room:join')
    async join(@ConnectedSocket() client: Socket, @MessageBody() data: {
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
        const directory = this.roomsService.directory;
        if (directory && !this.roomsService.findOne(roomCode)) {
            const target = directory.list().find(item => item.roomCode === roomCode);
            if (target) return { success: false, owner: target.owner, message: '방 담당 서버로 연결합니다.' };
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
            if (!client.connected || !this.roomsService.findOne(room.roomCode))
                throw new Error('방 입장이 취소되었습니다.');
            client.data.roomCode = room.roomCode;
            this.broadcastRoom(room);
            this.broadcastList();
            return { success: true, room: this.roomsService.view(room, client.id) };
        }
        catch (error) {
            if (joined) {
                this.roomsService.leave(roomCode, client.id);
                await client.leave(roomCode);
                if (client.connected) await client.join('lobby');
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
    async updateProfile(@ConnectedSocket() client: Socket, @MessageBody() data: {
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
    async leave(@ConnectedSocket() client: Socket) {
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
        this.sessions.disconnect(client);
        if (this.shuttingDown && this.roomsService.directory) return;
        if (client.data.guest) return;
        const userId = client.data.userId as string;
        const code = client.data.roomCode as string | undefined;
        const deadline = Date.now() + 60000;
        const room = code
            ? this.roomsService.suspend(code, client.id, deadline)
            : null;
        if (room && !this.shuttingDown) {
            this.reserve(userId, room, client.id, deadline);
            delete client.data.roomCode;
            this.broadcastRoom(room);
            this.broadcastList();
        }
        else
            await this.leaveCurrentRoom(client);
    }
    private reserve(userId: string, room: GameRoom, playerId: string, deadline: number) {
        const timer = setTimeout(() => {
            const entry = this.recoveries.get(userId);
            if (entry?.playerId !== playerId) return;
            this.recoveries.delete(userId);
            const updated = this.roomsService.leave(room.roomCode, playerId);
            if (updated) this.broadcastRoom(updated);
            this.broadcastList();
        }, Math.max(1, deadline - Date.now()));
        timer.unref();
        this.recoveries.set(userId, { roomCode: room.roomCode, playerId, deadline, timer });
    }

    private broadcastList() {
        const rooms = this.list();
        if (!this.roomsService.directory) {
            this.server.to('lobby').emit('room:list', rooms);
            return;
        }
        if (this.lastList === rooms) return;
        this.lastList = rooms;
        const next = new Map(rooms.map(room => [room.roomCode, JSON.stringify(room)] as const));
        const upsert = rooms.filter(room => next.get(room.roomCode) !== this.previous.get(room.roomCode));
        const remove = [...this.previous.keys()].filter(code => !next.has(code));
        if (!upsert.length && !remove.length) return;
        this.previous = next;
        this.server.to('lobby').except('delta-v1').emit('room:list', rooms);
        for (const id of this.server.sockets.adapter.rooms.get('lobby') ?? []) {
            const client = this.server.sockets.sockets.get(id);
            if (client?.rooms.has('delta-v1')) client.emit('room:delta', { upsert, remove });
        }
    }
    private broadcastRoom(room: GameRoom) {
        this.roomsService.persist(room);
        for (const [key, entry] of this.recoveries) {
            if (entry.roomCode === room.roomCode &&
                !room.disconnected?.[entry.playerId]) {
                clearTimeout(entry.timer);
                this.recoveries.delete(key);
            }
        }
        for (const playerId of this.roomsService.members(room)) {
            const view = this.roomsService.view(room, playerId);
            const client = this.roomsService.directory && this.server.sockets.sockets.get(playerId);
            if (client && client.handshake.query.frame === '1') {
                const frame = this.frames.encode(client, view);
                if (frame.full) client.emit('room:update', view, frame.number);
                else client.emit('room:patch', frame.patch);
            } else this.server.to(playerId).emit('room:update', view);
        }
        this.deadlines.schedule(room);
        this.bots.schedule(room);
    }
    onModuleDestroy() {
        this.shuttingDown = true;
        clearInterval(this.maintenanceTimer);
        clearInterval(this.idleTimer);
        clearInterval(this.pulse);
        this.recoveries.forEach((entry) => clearTimeout(entry.timer));
        this.recoveries.clear();
        this.sessions.destroy();
        this.deadlines.destroy();
        this.bots.destroy();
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

    @SubscribeMessage('room:password')
    revealPassword(@ConnectedSocket() client: Socket) {
        try {
            if (client.data.roomOperation) throw new Error('방 이동이 처리 중이에요.');
            return { success: true, password: this.roomsService.revealRoomPassword(client.data.roomCode as string, client.id) };
        } catch (error) {
            return { success: false, message: error instanceof Error ? error.message : '요청에 실패했어요.' };
        }
    }

    @SubscribeMessage('room:settings')
    settings(@ConnectedSocket() client: Socket, @MessageBody() data: {
        settings?: unknown;
    }) {
        return this.action(client, (code) => this.roomsService.configureRoom(code, client.id, data?.settings), true);
    }
    private gameAction(client: Socket, operation: Exclude<GameOperation, 'advance'>, data?: unknown) {
        return this.action(client, code =>
            this.roomsService.gameCommand(code, client.id, operation, data), operation === 'start');
    }

    @SubscribeMessage('gomoku:move')
    gomokuMove(@ConnectedSocket() client: Socket, @MessageBody() data: {
        id?: unknown;
        x?: unknown;
        y?: unknown;
        moveNumber?: unknown;
    }) {
        return this.gameAction(client, 'gomokuMove', data);
    }

    @SubscribeMessage('gomoku:resign')
    gomokuResign(@ConnectedSocket() client: Socket, @MessageBody() data: {
        id?: unknown;
    }) {
        return this.gameAction(client, 'gomokuResign', data);
    }

    @SubscribeMessage('gomoku:undo')
    gomokuUndo(@ConnectedSocket() client: Socket, @MessageBody() data: {
        id?: unknown;
        moveNumber?: unknown;
        action?: unknown;
    }) {
        return this.gameAction(client, 'gomokuUndo', data);
    }

    @SubscribeMessage('gomoku:draw')
    gomokuDraw(@ConnectedSocket() client: Socket, @MessageBody() data: {
        id?: unknown;
        moveNumber?: unknown;
        action?: unknown;
        requestId?: unknown;
    }) {
        return this.gameAction(client, 'gomokuDraw', data);
    }

    @SubscribeMessage('board:move')
    boardMove(@ConnectedSocket() client: Socket, @MessageBody() data: unknown) {
        return this.gameAction(client, 'boardMove', data);
    }

    @SubscribeMessage('board:resign')
    boardResign(@ConnectedSocket() client: Socket, @MessageBody() data: unknown) {
        return this.gameAction(client, 'boardResign', data);
    }

    @SubscribeMessage('table:action')
    tableAction(@ConnectedSocket() client: Socket, @MessageBody() data: unknown) {
        return this.gameAction(client, 'tableAction', data);
    }

    @SubscribeMessage('table:resign')
    tableResign(@ConnectedSocket() client: Socket, @MessageBody() data: { id?: unknown }) {
        return this.action(client, code => this.roomsService.resignTable(code, client.id, data?.id));
    }

    @SubscribeMessage('room:chat')
    chat(@ConnectedSocket() client: Socket, @MessageBody() data: {
        text?: unknown;
        clientMessageId?: unknown;
    }) {
        try {
            if (client.data.roomOperation)
                throw new Error('방 이동 중이에요.');
            if (Date.now() - (client.data.lastChatAt ?? 0) < 700)
                throw new Error('잠시 후 다시 보내 주세요.');
            const update = this.roomsService.chat(client.data.roomCode as string, client.id, data?.text, data?.clientMessageId);
            this.roomsService.persist(this.roomsService.member(update.roomCode, client.id));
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
    role(@ConnectedSocket() client: Socket, @MessageBody() data: {
        role?: unknown;
        seat?: unknown;
        playerId?: unknown;
    }) {
        return this.action(client, (code) => this.roomsService.changeRole(code, client.id, data?.role, data?.playerId ?? client.id, data?.seat), true);
    }

    @SubscribeMessage('room:seat')
    seat(@ConnectedSocket() client: Socket, @MessageBody() data: {
        seat?: unknown;
        playerId?: unknown;
    }) {
        return this.action(client, (code) => this.roomsService.changeSeat(code, client.id, data?.seat, data?.playerId ?? client.id), true);
    }

    @SubscribeMessage('room:swap')
    swap(@ConnectedSocket() client: Socket, @MessageBody() data: {
        playerIds?: unknown;
    }) {
        return this.action(client, (code) => this.roomsService.swapMembers(code, client.id, data?.playerIds), true);
    }

    @SubscribeMessage('room:host')
    transferHost(@ConnectedSocket() client: Socket, @MessageBody() data: {
        playerId?: unknown;
    }) {
        return this.action(client, (code) => this.roomsService.transferHost(code, client.id, data?.playerId), true);
    }

    @SubscribeMessage('room:kick')
    async kick(@ConnectedSocket() client: Socket, @MessageBody() data: {
        playerId?: unknown;
    }) {
        try {
            const room = this.roomsService.hostTarget(client.data.roomCode as string, client.id, data?.playerId);
            if (isBot(data.playerId as string)) {
                this.roomsService.leave(room.roomCode, data.playerId as string);
                this.broadcastRoom(room);
                this.broadcastList();
                return { success: true };
            }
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

    /** Bots fill empty seats of a waiting room. Only its host may add them. */
    @SubscribeMessage('room:bots')
    addBots(@ConnectedSocket() client: Socket, @MessageBody() data?: { fill?: unknown; seat?: unknown; level?: unknown }) {
        return this.action(client, code => this.roomsService.addBots(code, client.id, data?.fill === true, data?.seat, data?.level), true);
    }

    @SubscribeMessage('room:game')
    selectGame(@ConnectedSocket() client: Socket, @MessageBody() data: {
        gameType?: unknown;
    }) {
        return this.action(client, (code) => this.roomsService.selectGame(code, client.id, data?.gameType), true);
    }

    @SubscribeMessage('room:ready')
    ready(@ConnectedSocket() client: Socket, @MessageBody() data: {
        ready?: unknown;
    }) {
        return this.action(client, (code) => this.roomsService.ready(code, client.id, data?.ready));
    }

    @SubscribeMessage('game:start')
    start(@ConnectedSocket() client: Socket, @MessageBody() data?: { together?: unknown }) {
        return this.gameAction(client, 'start', { together: data?.together === true });
    }

    @SubscribeMessage('game:loaded')
    loaded(@ConnectedSocket() client: Socket, @MessageBody() data: { id?: unknown }) {
        return this.action(client, code => this.roomsService.loaded(code, client.id, data?.id));
    }

    @SubscribeMessage('game:stop')
    stop(@ConnectedSocket() client: Socket) {
        return this.action(client, (code) => {
            const room = this.roomsService.member(code, client.id);
            return this.roomsService.isFinished(room)
                ? this.roomsService.returnToRoom(code, client.id)
                : this.roomsService.reset(code, client.id, true);
        }, true);
    }

    @SubscribeMessage('game:return')
    returnToRoom(@ConnectedSocket() client: Socket) {
        return this.action(client, (code) => this.roomsService.returnToRoom(code, client.id), true);
    }

    @SubscribeMessage('game:reset')
    reset(@ConnectedSocket() client: Socket) {
        return this.action(client, (code) => this.roomsService.returnToRoom(code, client.id), true);
    }
    private async leaveCurrentRoom(client: Socket) {
        const roomCode = client.data.roomCode as string | undefined;
        if (!roomCode) {
            return;
        }
        await client.leave(roomCode);
        this.frames.forget(client);
        delete client.data.roomCode;
        if (client.connected)
            await client.join('lobby');
        const room = this.roomsService.leave(roomCode, client.id);
        if (room) {
            this.broadcastRoom(room);
        }
        else {
            this.deadlines.cancel(roomCode);
            this.bots.cancel(roomCode);
        }
        this.broadcastList();
    }
}
