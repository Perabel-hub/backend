import type { GameOperation } from '../messaging/game-transport.js';
import type { GameRoom } from './room.types.js';

// Chat and profile changes can proceed independently of a game command.
export function gameState({ chat, memberProfiles, ...state }: GameRoom) {
    return state;
}

export function activeGame(room: GameRoom) {
    switch (room.gameType) {
        case 'gomoku': return room.gomoku;
        case 'poker': return room.poker;
        default: return room.boardGame;
    }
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

    switch (room.gameType) {
        case 'gomoku':
            if (!updated.gomoku || !['playing', 'finished'].includes(updated.gomoku.phase))
                throw invalid();
            room.gomoku = updated.gomoku;
            break;
        case 'poker':
            if (!updated.poker || !['betting', 'reveal', 'finished'].includes(updated.poker.phase))
                throw invalid();
            room.poker = updated.poker;
            break;
        default:
            if (updated.boardGame?.type !== room.gameType ||
                !['playing', 'scoring', 'finished'].includes(updated.boardGame.phase))
                throw invalid();
            room.boardGame = updated.boardGame;
    }
    if (operation === 'start') {
        room.status = 'playing';
        room.returnedIds = [];
    }
    return room;
}
