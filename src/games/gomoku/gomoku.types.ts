export interface GomokuMove {
    x: number;
    y: number;
    stone: 1 | 2;
}
export interface GomokuState {
    forbidDoubleThree?: boolean;
    startedAt?: number;
    finishedAt?: number | null;
    pausedDurationMs?: number;
    drawClock?: { remainingMs: number; expiresAt: number };
    pausedAt?: number | null;
    allowUndo?: boolean;
    drawRequest?: { id: string; playerId: string; moveNumber: number } | null;
    undoRequest?: {
        playerId: string;
        moveNumber: number;
    } | null;
    size?: number;
    turnSeconds?: number;
    endsAt?: number;
    id: string;
    phase: 'playing' | 'finished';
    players: string[];
    board: number[];
    moves: GomokuMove[];
    turnId: string;
    winnerId: string | null;
    winningCells: number[];
    result: string;
}
