import type { GameOperation } from '../messaging/game-transport.js';
import { isTableGame } from '../games/catalog.js';
import type { GameRoom } from './room.types.js';

// Chat and profile changes can proceed independently of a game command.
export function gameState({ chat, memberProfiles, ...state }: GameRoom) {
    return state;
}

/** The two-player game with moves, draws and undo. */
export function duelGame(room: GameRoom) {
    return room.gameType === 'gomoku' ? room.gomoku : room.boardGame;
}

export function activeGame(room: GameRoom) {
    return isTableGame(room.gameType) ? room.tableGame : duelGame(room);
}

// A worker computes one game. Room membership, settings and roles belong to the lobby.
export function commitGame(room: GameRoom, updated: GameRoom, operation: GameOperation) {
    const invalid = () => new Error('게임 서버 응답이 올바르지 않습니다.');
    if (updated?.id !== room.id || updated.roomCode !== room.roomCode ||
        updated.gameType !== room.gameType || updated.status !== 'playing')
        throw invalid();

    const game = activeGame(updated);
    if (!game || typeof game.id !== 'string' || !game.id || !Array.isArray(game.players))
        throw invalid();

    if (isTableGame(room.gameType)) {
        const table = updated.tableGame;
        if (table?.type !== room.gameType || !['playing', 'finished'].includes(table.phase) ||
            !Array.isArray(table.hands) || table.hands.length !== table.players.length ||
            !Array.isArray(table.turnIds) || !Array.isArray(table.absent))
            throw invalid();
        room.tableGame = table;
    } else if (room.gameType === 'gomoku') {
        if (!updated.gomoku || !['playing', 'finished'].includes(updated.gomoku.phase))
            throw invalid();
        room.gomoku = updated.gomoku;
    } else {
        if (updated.boardGame?.type !== room.gameType ||
            !['setup', 'playing', 'scoring', 'finished'].includes(updated.boardGame.phase))
            throw invalid();
        room.boardGame = updated.boardGame;
    }
    if (operation === 'start') {
        room.status = 'playing';
        room.returnedIds = [];
    }
    return room;
}
