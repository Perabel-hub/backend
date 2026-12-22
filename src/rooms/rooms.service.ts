import { RoomSettings, type InitialSettings } from './room-settings.js';
import { RoomRecovery } from './room-recovery.js';
import * as roster from './room-members.js';
import { activeGame, commitGame, gameState } from './game-snapshot.js';
import { syncGomokuSeats } from '../games/gomoku/gomoku-seats.js';
import type { GameRoom } from './room.types.js';
import { GomokuEngine } from '../games/gomoku/gomoku.engine.js';
import { PokerEngine } from '../games/poker/poker.engine.js';
import { Injectable, Optional } from '@nestjs/common';
import { BoardEngine } from '../games/board/board.engine.js';
import { isBoardGame, isGameType } from '../games/catalog.js';
import { GameTransport, type GameOperation, type GameRequest } from '../messaging/game-transport.js';
import { randomInt } from 'node:crypto';
import { nextSnowflakeId } from '../ids/snowflake.js';
@Injectable()
export class RoomsService {
    private readonly boardEngine = new BoardEngine();
    private readonly inFlight = new Set<string>();
    private readonly engine = new PokerEngine();
    private readonly gomokuEngine = new GomokuEngine();
    // Account IDs are never included in room views or worker snapshots.
    private readonly kickedAccounts = new Map<string, Set<string>>();
    private readonly settings = new RoomSettings();
    private readonly recovery = new RoomRecovery();
    private readonly rooms = new Map<string, GameRoom>();

    constructor(@Optional() private readonly transport?: GameTransport) {}

    async gameCommand(code: string, actor: string, operation: GameOperation, data?: unknown) {
        const room = operation === 'advance' ? this.findOne(code) : this.member(code, actor);
        if (!room)
            throw new Error('방을 찾을 수 없습니다.');
        if (this.inFlight.has(code))
            throw new Error('이전 게임 요청을 처리 중이에요.');
        // Chat and profile photos stay on the central server; omit them before cloning.
        const state = gameState(room);
        const snapshot = structuredClone({ ...state, chat: [], memberProfiles: {} });
        const request: GameRequest = { version: 1, gameType: room.gameType, operation, room: snapshot, actor, data };
        const before = JSON.stringify(state);
        this.inFlight.add(code);
        try {
            let updated: GameRoom;
            if (this.transport)
                updated = await this.transport.request(request);
            else if (process.env.NODE_ENV === 'test')
                updated = this.executeSnapshot(request);
            else
                throw new Error('NATS game transport is required.');

            if (this.findOne(code) !== room || before !== JSON.stringify(gameState(room)))
                throw new Error('방 상태가 변경되었습니다. 다시 시도해 주세요.');
            return commitGame(room, updated, operation);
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

    gomokuMove(code: string, actor: string, data: Parameters<GomokuEngine['move']>[2]) {
        const room = this.member(code, actor);
        roster.assertConnected(room);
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
        roster.assertConnected(room);
        return this.gomokuEngine.undo(room, actor, data);
    }

    gomokuDraw(code: string, actor: string, data: Parameters<GomokuEngine['draw']>[2]) {
        const room = this.member(code, actor);
        roster.assertConnected(room);
        return this.gomokuEngine.draw(room, actor, data);
    }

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

    isFinished(room: GameRoom) {
        return room.status === 'playing' && activeGame(room)?.phase === 'finished';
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
        return this.recovery.suspend(room, id, deadline);
    }

    resume(code: string, oldId: string, newId: string) {
        return this.recovery.resume(this.findOne(code), oldId, newId);
    }

    configureRoom(roomCode: string, actor: string, value: unknown) {
        return this.settings.configure(this.member(roomCode, actor), actor, value);
    }

    pokerAction(code: string, actor: string, data: {
        id?: unknown;
        action?: unknown;
        amount?: unknown;
    }) {
        const room = this.member(code, actor);
        if (room.gameType !== 'poker')
            throw new Error('홀덤 방이 아니에요.');
        roster.assertConnected(room);
        return this.engine.action(room, actor, data);
    }

    updateMemberProfile(roomCode: string, actor: string, value: unknown, trusted = false) {
        return roster.updateMemberProfile(this.member(roomCode, actor), actor, value, trusted);
    }

    chat(roomCode: string, playerId: string, value: unknown, clientMessageId?: unknown) {
        const room = this.member(roomCode, playerId);
        return roster.chat(room, playerId, value, this.isFinished(room), clientMessageId);
    }

    members(room: GameRoom) {
        return roster.members(room);
    }

    capacity(room: GameRoom) {
        return roster.capacity(room);
    }

    changeRole(roomCode: string, actor: string, role: unknown, target: unknown = actor, seat?: unknown) {
        return roster.changeRole(this.member(roomCode, actor), actor, role, target, seat);
    }

    changeSeat(roomCode: string, actor: string, seat: unknown, target: unknown = actor) {
        return roster.changeSeat(this.member(roomCode, actor), actor, seat, target);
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

    create(name: string, hostId: string, maxPlayer: number, gameType: unknown = 'poker', settings: InitialSettings = {}): GameRoom {
        if (!isGameType(gameType))
            throw new Error('지원하지 않는 게임이에요.');
        const roomCode = this.generateRoomCode();
        const room: GameRoom = {
            ...this.settings.initialize(roomCode, gameType, settings),
            returnedIds: [],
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
        this.settings.verify(roomCode, password);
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
        this.recovery.unpause(room);
        room.spectatorIds = room.spectatorIds.filter((id) => id !== playerId);
        room.players = room.players.filter((id) => id !== playerId);
        syncGomokuSeats(room);
        room.readyPlayerIds = room.readyPlayerIds.filter((id) => id !== playerId);
        if (this.members(room).length === 0) {
            this.settings.remove(roomCode);
            this.kickedAccounts.delete(roomCode);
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
        roster.assertConnected(room);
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
        if (room.hostId !== playerId || (!force && !this.isFinished(room)))
            throw new Error('게임 종료 후 방장만 대기방으로 돌아갈 수 있어요.');
        roster.assertConnected(room);
        return this.clearGame(room);
    }
}
