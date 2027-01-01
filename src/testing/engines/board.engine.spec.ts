import { BoardEngine, goPlacement, goScore, othelloFlips } from './board.engine.js';
import { janggiMoves, janggiCheck, initialJanggi } from '../../games/board/janggi.js';
import { LocalRoomsService as RoomsService } from '../local-rooms.service.js';
import type { BoardGameType } from '../../games/catalog.js';
function match(type: BoardGameType) {
    const service = new RoomsService(), room = service.create('test', 'a', 8, type, { boardSize: type === 'go' ? 9 : 15 });
    service.join(room.roomCode, 'b');
    service.join(room.roomCode, 'watcher');
    service.start(room.roomCode, 'a');
    return { service, room, g: room.boardGame!, engine: new BoardEngine() };
}
describe('server-authoritative board games', () => {
    it.each(['chess', 'janggi', 'go', 'othello'] as const)('reserves exactly two seats for %s and supports return/restart', type => {
        const { service, room, g, engine } = match(type);
        expect(room.players).toEqual(['a', 'b']);
        expect(room.spectatorIds).toEqual(['watcher']);
        expect(() => engine.move(room, 'watcher', { id: g.id, moveNumber: 0, to: 0 })).toThrow();
        engine.resign(room, 'a', { id: g.id });
        expect(g.winnerId).toBe('b');
        for (const id of ['a', 'b', 'watcher'])
            service.returnToRoom(room.roomCode, id);
        expect(room.status).toBe('watting');
        expect(room.boardGame).toBeNull();
        service.start(room.roomCode, 'a');
        expect(room.boardGame!.id).not.toBe(g.id);
    });
    it('chess ends at a checkmate, and an ignored check costs the king', () => {
        const { room, g, engine } = match('chess');
        expect(g.legalMoves).toHaveLength(20);
        expect(() => engine.move(room, 'a', { id: g.id, moveNumber: 0, from: 60, to: 44 })).toThrow();
        for (const [actor, from, to] of [['a', 53, 45], ['b', 12, 28], ['a', 54, 38], ['b', 3, 39]] as const)
            engine.move(room, actor, { id: g.id, moveNumber: g.moves.length, from, to });
        expect(g).toMatchObject({ phase: 'finished', winnerId: 'b', result: '체크메이트 · 승리' });
        const open = match('chess');
        for (const [actor, from, to] of [['a', 52, 36], ['b', 13, 21], ['a', 59, 31], ['b', 8, 16]] as const)
            open.engine.move(open.room, actor, { id: open.g.id, moveNumber: open.g.moves.length, from, to });
        expect(open.g.phase).toBe('playing');
        open.engine.move(open.room, 'a', { id: open.g.id, moveNumber: 4, from: 31, to: 4 });
        expect(open.g).toMatchObject({ phase: 'finished', winnerId: 'a', result: '킹 포획 · 승리' });
    });
    it('othello flips only bracketed stones, rejects stale commands and automatically passes blocked turns', () => {
        const { room, g, engine } = match('othello');
        expect(g.legalMoves.map(m => m.to).sort()).toEqual([19, 26, 37, 44]);
        engine.move(room, 'a', { id: g.id, moveNumber: 0, to: 19 });
        expect(g.board[27]).toBe('b');
        expect(g.turnId).toBe('b');
        expect(() => engine.move(room, 'b', { id: g.id, moveNumber: 0, to: 18 })).toThrow();
        for (let step = 0; step < 60 && g.phase === 'playing'; step++)
            engine.move(room, g.turnId, { id: g.id, moveNumber: g.moves.length, ...g.legalMoves[0] });
        expect(g.phase).toBe('finished');
        expect(g.score!.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(64);
        expect(othelloFlips(Array<string>(64).fill(''), 0, 0)).toEqual([]);
    });
    it('go captures adjacent groups, prevents suicide and rejects repeated positions', () => {
        const { g } = match('go');
        g.board.fill('');
        g.board[10] = 'w';
        for (const i of [1, 9, 19])
            g.board[i] = 'b';
        const capture = goPlacement(g, 11, 0)!;
        expect(capture.captured).toBe(1);
        expect(capture.board[10]).toBe('');
        g.board.fill('');
        for (const i of [1, 9, 11, 19])
            g.board[i] = 'w';
        expect(goPlacement(g, 10, 0)).toBeNull();
        g.board.fill('');
        const repeated = goPlacement(g, 0, 0)!;
        g.positions = [repeated.board.map(p => p || '.').join('')];
        expect(goPlacement(g, 0, 0)).toBeNull();
    });
    it('go requires both scoring approvals and invalidates approval when a dead group changes', () => {
        const { room, g, engine } = match('go');
        engine.move(room, 'a', { id: g.id, moveNumber: 0, to: 0 });
        engine.move(room, 'b', { id: g.id, moveNumber: 1, pass: true });
        engine.move(room, 'a', { id: g.id, moveNumber: 2, pass: true });
        expect(g.phase).toBe('scoring');
        engine.move(room, 'a', { id: g.id, moveNumber: 3, action: 'approve' });
        const stale = g.id;
        engine.move(room, 'b', { id: g.id, moveNumber: 3, action: 'dead', to: 0 });
        expect(g.scoringApproved).toEqual([]);
        expect(() => engine.move(room, 'a', { id: stale, moveNumber: 3, action: 'approve' })).toThrow();
        engine.move(room, 'a', { id: g.id, moveNumber: 3, action: 'approve' });
        engine.move(room, 'b', { id: g.id, moveNumber: 3, action: 'approve' });
        expect(g.phase).toBe('finished');
        expect(g.winnerId).toBe('b');
        expect(g.score).toEqual([0, 6.5]);
        expect(goScore(g)).toEqual([0, 6.5]);
    });
    it('janggi blocks horse legs, elephant paths and cannon captures of cannons', () => {
        const board = Array<string>(90).fill('');
        board[76] = 'K';
        board[13] = 'k';
        board[40] = 'N';
        board[31] = 'P';
        expect(janggiMoves(board, 0).some(m => m.from === 40 && m.to === 21)).toBe(false);
        board[31] = '';
        expect(janggiMoves(board, 0).some(m => m.from === 40 && m.to === 21)).toBe(true);
        board[40] = 'C';
        board[41] = 'P';
        board[43] = 'c';
        expect(janggiMoves(board, 0).some(m => m.from === 40 && m.to === 42)).toBe(true);
        expect(janggiMoves(board, 0).some(m => m.from === 40 && m.to === 43)).toBe(false);
        board[41] = 'C';
        expect(janggiMoves(board, 0).some(m => m.from === 40 && m.to === 42)).toBe(false);
        board[40] = 'E';
        board[41] = '';
        board[31] = '';
        board[23] = 'P';
        expect(janggiMoves(board, 0).some(m => m.from === 40 && m.to === 15)).toBe(false);
        board[23] = '';
        expect(janggiMoves(board, 0).some(m => m.from === 40 && m.to === 15)).toBe(true);
        expect(janggiCheck(initialJanggi(), 0)).toBe(false);
    });
    it('forfeits on departure and replaces reconnecting identities in board state', () => {
        const { service, room, g } = match('othello');
        service.suspend(room.roomCode, 'a');
        service.resume(room.roomCode, 'a', 'new-a');
        expect(room.boardGame!.players[0]).toBe('new-a');
        expect(room.boardGame!.turnId).toBe('new-a');
        service.leave(room.roomCode, 'new-a');
        expect(room.boardGame!.phase).toBe('finished');
        expect(room.boardGame!.winnerId).toBe('b');
        expect(g.id).toBe(room.boardGame!.id);
    });
});
