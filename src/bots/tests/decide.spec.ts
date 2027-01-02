import type { BoardState } from '../../games/board/board.types.js';
import { LocalRoomsService } from '../../testing/local-rooms.service.js';
import { decide } from '../decide.js';
import { LEVELS, type Level } from '../level.js';
import { shanten } from '../mahjong.js';
import { countKinds, waits } from '../rules/mahjong.js';

async function started(type: string, options: object = {}) {
    const service = new LocalRoomsService();
    const room = service.create('room', 'a', 2, type, options);
    service.join(room.roomCode, 'b');
    await service.gameCommand(room.roomCode, 'a', 'start');
    return { service, room };
}

describe('bots', () => {
    it.each(LEVELS)('win at gomoku when they can (%s)', async level => {
        const { room } = await started('gomoku');
        const g = room.gomoku!, size = g.size ?? 15;
        for (let x = 4; x < 8; x++) { g.board[7 * size + x] = 1; g.board[9 * size + x] = 2; }
        g.moves = g.board.flatMap((stone, i) => stone ? [{ x: i % size, y: Math.floor(i / size), stone: stone as 1 | 2 }] : []);
        const { operation, data } = decide({ id: g.players[0], level, ms: 200, gomoku: g })!;
        expect(operation).toBe('gomokuMove');
        expect([3, 8]).toContain(data.x);
        expect(data.y).toBe(7);
    });

    it('blocks an open three at gomoku, except perhaps on the lowest level', async () => {
        const { room } = await started('gomoku');
        const g = room.gomoku!, size = g.size ?? 15;
        for (let x = 6; x < 9; x++) g.board[7 * size + x] = 1;
        g.board[2 * size + 2] = g.board[2 * size + 9] = 2;
        g.moves = Array(5).fill({ x: 6, y: 7, stone: 1 });
        for (const level of ['medium', 'hard'] as const) {
            const { data } = decide({ id: g.players[1], level, ms: 400, gomoku: g })!;
            expect(data.y).toBe(7);
            expect([4, 5, 9, 10]).toContain(data.x);
        }
    });

    it.each(LEVELS)('agrees to every request instead of moving (%s)', async level => {
        const { room } = await started('othello');
        const g = room.boardGame!, [a, b] = g.players;
        g.undoRequest = { playerId: a, moveNumber: 0, requestId: 'r' };
        expect(decide({ id: b, level, ms: 50, board: g })!.data).toMatchObject({ action: 'undoAccept', requestId: 'r' });
        // Even in the first position, where nothing is lost yet.
        for (const [type, kind] of [['chess'], ['janggi'], ['go'], ['go', 'score']] as const) {
            const board = (await started(type)).room.boardGame!;
            board.phase = 'playing';
            board.drawRequest = { playerId: board.players[1], moveNumber: 0, requestId: 'd', ...(kind ? { kind } : {}) };
            expect(decide({ id: board.players[0], level, ms: 50, board })!.data).toMatchObject({ action: 'drawAccept', requestId: 'd' });
        }
        const gomoku = (await started('gomoku')).room.gomoku!, [black, white] = gomoku.players;
        gomoku.drawRequest = { id: 'd', playerId: black, moveNumber: 0 };
        expect(decide({ id: white, level, ms: 50, gomoku })).toMatchObject({ operation: 'gomokuDraw', data: { action: 'accept', requestId: 'd' } });
        gomoku.drawRequest = null;
        gomoku.undoRequest = { playerId: black, moveNumber: 0 };
        expect(decide({ id: white, level, ms: 50, gomoku })).toMatchObject({ operation: 'gomokuUndo', data: { action: 'accept' } });
    });

    it('marks dead stones, agrees with a right count and insists on a wrong one only for a while', () => {
        // Black owns the left and White the right; one white stone is lost on the left.
        const board = Array.from({ length: 81 }, (_, i) => [3].includes(i % 9) ? 'b' : i % 9 === 5 ? 'w' : '');
        board[37] = 'w';
        const g = { id: 'g', type: 'go', phase: 'scoring', players: ['a', 'b'], width: 9, height: 9, board, moves: [], turnId: 'a', startedAt: 7,
            legalMoves: [], passes: 2, captures: [0, 0], komi: 6.5, positions: [], deadStones: [] as number[], scoringApproved: [] } as unknown as BoardState;
        const ask = () => decide({ id: 'b', level: 'medium', ms: 800, board: g })!.data;
        expect(ask()).toMatchObject({ action: 'dead', to: 37 });
        g.deadStones = [37];
        expect(ask()).toMatchObject({ action: 'approve' });
        // The other player claims a living wall.
        g.deadStones = [37, ...board.flatMap((stone, i) => stone === 'w' && i !== 37 ? [i] : [])];
        expect([ask(), ask(), ask(), ask()].map(({ action }) => action)).toEqual(['dead', 'dead', 'resume', 'approve']);
    });

    it('count how far a mahjong hand is from being ready like the rules do', () => {
        const kinds = (...list: number[]) => countKinds(list.map((kind, i) => kind * 4 + list.slice(0, i).filter(other => other === kind).length));
        expect(shanten(kinds(0, 1, 2, 9, 10, 11, 18, 19, 20, 27, 27, 27, 5), 0)).toBe(0);
        expect(shanten(kinds(0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33), 0)).toBe(0);
        expect(shanten(kinds(0, 0, 3, 3, 7, 7, 12, 12, 20, 20, 30, 30, 31), 0)).toBe(0);
        for (let n = 0; n < 300; n++) {
            const pool = Array.from({ length: 36 }, (_, i) => i).sort(() => Math.random() - 0.5).slice(0, 13);
            expect(shanten(countKinds(pool), 0) === 0).toBe(waits(pool).length > 0);
        }
    });

    it.each(['chess', 'janggi', 'othello', 'go'])('only make legal moves in %s', async type => {
        const { service, room } = await started(type, { boardSize: 9 });
        for (let n = 0; n < 24 && room.boardGame!.phase !== 'finished'; n++) {
            const g: BoardState = room.boardGame!, id = g.phase === 'playing' ? g.turnId : g.players.find(p => !(g.setupReady ?? g.scoringApproved ?? []).includes(p))!;
            const level: Level = LEVELS[n % 3], { operation, data } = decide({ id, level, ms: 30, board: structuredClone(g) })!;
            await service.gameCommand(room.roomCode, id, operation, data);
        }
        expect(room.boardGame!.moves.length).toBeGreaterThan(12);
    });
});
