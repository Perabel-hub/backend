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
    phase: 'playing' | 'scoring' | 'finished';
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
    undoRequest?: { playerId: string; moveNumber: number } | null;
    undoState?: { board: string[]; captures: [number, number]; passes: number; turnId: string; positions: string[] };
    deadStones?: number[];
    scoringApproved?: string[];
}
