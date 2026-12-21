import { syncGomokuSeats } from '../games/gomoku/gomoku-seats.js';
import type { GameRoom } from './room.types.js';
import { GomokuEngine } from '../games/gomoku/gomoku.engine.js';
import { PokerEngine } from '../games/poker/poker.engine.js';
import { Injectable, Optional } from '@nestjs/common';
import { BoardEngine } from '../games/board/board.engine.js';
import { isBoardGame, isGameType } from '../games/catalog.js';
import { GameTransport, type GameOperation, type GameRequest } from '../messaging/game-transport.js';
import { randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto';
import { nextSnowflakeId } from '../ids/snowflake.js';
@Injectable()
export class RoomsService {
    constructor(
    @Optional()
    private readonly transport?: GameTransport) { }
    private readonly boardEngine = new BoardEngine();
    private readonly inFlight = new Set<string>();
    private fingerprint(room: GameRoom) {
        const { chat: _chat, memberProfiles: _profiles, ...state } = room;
        return JSON.stringify(state);
    }
    async gameCommand(code: string, actor: string, operation: GameOperation, data?: unknown) {
        const room = operation === 'advance' ? this.findOne(code) : this.member(code, actor);
        if (!room)
            throw new Error('방을 찾을 수 없습니다.');
        if (this.inFlight.has(code))
            throw new Error('이전 게임 요청을 처리 중이에요.');
        // Chat and profile photos stay on the central server; omit them before cloning.
        const { chat: _chat, memberProfiles: _profiles, ...gameState } = room;
        const snapshot = structuredClone({ ...gameState, chat: [], memberProfiles: {} });
        const request: GameRequest = { version: 1, gameType: room.gameType, operation, room: snapshot, actor, data };
        // Pure snapshot execution is used only by unit tests without an injected transport.
        if (process.env.NODE_ENV === 'test' && !this.transport) {
            const updated = this.executeSnapshot(request);
            const { chat: _chat, memberProfiles: _profiles, ...state } = updated;
            Object.assign(room, state);
            return room;
        }
        this.inFlight.add(code);
        const before = this.fingerprint(room);
        try {
            if (!this.transport)
                throw new Error('NATS game transport is required.');
            const updated = await this.transport.request(request);
            if (this.findOne(code) !== room || before !== this.fingerprint(room))
                throw new Error('방 상태가 변경되었습니다. 다시 시도해 주세요.');
            // Preserve chat/profile edits received while the worker was computing a move.
            const { chat: _chat, memberProfiles: _profiles, ...state } = updated;
            Object.assign(room, state);
            return room;
        }
        finally {
            this.inFlight.delete(code);
        }
    }
    executeSnapshot(request: GameRequest): GameRoom {
        const room = structuredClone(request.room);
        const service = new RoomsService();
        service.rooms.set(room.roomCode, room);
        const { operation, actor, data } = request;
        switch (operation) {
            case 'start': return service.start(room.roomCode, actor);
            case 'gomokuMove': return service.gomokuMove(room.roomCode, actor, data as Parameters<GomokuEngine['move']>[2]);
            case 'gomokuResign': return service.gomokuResign(room.roomCode, actor, data as {
                id?: unknown;
            });
            case 'gomokuUndo': return service.gomokuUndo(room.roomCode, actor, data as Parameters<GomokuEngine['undo']>[2]);
            case 'gomokuDraw': return service.gomokuDraw(room.roomCode, actor, data as Parameters<GomokuEngine['draw']>[2]);
            case 'pokerAction': return service.pokerAction(room.roomCode, actor, data as Parameters<PokerEngine['action']>[2]);
            case 'boardMove': return service.boardEngine.move(room, actor, data as Parameters<BoardEngine['move']>[2]);
            case 'boardResign': return service.boardEngine.resign(room, actor, data as {
                id?: unknown;
            });
            case 'advance': return service.advance(room.roomCode) ?? room;
            default: throw new Error('지원하지 않는 게임 명령입니다.');
        }
    }
    private readonly engine = new PokerEngine();
    private readonly gomokuEngine = new GomokuEngine();
    gomokuMove(code: string, actor: string, data: Parameters<GomokuEngine['move']>[2]) {
        const room = this.member(code, actor);
        this.assertConnected(room);
        return this.gomokuEngine.move(room, actor, data);
    }
    gomokuResign(code: string, actor: string, data: {
        id?: unknown;
    }) {
        const room = this.member(code, actor);
        return this.gomokuEngine.resign(room, actor, data);
    }
    gomokuUndo(code: string, actor: string, data: Parameters<GomokuEngine['undo']>[2]) {
        const room = this.member(code, actor);
        this.assertConnected(room);
        return this.gomokuEngine.undo(room, actor, data);
    }
    gomokuDraw(code: string, actor: string, data: Parameters<GomokuEngine['draw']>[2]) {
        const room = this.member(code, actor);
        this.assertConnected(room);
        return this.gomokuEngine.draw(room, actor, data);
    }
    // Account IDs, not socket IDs; never included in room views or worker snapshots.
    private readonly kickedAccounts = new Map<string, Set<string>>();
    assertJoinAllowed(roomCode: string, accountId: string) {
        if (this.kickedAccounts.get(roomCode)?.has(accountId))
            throw new Error('이 방에서 강퇴되어 다시 입장할 수 없습니다.');
    }
    blockKickedAccount(roomCode: string, actor: string, target: string, accountId: string) {
        this.hostTarget(roomCode, actor, target);
        if (typeof accountId !== 'string' || !accountId)
            throw new Error('참가자의 계정을 확인할 수 없습니다.');
        const blocked = this.kickedAccounts.get(roomCode) ?? new Set<string>();
        blocked.add(accountId);
        this.kickedAccounts.set(roomCode, blocked);
    }
    private readonly passwords = new Map<string, {
        salt: string;
        hash: Buffer;
    }>();
    private readonly pausedAt = new Map<string, number>();
    private password(value: unknown) {
        if (typeof value !== 'string' || value.length > 32)
            throw new Error('비밀번호는 최대 32자로 입력해 주세요.');
        if (!value)
            return null;
        const salt = randomBytes(16).toString('hex');
        return { salt, hash: scryptSync(value, salt, 32) };
    }
    private checkSize(value: unknown) {
        if (![9, 13, 15, 19].includes(Number(value)) || typeof value !== 'number')
            throw new Error('판 크기는 9, 13, 15, 19 중에서 선택해 주세요.');
        return value as number;
    }
    private checkTurnSeconds(value: unknown) {
        if (!Number.isInteger(value) ||
            (value !== 0 && (Number(value) < 15 || Number(value) > 180)))
            throw new Error('착수 시간은 15~180초 또는 무제한으로 설정해 주세요.');
        return value as number;
    }
    private checkAllowUndo(value: unknown) {
        if (typeof value !== 'boolean')
            throw new Error('무르기 허용 여부를 확인해 주세요.');
        return value;
    }
    isFinished(room: GameRoom) {
        return (room.status === 'playing' &&
            (room.boardGame?.phase ?? (room.gameType === 'gomoku' ? room.gomoku?.phase : room.poker?.phase)) ===
                'finished');
    }
    private reconcileReturns(room: GameRoom) {
        if (this.isFinished(room) &&
            this.members(room).every((id) => room.returnedIds?.includes(id)))
            return this.clearGame(room);
        return room;
    }
    returnToRoom(code: string, actor: string) {
        const room = this.member(code, actor);
        if (room.status === 'watting')
            return room;
        if (!this.isFinished(room))
            throw new Error('게임 종료 후 대기실로 돌아갈 수 있어요.');
        room.returnedIds ??= [];
        if (!room.returnedIds.includes(actor))
            room.returnedIds.push(actor);
        return this.reconcileReturns(room);
    }
    private assertConnected(room: GameRoom) {
        if (Object.keys(room.disconnected ?? {}).length)
            throw new Error('참가자의 재접속을 기다리고 있어요.');
    }
    suspend(code: string, id: string, deadline = Date.now() + 60000) {
        const room = this.findOne(code);
        if (room?.gameType === 'gomoku' &&
            !Object.keys(room.disconnected ?? {}).length)
            this.gomokuEngine.advance(room);
        if (!room ||
            !this.members(room).includes(id) ||
            (room.status === 'playing' &&
                !room.players.includes(id) &&
                !this.isFinished(room)))
            return null;
        if (room.status === 'playing' &&
            !Object.keys(room.disconnected ?? {}).length) {
            const pausedAt = Date.now();
            this.pausedAt.set(code, pausedAt);
            if (room.gomoku?.phase === 'playing')
                room.gomoku.pausedAt = pausedAt;
        }
        room.disconnected ??= {};
        room.disconnected[id] = deadline;
        return room;
    }
    resume(code: string, oldId: string, newId: string) {
        const room = this.findOne(code);
        if (!room ||
            !room.disconnected?.[oldId] ||
            room.disconnected[oldId] <= Date.now())
            throw new Error('복귀 대기 시간이 지났어요.');
        // Replace socket identity everywhere, including private poker maps and turn ownership.
        const replace = (value: unknown): unknown => {
            if (value === oldId)
                return newId;
            if (Array.isArray(value))
                return value.map(replace);
            if (value && typeof value === 'object')
                return Object.fromEntries(Object.entries(value).map(([key, item]) => [
                    key === oldId ? newId : key,
                    replace(item),
                ]));
            return value;
        };
        room.players = room.players.map((id) => (id === oldId ? newId : id));
        room.spectatorIds = room.spectatorIds.map((id) => id === oldId ? newId : id);
        room.returnedIds = (room.returnedIds ?? []).map((id) => id === oldId ? newId : id);
        room.readyPlayerIds = room.readyPlayerIds.map((id) => id === oldId ? newId : id);
        if (room.hostId === oldId)
            room.hostId = newId;
        room.chat = room.chat.map((message) => ({
            ...message,
            playerId: message.playerId === oldId ? newId : message.playerId,
        }));
        room.memberProfiles = replace(room.memberProfiles ?? {}) as GameRoom['memberProfiles'];
        room.gomokuSeats = replace(room.gomokuSeats) as GameRoom['gomokuSeats'];
        room.disconnected = replace(room.disconnected) as Record<string, number>;
        room.gomoku = replace(room.gomoku) as GameRoom['gomoku'];
        room.poker = replace(room.poker) as GameRoom['poker'];
        room.boardGame = replace(room.boardGame) as GameRoom['boardGame'];
        delete room.disconnected![newId];
        this.unpause(room);
        return room;
    }
    private unpause(room: GameRoom) {
        if (Object.keys(room.disconnected ?? {}).length)
            return;
        const since = this.pausedAt.get(room.roomCode);
        if (since !== undefined && room.poker?.endsAt)
            room.poker.endsAt += Date.now() - since;
        if (since !== undefined && room.gomoku?.endsAt)
            room.gomoku.endsAt += Date.now() - since;
        if (room.gomoku) {
            if (since !== undefined) {
                const until = room.gomoku.finishedAt ?? Date.now();
                room.gomoku.pausedDurationMs = (room.gomoku.pausedDurationMs ?? 0) + Math.max(0, until - since);
            }
            room.gomoku.pausedAt = null;
        }
        this.pausedAt.delete(room.roomCode);
    }
    private readonly rooms = new Map<string, GameRoom>();
    configureRoom(roomCode: string, actor: string, value: unknown) {
        const room = this.member(roomCode, actor);
        const settings = value as {
            name?: unknown;
            maxPlayers?: unknown;
            password?: unknown;
            boardSize?: unknown;
            gomokuTurnSeconds?: unknown;
            gomokuAllowUndo?: unknown;
            gomokuForbidDoubleThree?: unknown;
        };
        if (room.hostId !== actor || room.status !== 'watting')
            throw new Error('대기방의 방장만 방 설정을 바꿀 수 있어요.');
        if (!settings ||
            typeof settings.name !== 'string' ||
            !settings.name.trim() ||
            settings.name.trim().length > 20 ||
            !Number.isInteger(settings.maxPlayers) ||
            Number(settings.maxPlayers) < 2 ||
            Number(settings.maxPlayers) > 16)
            throw new Error('방 이름 1~20자, 정원 2~16명으로 설정해 주세요.');
        const password = settings.password === undefined
            ? undefined
            : this.password(settings.password);
        const size = settings.boardSize === undefined
            ? (room.boardSize ?? 15)
            : this.checkSize(settings.boardSize);
        const turnSeconds = this.checkTurnSeconds(settings.gomokuTurnSeconds === undefined
            ? (room.gomokuTurnSeconds ?? 60)
            : settings.gomokuTurnSeconds);
        const allowUndo = settings.gomokuAllowUndo === undefined
            ? (room.gomokuAllowUndo ?? false)
            : this.checkAllowUndo(settings.gomokuAllowUndo);
        const forbidDoubleThree = settings.gomokuForbidDoubleThree === undefined
            ? room.gomokuForbidDoubleThree ?? true : settings.gomokuForbidDoubleThree;
        if (typeof forbidDoubleThree !== 'boolean')
            throw new Error('3·3 금수 설정을 확인해 주세요.');
        if (password !== undefined) {
            if (password)
                this.passwords.set(roomCode, password);
            else
                this.passwords.delete(roomCode);
            room.hasPassword = !!password;
        }
        room.gomokuTurnSeconds = turnSeconds;
        room.gomokuAllowUndo = allowUndo;
        room.gomokuForbidDoubleThree = forbidDoubleThree;
        room.boardSize = size;
        room.name = settings.name.trim();
        room.maxPlayer = Number(settings.maxPlayers);
        return room;
    }
    pokerAction(code: string, actor: string, data: {
        id?: unknown;
        action?: unknown;
        amount?: unknown;
    }) {
        const room = this.member(code, actor);
        if (room.gameType !== 'poker')
            throw new Error('홀덤 방이 아니에요.');
        this.assertConnected(room);
        return this.engine.action(room, actor, data);
    }
    updateMemberProfile(roomCode: string, actor: string, value: unknown, trusted = false) {
        const room = this.member(roomCode, actor);
        const profile = value as {
            name?: unknown;
            photo?: unknown;
        } | null;
        if (!profile ||
            typeof profile.name !== 'string' ||
            !profile.name.trim() ||
            profile.name.trim().length > 16 ||
            [...profile.name].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
            typeof profile.photo !== 'string' ||
            profile.photo.length > 120000 ||
            (!trusted && profile.photo !== '' &&
                !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(profile.photo)))
            throw new Error('표시 이름과 프로필 사진을 확인해 주세요.');
        room.memberProfiles ??= {};
        room.memberProfiles[actor] = {
            name: profile.name.trim(),
            photo: profile.photo,
        };
        return room;
    }
    chat(roomCode: string, playerId: string, value: unknown, clientMessageId?: unknown) {
        const room = this.member(roomCode, playerId);
        if (room.status !== 'watting' &&
            !(room.status === 'playing' && room.gameType !== 'poker') &&
            !(this.isFinished(room) && room.returnedIds?.includes(playerId)))
            throw new Error('대기방에서 대화할 수 있어요.');
        if (typeof value !== 'string')
            throw new Error('메시지를 입력해 주세요.');
        const text = value.trim();
        if (!text ||
            text.length > 200 ||
            [...text].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127))
            throw new Error('메시지는 1~200자로 입력해 주세요.');
        if (clientMessageId !== undefined &&
            (typeof clientMessageId !== 'string' ||
                !/^[A-Za-z0-9_-]{1,80}$/.test(clientMessageId)))
            throw new Error('메시지 식별자를 확인해 주세요.');
        const existing = clientMessageId === undefined
            ? undefined
            : room.chat.find((message) => message.playerId === playerId && message.clientMessageId === clientMessageId);
        if (existing) {
            if (existing.text !== text)
                throw new Error('메시지 식별자가 중복되었습니다.');
            return { roomCode, message: existing };
        }
        const message = {
            id: nextSnowflakeId(),
            playerId,
            text,
            sentAt: Date.now(),
            ...(typeof clientMessageId === 'string' ? { clientMessageId } : {}),
        };
        room.chat.push(message);
        if (room.chat.length > 100)
            room.chat.shift();
        return { roomCode, message };
    }
    members(room: GameRoom) {
        return [...room.players, ...room.spectatorIds];
    }
    capacity(room: GameRoom) {
        return Math.min(room.gameType === 'poker' ? 7 : 2, room.maxPlayer);
    }
    changeRole(roomCode: string, actor: string, role: unknown, target: unknown = actor, seat?: unknown) {
        const room = this.member(roomCode, actor);
        if (typeof target !== 'string' ||
            !this.members(room).includes(target) ||
            (target !== actor && room.hostId !== actor))
            throw new Error('방장만 다른 참가자의 역할을 변경할 수 있어요.');
        const playerId = target;
        if (room.status !== 'watting')
            throw new Error('역할은 대기방에서 변경할 수 있어요.');
        if (role !== 'player' && role !== 'spectator')
            throw new Error('잘못된 역할이에요.');
        if (seat !== undefined) {
            if (role !== 'player' || room.gameType !== 'gomoku' || (seat !== 1 && seat !== 2) || room.players.includes(playerId))
                throw new Error('참가할 빈자리를 선택해 주세요.');
            syncGomokuSeats(room);
            if (room.gomokuSeats![seat - 1])
                throw new Error('이미 다른 참가자가 선택한 자리예요.');
        }
        if (role === 'player' && !room.players.includes(playerId)) {
            if (room.players.length >= this.capacity(room))
                throw new Error('참가 자리가 가득 찼어요.');
            room.spectatorIds = room.spectatorIds.filter((id) => id !== playerId);
            room.players.push(playerId);
            if (seat === 1 || seat === 2) room.gomokuSeats![seat - 1] = playerId;
        }
        else if (role === 'spectator' && room.players.includes(playerId)) {
            room.players = room.players.filter((id) => id !== playerId);
            room.spectatorIds.push(playerId);
        }
        room.readyPlayerIds = room.readyPlayerIds.filter((id) => room.players.includes(id));
        syncGomokuSeats(room);
        return room;
    }
    changeSeat(roomCode: string, actor: string, seat: unknown, target: unknown = actor) {
        const room = this.member(roomCode, actor);
        if (room.status !== 'watting' || room.gameType !== 'gomoku')
            throw new Error('오목 대기방에서만 자리를 바꿀 수 있어요.');
        this.assertConnected(room);
        if (seat !== 1 && seat !== 2)
            throw new Error('1번 또는 2번 자리를 선택해 주세요.');
        if (typeof target !== 'string' ||
            !room.players.includes(target) ||
            (target !== actor && room.hostId !== actor))
            throw new Error('자신의 자리 또는 방장이 참가자 자리를 변경할 수 있어요.');
        syncGomokuSeats(room);
        if (room.players.length === 2 && room.hostId !== actor)
            throw new Error('두 자리가 차면 방장만 자리를 교환할 수 있어요.');
        const seats = room.gomokuSeats!;
        const from = seats.indexOf(target), to = seat - 1;
        if (from !== to) {
            [seats[from], seats[to]] = [seats[to], seats[from]];
            room.players = seats.filter((id): id is string => id !== null);
            room.readyPlayerIds = [];
        }
        return room;
    }
    transferHost(roomCode: string, actor: string, target: unknown) {
        const room = this.hostTarget(roomCode, actor, target);
        room.hostId = target as string;
        return room;
    }
    hostTarget(roomCode: string, actor: string, target: unknown) {
        const room = this.member(roomCode, actor);
        if (room.hostId !== actor ||
            typeof target !== 'string' ||
            target === actor ||
            !this.members(room).includes(target))
            throw new Error('방장만 다른 참가자를 관리할 수 있어요.');
        return room;
    }
    generateRoomCode(): string {
        for (let attempt = 0; attempt < 100; attempt++) {
            const code = Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join('');
            if (!this.rooms.has(code)) return code;
        }
        throw new Error('방 코드를 생성하지 못했어요. 다시 시도해 주세요.');
    }
    create(name: string, hostId: string, maxPlayer: number, gameType: unknown = 'poker', settings: {
        password?: unknown;
        boardSize?: unknown;
        gomokuTurnSeconds?: unknown;
        gomokuAllowUndo?: unknown;
        gomokuForbidDoubleThree?: unknown;
    } = {}): GameRoom {
        if (!isGameType(gameType))
            throw new Error('지원하지 않는 게임이에요.');
        const password = this.password(settings.password ?? '');
        const boardSize = this.checkSize(settings.boardSize ?? (gameType === 'go' ? 19 : 15));
        const turnSeconds = this.checkTurnSeconds(settings.gomokuTurnSeconds ?? 60);
        const forbidDoubleThree = settings.gomokuForbidDoubleThree === undefined ? true : settings.gomokuForbidDoubleThree;
        if (typeof forbidDoubleThree !== 'boolean')
            throw new Error('3·3 금수 설정을 확인해 주세요.');
        const roomCode = this.generateRoomCode();
        const room: GameRoom = {
            gomokuForbidDoubleThree: forbidDoubleThree,
            gomokuTurnSeconds: turnSeconds,
            gomokuAllowUndo: this.checkAllowUndo(settings.gomokuAllowUndo ?? false),
            returnedIds: [],
            boardSize,
            hasPassword: !!password,
            disconnected: {},
            id: nextSnowflakeId(),
            roomCode,
            name,
            hostId,
            maxPlayer,
            chat: [],
            memberProfiles: {},
            players: [hostId],
            spectatorIds: [],
            status: 'watting',
            readyPlayerIds: [],
            gameType,
            gomoku: null,
            poker: null,
        };
        syncGomokuSeats(room);
        if (password)
            this.passwords.set(room.roomCode, password);
        this.rooms.set(room.roomCode, room);
        return room;
    }
    findAll(): GameRoom[] {
        return Array.from(this.rooms.values());
    }
    findOne(roomCode: string): GameRoom | undefined {
        return this.rooms.get(roomCode);
    }
    join(roomCode: string, playerId: string, password?: unknown, accountId = playerId): GameRoom {
        this.assertJoinAllowed(roomCode, accountId);
        const room = this.rooms.get(roomCode);
        if (!room) {
            throw new Error('Room not found');
        }
        if (this.members(room).includes(playerId)) {
            return room;
        }
        const protectedRoom = this.passwords.get(roomCode);
        if (protectedRoom &&
            (typeof password !== 'string' ||
                password.length > 32 ||
                !timingSafeEqual(scryptSync(password, protectedRoom.salt, 32), protectedRoom.hash)))
            throw new Error('방 비밀번호를 확인해 주세요.');
        if (this.members(room).length >= room.maxPlayer)
            throw new Error('방이 가득 찼어요.');
        if (room.status === 'watting' && room.players.length < this.capacity(room))
            room.players.push(playerId);
        else
            room.spectatorIds.push(playerId);
        syncGomokuSeats(room);
        return room;
    }
    leave(roomCode: string, playerId: string): GameRoom | null {
        const room = this.rooms.get(roomCode);
        if (!room) {
            return null;
        }
        if (room.memberProfiles)
            delete room.memberProfiles[playerId];
        room.returnedIds = room.returnedIds?.filter((id) => id !== playerId);
        if (room.disconnected)
            delete room.disconnected[playerId];
        this.unpause(room);
        room.spectatorIds = room.spectatorIds.filter((id) => id !== playerId);
        room.players = room.players.filter((id) => id !== playerId);
        syncGomokuSeats(room);
        room.readyPlayerIds = room.readyPlayerIds.filter((id) => id !== playerId);
        if (this.members(room).length === 0) {
            this.passwords.delete(roomCode);
            this.kickedAccounts.delete(roomCode);
            this.pausedAt.delete(roomCode);
            this.rooms.delete(roomCode);
            return null;
        }
        if (room.hostId === playerId) {
            room.hostId = this.members(room)[0];
        }
        if (room.gameType === 'gomoku')
            this.gomokuEngine.leave(room, playerId);
        else if (isBoardGame(room.gameType))
            this.boardEngine.leave(room, playerId);
        else
            this.engine.leave(room, playerId);
        return this.reconcileReturns(room);
    }
    // Every response hides hole cards and the deck through the poker projection.
    view(room: GameRoom, viewerId?: string, summary = false) {
        const { poker: _poker, gomoku, boardGame, chat, memberProfiles, ...base } = room;
        return {
            ...base,
            ...(summary ? {} : { chat, memberProfiles }),
            ...this.engine.view(room, viewerId, summary),
            gomoku: !summary && gomoku ? { ...gomoku, serverNow: Date.now() } : null,
            boardGame: !summary && boardGame ? (({ positions: _positions, fen: _fen, ...view }) => view)(boardGame) : null,
        };
    }
    member(roomCode: string, playerId: string): GameRoom {
        const room = this.rooms.get(roomCode);
        if (!room || !this.members(room).includes(playerId))
            throw new Error('방에 먼저 입장해 주세요.');
        return room;
    }
    ready(roomCode: string, playerId: string, ready: unknown) {
        const room = this.member(roomCode, playerId);
        if (room.status !== 'watting' ||
            !room.players.includes(playerId) ||
            typeof ready !== 'boolean')
            throw new Error('대기방에서만 준비 상태를 변경할 수 있어요.');
        room.readyPlayerIds = room.readyPlayerIds.filter((id) => id !== playerId);
        if (ready)
            room.readyPlayerIds.push(playerId);
        return room;
    }
    start(roomCode: string, playerId: string) {
        const room = this.member(roomCode, playerId);
        if (room.hostId !== playerId || room.status !== 'watting')
            throw new Error('대기방의 방장만 시작할 수 있어요.');
        if (room.players.length < 2)
            throw new Error('참가자 2명 이상이 필요해요.');
        this.assertConnected(room);
        syncGomokuSeats(room);
        room.returnedIds = [];
        room.status = 'playing';
        if (room.gameType === 'gomoku')
            this.gomokuEngine.start(room);
        else if (isBoardGame(room.gameType))
            this.boardEngine.start(room);
        else
            this.engine.start(room);
        return room;
    }
    selectGame(roomCode: string, playerId: string, gameType: unknown) {
        const room = this.member(roomCode, playerId);
        if (room.hostId !== playerId || room.status !== 'watting')
            throw new Error('대기방의 방장만 게임을 선택할 수 있어요.');
        if (!isGameType(gameType))
            throw new Error('지원하지 않는 게임이에요.');
        if (room.gameType !== gameType) {
            room.gameType = gameType;
            delete room.gomokuSeats;
            room.spectatorIds.push(...room.players.splice(this.capacity(room)));
            room.readyPlayerIds = [];
            room.poker = null;
            room.gomoku = null;
            room.boardGame = null;
        }
        syncGomokuSeats(room);
        return room;
    }
    private clearGame(room: GameRoom) {
        room.boardGame = null;
        room.poker = null;
        room.gomoku = null;
        room.status = 'watting';
        room.readyPlayerIds = [];
        room.returnedIds = [];
        return room;
    }
    advance(roomCode: string) {
        const room = this.rooms.get(roomCode);
        return room && !Object.keys(room.disconnected ?? {}).length
            ? room.gameType === 'gomoku'
                ? this.gomokuEngine.advance(room)
                : isBoardGame(room.gameType) ? room : this.engine.advance(room)
            : undefined;
    }
    reset(roomCode: string, playerId: string, force = false) {
        const room = this.member(roomCode, playerId);
        if (room.hostId !== playerId ||
            (!force &&
                (room.gameType === 'gomoku'
                    ? room.gomoku?.phase
                    : room.poker?.phase) !== 'finished'))
            throw new Error('게임 종료 후 방장만 대기방으로 돌아갈 수 있어요.');
        this.assertConnected(room);
        return this.clearGame(room);
    }
}
