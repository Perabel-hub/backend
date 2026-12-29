import type { TableGameType } from '../catalog.js';

/** State of a game on the shared table frame. Rules and the shape of `view` belong to its worker. */
export interface TableState {
    id: string;
    type: TableGameType;
    phase: 'playing' | 'finished';
    players: string[];
    teams?: number[];
    stage: string;
    step: number;
    turnIds: string[];
    turnHidden?: boolean;
    turnSeconds: number;
    /** The clock shown to players. */
    endsAt?: number;
    /** When to ask the worker to continue. */
    wakeAt?: number;
    startedAt: number;
    finishedAt: number | null;
    pausedAt?: number | null;
    pausedDurationMs?: number;
    /** Players who left or resigned; the worker plays for them. */
    absent: string[];
    scores: number[];
    winnerIds: string[];
    result: string;
    log: unknown[];
    options: Record<string, unknown>;
    view: unknown;
    /** One private hand for each seat. */
    hands: unknown[];
    /** Known to nobody, such as the order of a deck. */
    secret: unknown;
}
