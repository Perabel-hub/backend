import type { GameRequest } from '../messaging/game-transport.js';
import { duelGame } from './game-snapshot.js';
import type { GameRoom } from './room.types.js';

const drawResponseMs = 15_000;

function offersDraw({ operation, data }: GameRequest) {
    const action = (data as { action?: unknown } | undefined)?.action;
    return operation === 'gomokuDraw' ? action === 'request' : operation === 'boardMove' && (action === 'drawRequest' || action === 'scoreRequest');
}

export async function withDrawClock(request: GameRequest, dispatch: (request: GameRequest) => Promise<GameRoom>) {
    const game = duelGame(request.room);
    const clock = game?.drawClock;
    const hadRequest = !!game?.drawRequest;
    if (game?.phase === 'playing' && clock && request.operation === 'advance' && clock.expiresAt <= Date.now()) {
        game.drawRequest = null;
        game.endsAt = clock.remainingMs ? Date.now() + clock.remainingMs : undefined;
        delete game.drawClock;
        return request.room;
    }
    if (clock && request.operation === 'advance') return request.room;

    // Each offer stops the turn clock, so it costs a turn before the same player may offer again.
    if (game?.phase === 'playing' && game.drawLocked?.includes(request.actor) && offersDraw(request))
        throw new Error('한 수를 더 둔 뒤 다시 요청할 수 있어요.');
    const moveCount = game?.moves.length ?? 0;
    const updated = await dispatch(request);
    const next = duelGame(updated);
    if (!next) return updated;
    if (next.phase !== 'playing') {
        if (clock) next.drawRequest = null;
        delete next.drawClock;
        return updated;
    }
    if (next.drawRequest && !hadRequest)
        next.drawLocked = [...(next.drawLocked ?? []), request.actor];
    else if (next.moves.length > moveCount)
        next.drawLocked = next.drawLocked?.filter(id => id !== request.actor);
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
