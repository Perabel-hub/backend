import { LocalRoomsService as RoomsService } from '../local-rooms.service.js';
function match() {
    const service = new RoomsService();
    const room = service.create('gomoku', 'black', 16, 'gomoku');
    service.join(room.roomCode, 'white');
    service.join(room.roomCode, 'watcher');
    service.start(room.roomCode, 'black');
    const move = (x: number, y: number, actor = room.gomoku!.turnId) => service.gomokuMove(room.roomCode, actor, {
        id: room.gomoku!.id,
        x,
        y,
        moveNumber: room.gomoku!.moves.length,
    });
    return { service, room, move };
}
describe('Gomoku', () => {
    it('assigns exactly two players and accepts mid-game spectators', () => {
        const { service, room } = match();
        service.join(room.roomCode, 'late');
        expect(room.players).toEqual(['black', 'white']);
        expect(room.spectatorIds).toEqual(['watcher', 'late']);
        expect(room.gomoku!.board).toHaveLength(225);
        expect(room.gomoku!.turnId).toBe('black');
        const { serverNow, ...shown } = service.view(room, 'watcher').gomoku!;
        expect(shown).toEqual(room.gomoku);
        expect(Number.isFinite(serverNow)).toBe(true);
        expect(service.view(room, undefined, true).gomoku).toBeNull();
    });
    it('rejects spectators, wrong turns, occupied cells, invalid coordinates and stale commands atomically', () => {
        const { service, room, move } = match();
        expect(() => move(7, 7, 'watcher')).toThrow();
        expect(() => move(7, 7, 'white')).toThrow();
        for (const [x, y] of [
            [-1, 0],
            [15, 0],
            [0, 15],
            [0.1, 1],
            [NaN, 0],
        ])
            expect(() => move(x, y)).toThrow();
        expect(room.gomoku!.moves).toHaveLength(0);
        const stale = { id: room.gomoku!.id, x: 1, y: 1, moveNumber: 0 };
        move(7, 7);
        expect(() => move(7, 7)).toThrow();
        expect(() => service.gomokuMove(room.roomCode, 'white', stale)).toThrow();
        expect(() => service.gomokuMove(room.roomCode, 'white', {
            ...stale,
            id: 'old',
            moveNumber: 1,
        })).toThrow();
        expect(room.gomoku!.moves).toEqual([{ x: 7, y: 7, stone: 1 }]);
    });
    it.each([
        [1, 0, 2, 2],
        [0, 1, 2, 2],
        [1, 1, 2, 2],
        [1, -1, 2, 10],
    ])('detects a five-stone line (%i,%i)', (dx, dy, x, y) => {
        const { room, move } = match();
        for (let i = 0; i < 5; i++) {
            move(x + i * dx, y + i * dy);
            if (i < 4)
                move(i * 2, 14);
        }
        expect(room.gomoku!.phase).toBe('finished');
        expect(room.gomoku!.winnerId).toBe('black');
        expect(room.gomoku!.winningCells).toHaveLength(5);
        expect(() => move(14, 14)).toThrow();
    });
    it('supports white victories and joining two runs into an overline', () => {
        const { room, move } = match();
        for (const x of [0, 1, 2, 4, 5]) {
            move(x, 4);
            move(x * 2, 14);
        }
        move(3, 4);
        expect(room.gomoku!.winningCells).toHaveLength(6);
        const second = match();
        for (let i = 0; i < 5; i++) {
            second.move(i * 2, 0);
            second.move(i, 14);
        }
        expect(second.room.gomoku!.winnerId).toBe('white');
    });
    it('finishes in a draw as soon as neither side can complete five', () => {
        const { room, move } = match();
        const black: [
            number,
            number
        ][] = [], white: [
            number,
            number
        ][] = [];
        for (let y = 0; y < 15; y++)
            for (let x = 0; x < 15; x++)
                ((x + 2 * y) % 4 < 2 ? black : white).push([x, y]);
        // This pattern has no five in any of the four directions.
        expect(black.length).toBe(113);
        for (let i = 0; i < 113 && room.gomoku!.phase === 'playing'; i++) {
            move(...black[i]);
            if (white[i] && room.gomoku!.phase === 'playing')
                move(...white[i]);
        }
        expect(room.gomoku!.phase).toBe('finished');
        expect(room.gomoku!.winnerId).toBeNull();
        expect(room.gomoku!.result).toContain('무승부');
    });
    it('keeps a match on spectator departure, forfeits on player departure, then resets', () => {
        const { service, room } = match();
        service.leave(room.roomCode, 'watcher');
        expect(room.gomoku!.phase).toBe('playing');
        service.leave(room.roomCode, 'black');
        expect(room.gomoku!.winnerId).toBe('white');
        expect(room.hostId).toBe('white');
        service.reset(room.roomCode, 'white');
        expect(room.status).toBe('watting');
        expect(room.gomoku).toBeNull();
    });
    it('only the waiting host can switch games and demotes overflow', () => {
        const service = new RoomsService();
        const room = service.create('room', 'a', 16);
        for (const id of ['b', 'c', 'd'])
            service.join(room.roomCode, id);
        expect(() => service.selectGame(room.roomCode, 'b', 'gomoku')).toThrow();
        service.selectGame(room.roomCode, 'a', 'gomoku');
        expect(room.players).toEqual(['a', 'b']);
        expect(room.spectatorIds).toEqual(['c', 'd']);
        expect(() => service.changeRole(room.roomCode, 'c', 'player')).toThrow();
        service.start(room.roomCode, 'a');
        expect(() => service.selectGame(room.roomCode, 'a', 'poker')).toThrow();
        expect(() => service.reset(room.roomCode, 'a')).toThrow();
        service.reset(room.roomCode, 'a', true);
        service.selectGame(room.roomCode, 'a', 'go');
        expect(room.gomoku).toBeNull();
        service.start(room.roomCode, 'a');
        expect(room.boardGame).toBeTruthy();
    });
});
