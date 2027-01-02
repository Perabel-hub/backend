import type { BoardGameType } from '../catalog.js';
export interface BoardMove {
    from?: number;
    to?: number;
    pass?: boolean;
    promotion?: string;
}
export interface BoardState {
    id: string;
    type: BoardGameType;
    phase: 'setup' | 'playing' | 'scoring' | 'finished';
    players: string[];
    width: number;
    height: number;
    board: string[];
    moves: BoardMove[];
    turnId: string;
    winnerId: string | null;
    result: string;
    startedAt: number;
    finishedAt: number | null;
    legalMoves: BoardMove[];
    check?: boolean;
    fen?: string;
    positions?: string[];
    passes: number;
    captures: [
        number,
        number
    ];
    score?: [
        number,
        number
    ];
    komi?: number;
    handicap?: number;
    turnSeconds?: number;
    endsAt?: number;
    pausedAt?: number | null;
    pausedDurationMs?: number;
    drawClock?: { remainingMs: number; expiresAt: number };
    undoRequest?: { playerId: string; moveNumber: number; requestId?: string } | null;
    /** Players who must complete another turn before offering a draw again. */
    drawLocked?: string[];
    /** An offer the opponent has to answer: a draw, or in Go to stop here and count the points. */
    drawRequest?: { playerId: string; moveNumber: number; requestId: string; kind?: 'score' } | null;
    setupReady?: string[];
    boardUndoState?: Pick<BoardState, 'board' | 'moves' | 'legalMoves' | 'turnId' | 'passes' | 'captures' | 'check' | 'fen' | 'positions' | 'score'>;
    /** Against a bot: the state before the last but one move, because a bot has often answered before a person asks for a takeback. */
    earlierUndo?: Pick<BoardState, 'boardUndoState' | 'undoState'>;
    undoState?: { board: string[]; captures: [number, number]; passes: number; turnId: string; positions: string[] };
    deadStones?: number[];
    scoringApproved?: string[];
}
