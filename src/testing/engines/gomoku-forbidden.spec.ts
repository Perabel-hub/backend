import { isGomokuDoubleThree } from './gomoku-forbidden.js';
import { LocalRoomsService as RoomsService } from '../local-rooms.service.js';
function board(points: number[][], stone = 1, size = 15) {
    const cells = Array(size * size).fill(0);
    for (const [x, y] of points)
        cells[y * size + x] = stone;
    return cells;
}
describe('both-color double-three', () => {
    it.each([1, 2] as const)('rejects straight and broken double-threes for stone %i without modifying the board', stone => {
        for (const points of [[[6, 7], [8, 7], [7, 6], [7, 8]], [[5, 7], [8, 7], [7, 5], [7, 8]], [[6, 6], [8, 8], [6, 8], [8, 6]]]) {
            const cells = board(points, stone), original = [...cells];
            expect(isGomokuDoubleThree(cells, 15, 7, 7, stone)).toBe(true);
            expect(cells).toEqual(original);
        }
    });
    it('excludes blocked threes, board edges, a single direction and false extensions', () => {
        const blocked = board([[6, 7], [8, 7], [7, 6], [7, 8]]);
        blocked[7 * 15 + 5] = 2;
        blocked[7 * 15 + 9] = 2;
        expect(isGomokuDoubleThree(blocked, 15, 7, 7, 1)).toBe(false);
        expect(isGomokuDoubleThree(board([[0, 1], [2, 1], [1, 0], [1, 2]]), 15, 1, 1, 1)).toBe(false);
        expect(isGomokuDoubleThree(board([[6, 7], [8, 7]]), 15, 7, 7, 1)).toBe(false);
        const falseThree = board([[5, 7], [8, 7], [7, 6], [7, 8], [6, 6], [6, 8], [5, 6]]);
        expect(isGomokuDoubleThree(falseThree, 15, 7, 7, 1)).toBe(false);
    });
    it('allows an immediate five and does not introduce a double-four ban', () => {
        expect(isGomokuDoubleThree(board([[3, 7], [4, 7], [5, 7], [6, 7], [7, 6], [7, 8]]), 15, 7, 7, 1)).toBe(false);
        expect(isGomokuDoubleThree(board([[5, 7], [6, 7], [8, 7], [7, 5], [7, 6], [7, 8]]), 15, 7, 7, 1)).toBe(false);
    });
    it.each([9, 13, 15, 19])('starts on a %i board with double-three enabled by default', size => {
        const service = new RoomsService(), room = service.create('rules', 'a', 2, 'gomoku', { boardSize: size });
        service.join(room.roomCode, 'b');
        service.start(room.roomCode, 'a');
        expect(room.gomoku!.size).toBe(size);
        expect(room.gomoku!.board).toHaveLength(size * size);
        expect(room.gomoku!.forbidDoubleThree).toBe(true);
    });
    it('rejects the forbidden move atomically and honors the disabled setting', () => {
        for (const enabled of [true, false]) {
            const service = new RoomsService(), room = service.create('rules', 'a', 2, 'gomoku', { gomokuForbidDoubleThree: enabled });
            service.join(room.roomCode, 'b');
            service.start(room.roomCode, 'a');
            room.gomoku!.board = board([[6, 7], [8, 7], [7, 6], [7, 8]]);
            const before = JSON.stringify(room.gomoku);
            const move = () => service.gomokuMove(room.roomCode, 'a', { id: room.gomoku!.id, x: 7, y: 7, moveNumber: 0 });
            if (enabled) {
                expect(move).toThrow('3·3');
                expect(JSON.stringify(room.gomoku)).toBe(before);
            }
            else {
                move();
                expect(room.gomoku!.board[7 * 15 + 7]).toBe(1);
            }
        }
    });
    it('configures double-three in the waiting room and rejects invalid values atomically', () => {
        const service = new RoomsService(), room = service.create('rules', 'a', 2, 'gomoku');
        service.join(room.roomCode, 'b');
        expect(room.gomokuForbidDoubleThree).toBe(true);
        for (const value of [null, 'false', 0]) {
            expect(() => service.configureRoom(room.roomCode, 'a', { name: 'invalid', maxPlayers: 2, gomokuForbidDoubleThree: value })).toThrow('3·3');
            expect(room.name).toBe('rules');
        }
        service.configureRoom(room.roomCode, 'a', { name: 'rules', maxPlayers: 2, boardSize: 9, gomokuForbidDoubleThree: false });
        service.start(room.roomCode, 'a');
        expect(room.gomoku!.forbidDoubleThree).toBe(false);
        expect(room.gomoku!.size).toBe(9);
    });
});
