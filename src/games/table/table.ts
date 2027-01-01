import type { TableState } from './table.types.js';

const ABSENT_DELAY = 900;

/**
 * What one member may see: their own hand, and never the secret part.
 * `openHands` adds every hand, but not for anyone who has a seat in this match, even after giving it up.
 */
export function tableView(game: TableState, viewerId?: string, openHands = false) {
    const { secret: _secret, hands, turnHidden, ...view } = game;
    const seat = viewerId ? game.players.indexOf(viewerId) : -1;
    return {
        ...view,
        turnIds: turnHidden ? game.turnIds.filter(id => id === viewerId) : game.turnIds,
        hand: seat < 0 ? null : hands[seat],
        ...(openHands && seat < 0 ? { hands } : {}),
        serverNow: Date.now(),
    };
}

/**
 * A player gave up their seat. The worker plays on for them while at least two sides are left;
 * otherwise the remaining side wins at once.
 */
export function giveUpSeat(game: TableState, id: string) {
    if (game.phase !== 'playing' || !game.players.includes(id) || game.absent.includes(id)) return;
    game.absent.push(id);
    const side = (seat: number) => game.teams?.[seat] ?? seat;
    const present = game.players.flatMap((player, seat) => game.absent.includes(player) ? [] : [seat]);
    const sides = new Set(present.map(side));
    if (sides.size > 1) {
        if (game.turnIds.includes(id)) game.wakeAt = Math.min(Date.now() + ABSENT_DELAY, game.endsAt ?? Infinity);
        return;
    }
    Object.assign(game, {
        phase: 'finished', stage: 'finished', step: game.step + 1, turnIds: [], turnHidden: undefined,
        endsAt: undefined, wakeAt: undefined, finishedAt: Date.now(),
        winnerIds: game.players.filter((_, seat) => sides.has(side(seat))),
        result: sides.size ? '다른 참가자가 모두 나가 승리' : '참가자가 나가 게임이 끝났어요.',
    });
}
