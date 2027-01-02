import { randomUUID } from 'node:crypto';
import { isBot } from './bots.js';
import type { GameRoom } from './room.types.js';
import type { BoardState } from '../games/board/board.types.js';
import { expireTurn, finishBoard } from './match-end.js';
import type { GameRequest } from '../messaging/game-transport.js';
import { initialJanggi, janggiCheck, janggiMoves } from '../games/board/janggi.js';

// During setup only the owner sees their submitted formation. Reveal both at kickoff.
export function boardView(game: BoardState, viewerId?: string) {
    const { positions: _positions, fen: _fen, undoState, boardUndoState, earlierUndo: _earlierUndo, ...view } = game;
    if (game.type === 'janggi' && game.phase === 'setup') {
        view.board = initialJanggi();
        const side = viewerId ? game.players.indexOf(viewerId) : -1;
        if (side >= 0) {
            const row = side === 0 ? 81 : 0;
            for (const col of [1, 2, 6, 7]) view.board[row + col] = game.board[row + col];
        }
    }
    return { ...view, serverNow: Date.now(), canUndo: !!(undoState || boardUndoState) };
}

const managedBoard = (room: GameRoom) => ['chess', 'janggi', 'othello'].includes(room.gameType);
const resetClock = (g: BoardState, now = Date.now()) => {
    g.endsAt = g.phase === 'playing' && g.turnSeconds ? now + g.turnSeconds * 1000 : undefined;
};

/** Time both players have to pick a Janggi formation, independent of the turn limit. */
export const JANGGI_SETUP_SECONDS = 60;
const DEFAULT_FORMATION = 3;

function placeFormation(g: BoardState, playerId: string, formation: number) {
    const side = g.players.indexOf(playerId);
    const row = side ? 0 : 81;
    // Formation bits select whether each pair has the horse on the outside,
    // measured from the player's own view.
    for (const [bit, columns] of [[1, side ? [7, 6] : [1, 2]], [2, side ? [1, 2] : [7, 6]]] as const) {
        const horse = side ? 'n' : 'N', elephant = side ? 'e' : 'E';
        g.board[row + columns[0]] = formation & bit ? horse : elephant;
        g.board[row + columns[1]] = formation & bit ? elephant : horse;
    }
    (g.setupReady ??= []).push(playerId);
}

function kickoff(g: BoardState) {
    g.phase = 'playing';
    g.startedAt = Date.now();
    g.pausedDurationMs = 0;
    g.positions = [g.board.map(p => p || '.').join('') + '0'];
    g.check = janggiCheck(g.board, 0);
    g.legalMoves = janggiMoves(g.board, 0);
    resetClock(g);
}

/** Apply an elapsed deadline: missing formations use the default, and a late turn loses. */
function advanceBoard(room: GameRoom) {
    const g = room.boardGame;
    if (g?.phase !== 'setup') return expireTurn(room);
    if (g.endsAt && g.endsAt <= Date.now() && !room.loading && !Object.keys(room.disconnected ?? {}).length) {
        for (const id of g.players) if (!g.setupReady?.includes(id)) placeFormation(g, id, DEFAULT_FORMATION);
        kickoff(g);
    }
    return room;
}

/** Both players agree to count: that is the same as passing one after the other, which the Go worker already answers with the score. */
async function countPoints(request: GameRequest, dispatch: (request: GameRequest) => Promise<GameRoom>) {
    let room = request.room;
    delete room.boardGame?.earlierUndo;
    for (let pass = 0; pass < 2 && room.boardGame?.phase === 'playing'; pass++) {
        const { id, moves, turnId } = room.boardGame;
        room = await dispatch({ ...request, room, actor: turnId, data: { id, moveNumber: moves.length, pass: true } });
    }
    return room;
}

/**
 * The Go worker takes back one move. A bot has often answered already, and would only play that answer again,
 * so its consent also brings back the move of the person who asked.
 */
async function goCommand(request: GameRequest, dispatch: (request: GameRequest) => Promise<GameRoom>) {
    const before = request.room.boardGame, updated = await dispatch(request), g = updated.boardGame;
    if (!before || !g || !before.players.some(isBot)) return updated;
    if (g.moves.length > before.moves.length) g.earlierUndo = before.undoState && { undoState: before.undoState };
    if (g.moves.length >= before.moves.length) return updated;
    const earlier = before.earlierUndo?.undoState, asker = before.undoRequest?.playerId;
    delete g.earlierUndo;
    if (!earlier || !asker || !isBot(request.actor) || g.turnId === asker) return updated;
    g.undoState = earlier;
    g.undoRequest = { playerId: asker, moveNumber: g.moves.length };
    return dispatch({ ...request, room: updated, data: { id: g.id, moveNumber: g.moves.length, action: 'undoAccept' } });
}

const OFFERS = ['drawRequest', 'drawAccept', 'drawReject', 'scoreRequest'];

// Keep agreement and clock state in the authoritative lobby snapshot; workers
// remain responsible for validating and executing ordinary board moves.
export async function boardLifecycle(request: GameRequest, dispatch: (request: GameRequest) => Promise<GameRoom>) {
    const room = request.room;
    const go = room.gameType === 'go';
    if (!go && !managedBoard(room)) return dispatch(request);
    const action = (request.data as { action?: unknown } | undefined)?.action;
    if (action === 'undoRequest' && room.gameOptions?.undo === false) throw new Error('이 방은 무르기를 허용하지 않아요.');
    // Reversi always ends with a count of the discs, so the players cannot agree on a draw.
    if (room.gameType === 'othello' && action === 'drawRequest') throw new Error('리버스에서는 무승부를 요청할 수 없어요.');
    if (go && (request.operation !== 'boardMove' ||
        (!room.boardGame?.drawRequest && !OFFERS.includes(String(action)))))
        return goCommand(request, dispatch);
    if (request.operation === 'start') {
        const updated = await dispatch(request);
        const g = updated.boardGame;
        if (!g) throw new Error('대국 상태를 확인해 주세요.');
        g.turnSeconds = room.boardTurnSeconds ?? 60;
        if (g.type === 'janggi') {
            g.phase = 'setup';
            g.setupReady = [];
            g.legalMoves = [];
            g.endsAt = Date.now() + JANGGI_SETUP_SECONDS * 1000;
        } else resetClock(g);
        return updated;
    }
    if (request.operation === 'advance') return advanceBoard(room);
    if (request.operation !== 'boardMove' && request.operation !== 'boardResign') return dispatch(request);
    const g = room.boardGame;
    const data = request.data as { id?: unknown; moveNumber?: unknown; action?: unknown; formation?: unknown; requestId?: unknown } | undefined;
    const actor = request.actor;
    if (!g || g.id !== data?.id || !room.players.includes(actor) || !g.players.includes(actor) || room.status !== 'playing' || g.phase === 'finished')
        throw new Error('현재 대국의 참가자만 요청할 수 있어요.');
    if (Object.keys(room.disconnected ?? {}).length) throw new Error('상대방의 재접속을 기다리고 있어요.');
    const phase = g.phase;
    advanceBoard(room);
    // The deadline has already decided this command; publish that state instead.
    if (g.phase !== phase) return room;
    if (request.operation === 'boardResign') {
        finishBoard(g, g.players.find(id => id !== actor) ?? null, '기권 · 상대 승리');
        return room;
    }
    if (data.moveNumber !== g.moves.length) throw new Error('최신 대국 상태를 확인해 주세요.');
    if (g.phase === 'setup') {
        if (data.action !== 'setup' || !Number.isInteger(data.formation) || Number(data.formation) < 0 || Number(data.formation) > 3 || g.setupReady?.includes(actor))
            throw new Error('포진을 선택해 주세요.');
        placeFormation(g, actor, Number(data.formation));
        if (g.setupReady?.length === g.players.length) kickoff(g);
        return room;
    }
    if (g.phase !== 'playing') throw new Error('진행 중인 대국을 확인해 주세요.');
    const pending = g.undoRequest ?? g.drawRequest;
    if (action === 'scoreRequest' && (!go || !g.moves.length)) throw new Error('지금은 계가를 요청할 수 없어요.');
    if (action === 'drawRequest' || action === 'scoreRequest' || (!go && action === 'undoRequest')) {
        if (pending || (action === 'undoRequest' && !g.boardUndoState)) throw new Error('요청할 수 없어요.');
        if (go && g.endsAt && g.endsAt <= Date.now()) return dispatch({ ...request, operation: 'advance' });
        const agreement = { playerId: actor, moveNumber: g.moves.length, requestId: randomUUID() };
        if (action === 'undoRequest') g.undoRequest = agreement;
        else g.drawRequest = action === 'scoreRequest' ? { ...agreement, kind: 'score' } : agreement;
        return room;
    }
    if (action === 'undoAccept' || action === 'undoReject' || action === 'drawAccept' || action === 'drawReject') {
        const undo = action.startsWith('undo'), agreement = undo ? g.undoRequest : g.drawRequest;
        if (!agreement || agreement.playerId === actor || agreement.requestId !== data.requestId) throw new Error('유효한 상대방의 요청이 없어요.');
        if (undo) {
            if (action === 'undoAccept') {
                if (!g.boardUndoState) throw new Error('되돌릴 착수가 없어요.');
                // A bot has often answered already, and would only play that answer again: then the asker's own move goes back too.
                const answered = isBot(actor) && g.boardUndoState.turnId !== agreement.playerId;
                Object.assign(g, (answered && g.earlierUndo?.boardUndoState) || g.boardUndoState);
                g.boardUndoState = g.earlierUndo = undefined;
                resetClock(g);
            }
            g.undoRequest = null;
        } else {
            const counting = g.drawRequest?.kind === 'score';
            g.drawRequest = null;
            if (action === 'drawAccept' && counting) return countPoints(request, dispatch);
            if (action === 'drawAccept') finishBoard(g, null, '합의 무승부');
        }
        return room;
    }
    if (pending || action !== undefined) throw new Error('대국 요청을 먼저 처리해 주세요.');
    const previous = structuredClone({ board: g.board, moves: g.moves, legalMoves: g.legalMoves, turnId: g.turnId, passes: g.passes, captures: g.captures, check: g.check, fen: g.fen, positions: g.positions, score: g.score });
    const updated = await dispatch(request);
    const next = updated.boardGame;
    if (!next) throw new Error('대국 상태를 확인해 주세요.');
    next.boardUndoState = next.phase === 'playing' ? previous : undefined;
    next.earlierUndo = next.boardUndoState && g.boardUndoState && g.players.some(isBot) ? { boardUndoState: g.boardUndoState } : undefined;
    // The next turn starts when the validated move returns.
    resetClock(next);
    return updated;
}
