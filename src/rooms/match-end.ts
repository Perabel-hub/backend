import type { BoardState } from '../games/board/board.types.js';
import type { GomokuState } from '../games/gomoku/gomoku.types.js';
import { giveUpSeat } from '../games/table/table.js';
import type { GameRoom } from './room.types.js';

// Results decided by room membership or the clock. Game workers decide every other result.
export function finishBoard(g: BoardState, winnerId: string | null, result: string) {
    Object.assign(g, {
        phase: 'finished', winnerId, result, turnId: '', finishedAt: Date.now(), legalMoves: [],
        endsAt: undefined, undoRequest: null, drawRequest: null, drawClock: undefined, boardUndoState: undefined, earlierUndo: undefined,
    });
}

function finishGomoku(g: GomokuState, winnerId: string | null, result: string) {
    Object.assign(g, {
        phase: 'finished', winnerId, result, turnId: '', finishedAt: Date.now(),
        endsAt: 0, undoRequest: null, drawRequest: null, drawClock: undefined,
    });
}

const opponent = (players: string[], id: string) => players.find(player => player !== id) ?? null;

/** Finish a match whose turn clock ran out before the scheduled timer could do it. */
export function expireTurn(room: GameRoom) {
    if (room.loading || Object.keys(room.disconnected ?? {}).length) return room;
    const g = room.gomoku ?? room.boardGame;
    if (g?.phase !== 'playing' || !g.endsAt || Date.now() < g.endsAt) return room;
    const winner = opponent(g.players, g.turnId);
    if (room.gomoku) {
        const [loser, side] = g.players[0] === g.turnId ? ['흑', '백'] : ['백', '흑'];
        finishGomoku(room.gomoku, winner, `${loser} 시간 초과 · ${side} 승리`);
    } else if (room.boardGame) {
        finishBoard(room.boardGame, winner, '시간 초과 · 상대 승리');
    }
    return room;
}

/** A player who leaves an unfinished match loses it; at a larger table the others play on. */
export function forfeit(room: GameRoom, id: string) {
    const { gomoku, boardGame, tableGame } = room;
    if (tableGame) giveUpSeat(tableGame, id);
    if (gomoku?.phase === 'playing' && gomoku.players.includes(id))
        finishGomoku(gomoku, opponent(gomoku.players, id), '상대 퇴장으로 기권승');
    if (boardGame && boardGame.phase !== 'finished' && boardGame.players.includes(id))
        finishBoard(boardGame, opponent(boardGame.players, id), '상대방 퇴장 · 부전승');
}
