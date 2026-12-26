import type { GameRequest } from '../messaging/game-transport.js';
import { activeGame } from './game-snapshot.js';
import type { GameRoom } from './room.types.js';

const drawResponseMs = 15_000;

export async function withDrawClock(request: GameRequest, dispatch: (request: GameRequest) => Promise<GameRoom>) {
    const game = activeGame(request.room);
    const clock = game?.drawClock;
    const hadRequest = !!game?.drawRequest;
    if (game?.phase === 'playing' && clock && request.operation === 'advance' && clock.expiresAt <= Date.now()) {
        game.drawRequest = null;
        game.endsAt = clock.remainingMs ? Date.now() + clock.remainingMs : undefined;
        delete game.drawClock;
        return request.room;
    }
    if (clock && request.operation === 'advance') return request.room;

    const updated = await dispatch(request);
    const next = activeGame(updated);
    if (!next) return updated;
    if (next.phase !== 'playing') {
        if (clock) next.drawRequest = null;
        delete next.drawClock;
        return updated;
    }
    if (clock && !next.drawRequest) {
        next.endsAt = clock.remainingMs ? Date.now() + clock.remainingMs : undefined;
        delete next.drawClock;
    } else if (!clock && next.drawRequest && !hadRequest) {
        const now = Date.now();
        next.drawClock = { remainingMs: next.endsAt ? Math.max(1, next.endsAt - now) : 0, expiresAt: now + drawResponseMs };
        next.endsAt = undefined;
    }
    return updated;
}
