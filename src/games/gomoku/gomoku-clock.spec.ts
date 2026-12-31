import { RoomsGateway } from '../../rooms/rooms.gateway.js';
import { LocalRoomsService as RoomsService } from '../../testing/local-rooms.service.js';
import type { Server, Socket } from 'socket.io';
function setup(seconds = 60) {
    const service = new RoomsService(), room = service.create('match', 'a', 4, 'gomoku');
    service.configureRoom(room.roomCode, 'a', {
        name: 'match',
        maxPlayers: 4,
        gomokuTurnSeconds: seconds,
    });
    service.join(room.roomCode, 'b');
    service.join(room.roomCode, 'watcher');
    service.start(room.roomCode, 'a');
    const gateway = new RoomsGateway(service, null!, null!);
    const emissions: {
        id: string;
        event: string;
        value: any;
    }[] = [];
    gateway.server = {
        to: (id: string) => ({
            emit: (event: string, value: any) => emissions.push({ id, event, value }),
        }),
    } as unknown as Server;
    const actor = (id: string) => ({ id, data: { roomCode: room.roomCode } }) as unknown as Socket;
    const move = (x: number, y: number) => gateway.gomokuMove(actor(room.gomoku!.turnId), {
        id: room.gomoku!.id,
        x,
        y,
        moveNumber: room.gomoku!.moves.length,
    });
    return { service, room, gateway, emissions, actor, move };
}
describe('personal return after a match', () => {
    afterEach(() => vi.useRealTimers());
    it('keeps the result until each player chooses to return, with no automatic reset', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        const { room, gateway, actor, move } = setup();
        for (let i = 0; i < 5; i++) {
            await move(i, 7);
            if (i < 4)
                await move(i * 2, 14);
        }
        await vi.advanceTimersByTimeAsync(120000);
        expect(room.status).toBe('playing');
        expect(room.gomoku!.phase).toBe('finished');
        expect((await gateway.returnToRoom(actor('b'))).success).toBe(true);
        expect(room.returnedIds).toEqual(['b']);
        expect(room.gomoku).not.toBeNull();
        expect((await gateway.start(actor('a'))).success).toBe(false);
        await gateway.returnToRoom(actor('b'));
        expect(room.returnedIds).toEqual(['b']);
        // The next match only waits for the players. Whoever only watched comes along.
        await gateway.returnToRoom(actor('a'));
        expect(room.status).toBe('watting');
        expect(room.gomoku).toBeNull();
        expect(room.returnedIds).toEqual([]);
        expect(room.players).toEqual(['a', 'b']);
        expect(room.spectatorIds).toEqual(['watcher']);
        gateway.onModuleDestroy();
    });
    it('preserves a personal return through reconnect while other members still inspect the result', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        const { service, room, gateway, move } = setup();
        for (let i = 0; i < 5; i++) {
            await move(i, 7);
            if (i < 4)
                await move(i * 2, 14);
        }
        service.returnToRoom(room.roomCode, 'a');
        service.suspend(room.roomCode, 'a');
        await vi.advanceTimersByTimeAsync(10000);
        service.resume(room.roomCode, 'a', 'new');
        expect(room.returnedIds).toEqual(['new']);
        expect(room.hostId).toBe('new');
        expect(room.gomoku!.phase).toBe('finished');
        gateway.onModuleDestroy();
    });
    it('rejects early return and releases the next match when an unreturned player leaves', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        const { service, room, gateway, actor, move } = setup();
        expect((await gateway.returnToRoom(actor('b'))).success).toBe(false);
        for (let i = 0; i < 5; i++) {
            await move(i, 7);
            if (i < 4)
                await move(i * 2, 14);
        }
        service.returnToRoom(room.roomCode, 'a');
        service.returnToRoom(room.roomCode, 'watcher');
        expect(room.status).toBe('playing');
        service.leave(room.roomCode, 'b');
        expect(room.status).toBe('watting');
        service.changeRole(room.roomCode, 'watcher', 'player');
        await gateway.start(actor('a'));
        const id = room.gomoku!.id;
        await vi.advanceTimersByTimeAsync(5000);
        expect(room.gomoku!.id).toBe(id);
        expect(room.gomoku!.phase).toBe('playing');
        gateway.onModuleDestroy();
    });
});
describe('server-authoritative gomoku clock', () => {
    afterEach(() => vi.useRealTimers());
    it('starts at one minute, resets the full limit after each valid move and expires exactly on the deadline', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        const { room, gateway, move, emissions } = setup();
        expect(room.gomoku!.turnSeconds).toBe(60);
        expect(room.gomoku!.endsAt).toBe(61000);
        await vi.advanceTimersByTimeAsync(20000);
        expect((await move(7, 7)).success).toBe(true);
        expect(room.gomoku!.turnId).toBe('b');
        expect(room.gomoku!.endsAt).toBe(81000);
        await vi.advanceTimersByTimeAsync(59999);
        expect(room.gomoku!.phase).toBe('playing');
        await vi.advanceTimersByTimeAsync(1);
        expect(room.gomoku!.phase).toBe('finished');
        expect(room.gomoku!.winnerId).toBe('a');
        expect(room.gomoku!.result).toContain('시간 초과');
        expect(room.gomoku!.endsAt).toBe(0);
        expect(emissions.some((e) => e.id === 'watcher' &&
            e.event === 'room:update' &&
            e.value.gomoku?.phase === 'finished')).toBe(true);
        gateway.onModuleDestroy();
    });
    it('expires the first turn without requiring any move', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        const { service, room, gateway, actor } = setup();
        service.reset(room.roomCode, 'a', true);
        await gateway.start(actor('a'));
        await vi.advanceTimersByTimeAsync(60000);
        expect(room.gomoku!.phase).toBe('finished');
        expect(room.gomoku!.winnerId).toBe('b');
        gateway.onModuleDestroy();
    });
    it('uses the configured limit and never extends the deadline for invalid moves or room broadcasts', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        const { room, gateway, actor, move } = setup(30);
        expect(room.gomoku!.endsAt).toBe(31000);
        await vi.advanceTimersByTimeAsync(5000);
        expect((await move(99, 99)).success).toBe(false);
        await gateway.transferHost(actor('a'), { playerId: 'b' });
        expect(room.gomoku!.endsAt).toBe(31000);
        await vi.advanceTimersByTimeAsync(25000);
        expect(room.gomoku!.winnerId).toBe('b');
        gateway.onModuleDestroy();
    });
    it('rejects expired moves before they can alter the board even if the scheduled callback is delayed', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        const service = new RoomsService(), room = service.create('clock', 'a', 2, 'gomoku');
        service.join(room.roomCode, 'b');
        service.start(room.roomCode, 'a');
        vi.setSystemTime(61000);
        service.gomokuMove(room.roomCode, 'a', {
            id: room.gomoku!.id,
            x: 7,
            y: 7,
            moveNumber: 0,
        });
        expect(room.gomoku!.moves).toEqual([]);
        expect(room.gomoku!.winnerId).toBe('b');
    });
    it('freezes time through reconnect and preserves the remaining seconds', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        const { service, room, gateway, actor, move } = setup();
        await move(7, 7);
        await vi.advanceTimersByTimeAsync(20000);
        const socket = {
            ...actor('b'),
            data: { userId: 'account-b', roomCode: room.roomCode },
            connected: false,
            leave: async () => { },
            join: async () => { },
        } as unknown as Socket;
        await gateway.handleDisconnect(socket);
        await vi.advanceTimersByTimeAsync(45000);
        expect(room.gomoku!.phase).toBe('playing');
        service.resume(room.roomCode, 'b', 'new');
        expect(room.gomoku!.endsAt).toBe(106000);
        expect(room.gomoku!.endsAt! - Date.now()).toBe(40000);
        service.gomokuMove(room.roomCode, 'new', {
            id: room.gomoku!.id,
            x: 8,
            y: 7,
            moveNumber: 1,
        });
        expect(room.gomoku!.endsAt).toBe(126000);
        gateway.onModuleDestroy();
    });
    it('keeps unlimited games playable after time passes, moves, and takebacks', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        const { service, room, gateway, actor, move } = setup(0);
        try {
            expect(room.gomoku!.turnSeconds).toBe(0);
            expect(room.gomoku!.endsAt).toBe(0);
            room.gomoku!.allowUndo = true;
            await vi.advanceTimersByTimeAsync(600000);
            expect((await move(7, 7)).success).toBe(true);
            expect(room.gomoku!.endsAt).toBe(0);
            await vi.advanceTimersByTimeAsync(600000);
            expect((await move(8, 7)).success).toBe(true);
            const undo = (player: string, action: string) => service.gomokuUndo(room.roomCode, player, {
                id: room.gomoku!.id,
                moveNumber: room.gomoku!.moves.length,
                action,
            });
            undo('a', 'request');
            undo('b', 'accept');
            expect(room.gomoku!.moves).toHaveLength(0);
            expect(room.gomoku!.endsAt).toBe(0);
            await vi.advanceTimersByTimeAsync(600000);
            expect(room.gomoku!.phase).toBe('playing');
            expect((await move(0, 0)).success).toBe(true);
            expect((await gateway.returnToRoom(actor('a'))).success).toBe(false);
        }
        finally {
            gateway.onModuleDestroy();
        }
    });
    it('only accepts valid waiting-room time settings from the host', async () => {
        const service = new RoomsService(), room = service.create('clock', 'a', 2, 'gomoku');
        service.join(room.roomCode, 'b');
        expect(() => service.configureRoom(room.roomCode, 'b', {
            name: 'x',
            maxPlayers: 2,
            gomokuTurnSeconds: 30,
        })).toThrow('방장');
        for (const value of [-1, 14, 181, 300, 30.5, '60', null])
            expect(() => service.configureRoom(room.roomCode, 'a', {
                name: 'changed',
                maxPlayers: 2,
                gomokuTurnSeconds: value,
            })).toThrow();
        expect(room.name).toBe('clock');
        expect(room.gomokuTurnSeconds).toBe(60);
        service.configureRoom(room.roomCode, 'a', {
            name: 'clock',
            maxPlayers: 2,
            gomokuTurnSeconds: 120,
        });
        service.start(room.roomCode, 'a');
        expect(room.gomoku!.turnSeconds).toBe(120);
        expect(() => service.configureRoom(room.roomCode, 'a', {
            name: 'x',
            maxPlayers: 2,
            gomokuTurnSeconds: 30,
        })).toThrow('대기방');
    });
});
