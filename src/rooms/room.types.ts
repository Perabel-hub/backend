import type { Level } from '../bots/level.js';
import type { GomokuState } from '../games/gomoku/gomoku.types.js';
import type { GameType } from '../games/catalog.js';
import type { GameOptions } from '../games/game-options.js';
import type { TableState } from '../games/table/table.types.js';
import type { BoardState } from '../games/board/board.types.js';
export interface GameRoom {
    id: string;
    roomCode: string;
    name: string;
    hostId: string;
    maxPlayer: number;
    memberProfiles?: Record<string, {
        name: string;
        photo: string;
        /** The level of a bot. */
        bot?: Level;
    }>;
    chat: {
        id: string;
        playerId: string;
        text: string;
        sentAt: number;
        clientMessageId?: string;
    }[];
    players: string[];
    spectatorIds: string[];
    status: 'watting' | 'playing';
    readyPlayerIds: string[];
    gameType: GameType;
    boardGame?: BoardState | null;
    tableGame?: TableState | null;
    /** Settings of the selected game; see game-options.ts. */
    gameOptions?: GameOptions;
    /** Players by seat, for every game. The name is part of the public protocol. */
    gomokuSeats?: (string | null)[];
    gomoku?: GomokuState | null;
    returnedIds?: string[];
    gomokuTurnSeconds?: number;
    gomokuAllowUndo?: boolean;
    gomokuForbidDoubleThree?: boolean;
    boardSize?: number;
    goHandicap?: number;
    goKomi?: number;
    goTurnSeconds?: number;
    boardTurnSeconds?: number;
    hasPassword?: boolean;
    disconnected?: Record<string, number>;
    /** Players whose table is not on their screen yet. The match and its clocks stand still until they are ready or the time is up. */
    loading?: { playerIds: string[]; until: number };
}
