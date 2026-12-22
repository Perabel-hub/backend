import type { GomokuState } from '../games/gomoku/gomoku.types.js';
import type { GameType } from '../games/catalog.js';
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
    gomokuSeats?: [
        string | null,
        string | null
    ];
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
}
