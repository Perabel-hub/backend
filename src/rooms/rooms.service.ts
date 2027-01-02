import { Directory } from './state/directory.js';
import { boardView, boardLifecycle } from './board-lifecycle.js';
import { defaultBoardSize, RoomSettings, type InitialSettings } from './room-settings.js';
import { withDrawClock } from './draw-clock.js';
import { RoomRecovery } from './room-recovery.js';
import * as roster from './room-members.js';
import { addBots, dropIdleBots, isBot, isHuman, removeBots } from './bots.js';
import { activeGame, commitGame, gameState } from './game-snapshot.js';
import { capacity, syncSeats } from './room-seats.js';
import { giveUpSeat, tableView } from '../games/table/table.js';
import { readGameOptions } from '../games/game-options.js';
import type { GameRoom } from './room.types.js';
import { Injectable, Optional } from '@nestjs/common';
import { IDLE_MS } from './idle-rooms.js';
import { MaintenanceState } from './maintenance-state.js';
import { expireTurn, forfeit } from './match-end.js';
import { isGameType, isTableGame, minPlayers, playerCounts } from '../games/catalog.js';
import { GameTransport, type GameOperation, type GameRequest } from '../messaging/game-transport.js';
import { randomInt } from 'node:crypto';
import { nextSnowflakeId } from '../ids/snowflake.js';

/** Nobody waits longer than this for a player whose table does not appear. */
export const LOADING_MS = 20_000;

function shuffle(items: string[]) {
    for (let i = items.length - 1; i > 0; i--) {
        const j = randomInt(i + 1);
        [items[i], items[j]] = [items[j], items[i]];
    }
}

@Injectable()
export class RoomsService {
    private readonly inFlight = new Map<string, Promise<unknown>>();
    /** Table requests waiting for their turn, one per player and room. */
    private readonly waiting = new Set<string>();
    // Account IDs are never included in room views or worker snapshots.
    private readonly kickedAccounts = new Map<string, Set<string>>();
    private readonly accounts = new WeakMap<GameRoom, Map<string, string>>();
    /** Accounts that left a seat of the running match. Another socket does not make them a stranger to it. */
    private readonly leftSeats = new WeakMap<GameRoom, Set<string>>();
    /** When somebody in the room last did something. Bots and expired turns do not count. */
    private readonly inputAt = new WeakMap<GameRoom, number>();
    private readonly settings = new RoomSettings();
    private readonly recovery = new RoomRecovery();
    protected readonly rooms = new Map<string, GameRoom>();

    constructor(private readonly transport: GameTransport, @Optional() readonly maintenance: MaintenanceState = new MaintenanceState()) {}

    private readonly accepted = new WeakMap<GameRoom, string[]>();
    readonly directory = process.env.ROOM_DIRECTORY === '1' ? new Directory(process.env.RELEASE_SLOT!) : undefined;

    persist(room: GameRoom) {
        if (!this.directory || this.findOne(room.roomCode) !== room) return;
        const code = room.roomCode;
        this.directory.save({
            room, accepted: this.accepted.get(room), accounts: [...(this.accounts.get(room) ?? [])],
            left: [...(this.leftSeats.get(room) ?? [])],
            kicked: [...(this.kickedAccounts.get(code) ?? [])],
            password: this.settings.reveal(code), paused: this.recovery.paused(room),
            inputAt: this.inputAt.get(room),
        }, this.view(room, undefined, true) as GameRoom, room.status === 'playing' && !this.isFinished(room));
    }

    async restore(register: (account: string, room: GameRoom, id: string, deadline: number) => void) {
        if (!this.directory) return;
        for (const saved of await this.directory.restore()) {
            const { room, accounts } = saved;
            const code = room.roomCode;
            this.settings.restore(room, saved.password);
            this.rooms.set(code, room);
            this.accounts.set(room, new Map(accounts));
            this.accepted.set(room, saved.accepted ?? []);
            this.leftSeats.set(room, new Set(saved.left));
            this.kickedAccounts.set(code, new Set(saved.kicked));
            this.recovery.restore(room, saved.paused);
            this.inputAt.set(room, saved.inputAt ?? Date.now());
            for (const [id, account] of accounts) {
                const deadline = room.disconnected?.[id] ?? Date.now() + 60000;
                this.recovery.suspend(room, id, deadline);
                register(account, room, id, deadline);
            }
            this.persist(room);
        }
    }

    activeRooms() {
        return this.findAll().filter(room => this.inFlight.has(room.roomCode) ||
            (room.status === 'playing' && !this.isFinished(room)));
    }

    closeInactiveRooms() {
        if (this.maintenance.snapshot().mode === 'normal') return [];
        const active = new Set(this.activeRooms().map(room => room.roomCode));
        return this.close(this.findAll().filter(room => !active.has(room.roomCode)));
    }

    /** Somebody in the room did something, so it stays open. */
    touch(code: string) {
        const room = this.findOne(code);
        if (room) this.inputAt.set(room, Date.now());
    }

    closeIdleRooms() {
        const now = Date.now();
        return this.close(this.findAll().filter(room => now - (this.inputAt.get(room) ?? now) >= IDLE_MS));
    }

    private close(closed: GameRoom[]) {
        for (const room of closed) {
            this.settings.remove(room.roomCode);
            this.kickedAccounts.delete(room.roomCode);
            this.directory?.remove(room.roomCode);
            this.rooms.delete(room.roomCode);
        }
        return closed;
    }


    addBots(code: string, actor: string, fill: boolean, seat?: unknown, level?: unknown) {
        return addBots(this.member(code, actor), actor, fill, seat, level);
    }

    /** Lets the worker choose for a bot at a table, as it does for a player who has left. */
    playForBot(code: string, bot: string) {
        return this.gameCommand(code, '', 'advance', undefined, bot);
    }

    async gameCommand(code: string, actor: string, operation: GameOperation, data?: unknown, bot?: string) {
        if (operation === 'start') this.maintenance.assertOpen();
        // Several players may answer at the same moment at a table, so their requests take turns.
        // Nothing may be awaited between the end of this loop and the next `inFlight.set`.
        if (isTableGame(this.findOne(code)?.gameType)) {
            const key = `${code}:${actor || bot || ''}`;
            if (this.waiting.has(key)) throw new Error('이전 게임 요청을 처리 중이에요.');
            this.waiting.add(key);
            while (this.inFlight.has(code)) await this.inFlight.get(code)!.catch(() => {});
            this.waiting.delete(key);
        }
        const room = operation === 'advance' ? this.findOne(code) : this.member(code, actor);
        if (!room)
            throw new Error('방을 찾을 수 없습니다.');
        if (this.inFlight.has(code))
            throw new Error('이전 게임 요청을 처리 중이에요.');
        const command = (data as { commandId?: unknown } | undefined)?.commandId;
        const token = typeof command === 'string' && /^[a-z0-9-]{12,64}$/i.test(command) && actor
            ? JSON.stringify([this.accountOf(room, actor), operation, command]) : undefined;
        if (token && this.accepted.get(room)?.includes(token)) return room;
        if (token && data && typeof data === 'object') {
            const payload = { ...data } as { commandId?: string };
            delete payload.commandId;
            data = payload;
        }
        if (operation === 'start') this.assertCanStart(room, actor);
        else roster.assertLoaded(room);
        // Chat and profile photos stay on the central server; omit them before cloning.
        const state = gameState(room);
        const snapshot = structuredClone({ ...state, chat: [], memberProfiles: {} });
        // A match never waits for its spectators, so those who are away are left out of it.
        // They lose their place only once the match has really started.
        const away = operation === 'start' ? room.spectatorIds.filter(id => room.disconnected?.[id]) : [];
        snapshot.spectatorIds = snapshot.spectatorIds.filter(id => !away.includes(id));
        for (const id of away) delete snapshot.disconnected![id];
        if (operation === 'start' && room.gameOptions?.seating === 'random') shuffle(snapshot.players);
        if (bot) {
            const table = snapshot.tableGame;
            if (table?.phase !== 'playing' || !table.turnIds.includes(bot)) throw new Error('봇의 차례가 아니에요.');
            // The worker plays for absent seats as soon as their moment has come.
            table.absent.push(bot);
            table.wakeAt = 1;
        }
        const request: GameRequest = { version: 1, gameType: room.gameType, operation, room: snapshot, actor, data };
        const before = JSON.stringify(state);
        const dispatch = (req: GameRequest) => this.transport.request(req);
        const reply = isTableGame(room.gameType)
            ? dispatch(request) : withDrawClock(request, cmd => boardLifecycle(cmd, dispatch));
        this.inFlight.set(code, reply);
        try {
            const updated = await reply;

            if (this.findOne(code) !== room || before !== JSON.stringify(gameState(room)))
                throw new Error('방 상태가 변경되었습니다. 다시 시도해 주세요.');
            if (bot && updated.tableGame) {
                const table = updated.tableGame;
                table.absent = table.absent.filter(id => id !== bot);
                if (table.turnIds.length && !table.turnIds.some(id => table.absent.includes(id))) table.wakeAt = table.endsAt;
            }
            commitGame(room, updated, operation);
            if (token) this.accepted.set(room, [...(this.accepted.get(room) ?? []).slice(-127), token]);
            if (operation === 'start') {
                room.players = [...snapshot.players];
                room.gomokuSeats = undefined;
                syncSeats(room);
                for (const id of away) this.leave(code, id);
                // Clients from before this step never report, so the one who starts says that the others can.
                const people = room.players.filter(isHuman);
                if (people.length && (data as { together?: unknown } | undefined)?.together === true) {
                    room.loading = { playerIds: people, until: Date.now() + LOADING_MS };
                    this.recovery.pause(room);
                }
            }
            return room;
        }
        finally {
            this.inFlight.delete(code);
        }
    }

    /** The table of this player is on their screen. The match starts with the last one. */
    loaded(code: string, actor: string, id: unknown) {
        const room = this.member(code, actor);
        if (room.loading && activeGame(room)?.id === id) this.stopWaitingFor(room, actor);
        return room;
    }

    endLoading(room: GameRoom) {
        delete room.loading;
        this.recovery.unpause(room);
    }

    private stopWaitingFor(room: GameRoom, id: string) {
        if (!room.loading) return;
        room.loading.playerIds = room.loading.playerIds.filter(player => player !== id);
        if (!room.loading.playerIds.length) this.endLoading(room);
    }

    private assertCanStart(room: GameRoom, actor: string) {
        const counts = playerCounts(room.gameType);
        if (room.hostId === actor && room.status === 'watting' && !counts.includes(room.players.length))
            throw new Error(`이 게임은 ${counts.join(', ')}명일 때 시작할 수 있어요.`);
    }

    resignTable(code: string, actor: string, id: unknown) {
        const room = this.member(code, actor);
        const game = room.tableGame;
        if (!game || game.id !== id || game.phase !== 'playing' ||
            !game.players.includes(actor) || game.absent.includes(actor))
            throw new Error('현재 게임의 참가자만 기권할 수 있어요.');
        roster.assertConnected(room);
        roster.assertLoaded(room);
        giveUpSeat(game, actor);
        return room;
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

    /** The room is open for the next match once its players are back. Spectators come along. */
    private reconcileReturns(room: GameRoom) {
        const people = room.players.filter(isHuman);
        const awaited = people.length ? people : room.spectatorIds;
        if (this.isFinished(room) &&
            awaited.every((id) => room.returnedIds?.includes(id)))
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
        if (room) expireTurn(room);
        if (!room ||
            !this.members(room).includes(id) ||
            // Nobody waits for a player whose seat is already played for them.
            (room.tableGame?.phase === 'playing' && room.tableGame.absent.includes(id)) ||
            (room.status === 'playing' &&
                !room.players.includes(id) &&
                !this.isFinished(room)))
            return null;
        return this.recovery.suspend(room, id, deadline);
    }

    resume(code: string, oldId: string, newId: string) {
        const room = this.recovery.resume(this.findOne(code), oldId, newId);
        const account = this.accountOf(room, oldId);
        this.accounts.get(room)?.delete(oldId);
        this.remember(room, newId, account);
        return room;
    }

    private accountOf(room: GameRoom, id: string) {
        return this.accounts.get(room)?.get(id) ?? id;
    }

    private remember(room: GameRoom, id: string, account: string) {
        const known = this.accounts.get(room) ?? new Map<string, string>();
        this.accounts.set(room, known.set(id, account));
    }

    /** Whether this member may see every hand: a spectator who had no seat in the match, if the host allowed it. */
    private seesHands(room: GameRoom, id?: string) {
        return room.gameOptions?.openHands === true && !!id && room.spectatorIds.includes(id) &&
            !this.leftSeats.get(room)?.has(this.accountOf(room, id));
    }

    configureRoom(roomCode: string, actor: string, value: unknown) {
        return dropIdleBots(this.settings.configure(this.member(roomCode, actor), actor, value));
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
        return capacity(room);
    }

    changeRole(roomCode: string, actor: string, role: unknown, target: unknown = actor, seat?: unknown) {
        return dropIdleBots(roster.changeRole(this.member(roomCode, actor), actor, role, target, seat));
    }

    changeSeat(roomCode: string, actor: string, seat: unknown, target: unknown = actor) {
        return roster.changeSeat(this.member(roomCode, actor), actor, seat, target);
    }

    swapMembers(roomCode: string, actor: string, ids: unknown) {
        return dropIdleBots(roster.swapMembers(this.member(roomCode, actor), actor, ids));
    }

    transferHost(roomCode: string, actor: string, target: unknown) {
        const room = this.hostTarget(roomCode, actor, target);
        if (isBot(target as string)) throw new Error('봇에게는 방장을 넘길 수 없어요.');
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
            if (!this.rooms.has(code) && (!this.directory || this.directory.available(code))) return code;
        }
        throw new Error('방 코드를 생성하지 못했어요. 다시 시도해 주세요.');
    }

    create(name: string, hostId: string, maxPlayer: number, gameType: unknown = 'gomoku', settings: InitialSettings = {}, accountId = hostId): GameRoom {
        this.maintenance.assertOpen();
        if (!isGameType(gameType))
            throw new Error('지원하지 않는 게임이에요.');
        if (maxPlayer < minPlayers(gameType))
            throw new Error(`이 게임은 정원이 ${minPlayers(gameType)}명 이상이어야 해요.`);
        if (this.directory && (this.directory.routes().live !== this.directory.slot || this.directory.owner(accountId)))
            throw Error('서버 전환 중이에요. 잠시 후 다시 시도해 주세요.');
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
        };
        syncSeats(room);
        this.rooms.set(room.roomCode, room);
        this.touch(roomCode);
        this.remember(room, hostId, accountId);
        try { this.persist(room); } catch (error) {
            this.rooms.delete(roomCode);
            this.settings.remove(roomCode);
            throw error;
        }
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
        this.maintenance.assertOpen();
        if (this.directory?.owner(accountId)) throw Error('기존 방에 먼저 복귀해 주세요.');
        this.settings.verify(roomCode, password);
        if (this.members(room).length >= room.maxPlayer)
            throw new Error('방이 가득 찼어요.');
        if (room.status === 'watting' && room.players.length < this.capacity(room))
            room.players.push(playerId);
        else
            room.spectatorIds.push(playerId);
        this.remember(room, playerId, accountId);
        this.touch(roomCode);
        syncSeats(room);
        try { this.persist(room); } catch (error) {
            this.leave(roomCode, playerId);
            throw error;
        }
        return room;
    }

    leave(roomCode: string, playerId: string): GameRoom | null {
        const room = this.rooms.get(roomCode);
        if (!room) {
            return null;
        }
        if (room.tableGame?.players.includes(playerId))
            this.leftSeats.set(room, (this.leftSeats.get(room) ?? new Set<string>()).add(this.accountOf(room, playerId)));
        this.accounts.get(room)?.delete(playerId);
        // The table still shows the name of a player whose seat plays on.
        if (room.memberProfiles && !room.tableGame?.players.includes(playerId))
            delete room.memberProfiles[playerId];
        room.returnedIds = room.returnedIds?.filter((id) => id !== playerId);
        if (room.disconnected)
            delete room.disconnected[playerId];
        this.stopWaitingFor(room, playerId);
        this.recovery.unpause(room);
        room.spectatorIds = room.spectatorIds.filter((id) => id !== playerId);
        room.players = room.players.filter((id) => id !== playerId);
        syncSeats(room);
        room.readyPlayerIds = room.readyPlayerIds.filter((id) => id !== playerId);
        // Bots do not keep a room open.
        const people = this.members(room).filter(isHuman);
        if (people.length === 0) {
            this.settings.remove(roomCode);
            this.kickedAccounts.delete(roomCode);
            this.directory?.remove(roomCode);
            this.rooms.delete(roomCode);
            return null;
        }
        if (room.hostId === playerId) {
            room.hostId = people[0];
        }
        forfeit(room, playerId);
        if (this.isFinished(room)) this.endLoading(room);
        return this.reconcileReturns(room);
    }
    view(room: GameRoom, viewerId?: string, summary = false) {
        const { gomoku, boardGame, tableGame, chat, memberProfiles, ...base } = room;
        return {
            ...base,
            ...(summary ? {} : { chat, memberProfiles }),
            gomoku: !summary && gomoku ? { ...gomoku, serverNow: Date.now() } : null,
            boardGame: !summary && boardGame ? boardView(boardGame, viewerId) : null,
            tableGame: !summary && tableGame ? tableView(tableGame, viewerId, this.seesHands(room, viewerId)) : null,
        };
    }

    revealRoomPassword(roomCode: string, actor: string) {
        const room = this.member(roomCode, actor);
        if (room.hostId !== actor) throw new Error('방장만 비밀번호를 확인할 수 있어요.');
        return this.settings.reveal(roomCode);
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

    selectGame(roomCode: string, playerId: string, gameType: unknown) {
        const room = this.member(roomCode, playerId);
        if (room.hostId !== playerId || room.status !== 'watting')
            throw new Error('대기방의 방장만 게임을 선택할 수 있어요.');
        if (!isGameType(gameType))
            throw new Error('지원하지 않는 게임이에요.');
        if (room.gameType !== gameType) {
            removeBots(room);
            room.gameType = gameType;
            room.gameOptions = readGameOptions(gameType);
            // The size of a go board must not carry over to gomoku.
            room.boardSize = defaultBoardSize(gameType);
            room.maxPlayer = Math.max(room.maxPlayer, minPlayers(gameType));
            delete room.gomokuSeats;
            room.readyPlayerIds = [];
            room.gomoku = null;
            room.boardGame = null;
            room.tableGame = null;
        }
        syncSeats(room);
        return dropIdleBots(room);
    }

    private clearGame(room: GameRoom) {
        room.boardGame = null;
        room.gomoku = null;
        room.tableGame = null;
        this.leftSeats.delete(room);
        const members = this.members(room);
        room.memberProfiles = Object.fromEntries(Object.entries(room.memberProfiles ?? {}).filter(([id]) => members.includes(id)));
        room.status = 'watting';
        this.endLoading(room);
        room.readyPlayerIds = [];
        room.returnedIds = [];
        return room;
    }

    reset(roomCode: string, playerId: string, force = false) {
        const room = this.member(roomCode, playerId);
        if (room.hostId !== playerId || (!force && !this.isFinished(room)))
            throw new Error('게임 종료 후 방장만 대기방으로 돌아갈 수 있어요.');
        if (!this.isFinished(room)) this.maintenance.assertOpen();
        roster.assertConnected(room);
        return this.clearGame(room);
    }
}
