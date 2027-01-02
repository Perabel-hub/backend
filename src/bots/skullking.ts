import { compare, dealOut, wholeRound, type LogEvent } from './deal.js';
import { roughly, type Level } from './level.js';
import { bonusCards, CARDS, deck, kindOf, leadSuit, playable, resolve, TRUMP, type Play } from './rules/skullking.js';

/** What everybody sees of the match. The rules belong to the perabel-skullking worker. */
export interface SkullView { cards: number; bids: (number | null)[]; won: number[]; bonus: number[]; counts: number[]; trick: Play[]; lead: number }
export interface SkullHand { cards: number[]; playable: number[] }

/** The chance that a card takes a trick by itself, at a table of this size. */
function power(card: number, count: number, as?: Play['as']): number {
    const { kind, rank = 0, suit } = CARDS[card], others = count - 1;
    switch (kind) {
        case 'king': return 0.96;
        case 'tigress': return as === 'escape' ? 0 : 0.72 - others * 0.015;
        case 'pirate': return 0.74 - others * 0.015;
        case 'mermaid': return 0.55 - others * 0.03;
        case 'number': return suit === TRUMP ? Math.max(0.06, (rank / 14) ** 1.5 * (0.84 - others * 0.03)) : Math.max(0.01, (rank / 14) ** (1.2 + others * 0.75) * 0.72);
        default: return 0;
    }
}
const wins = (trick: Play[], play: Play) => resolve([...trick, play]).winner === play.seat;
const points = (cards: number, bid: number, won: number, bonus: number) =>
    bid === 0 ? won === 0 ? 10 * cards + bonus : -10 * cards : bid === won ? 20 * bid + bonus : -10 * Math.abs(bid - won);

/** A sensible play for somebody who still needs this many tricks. */
function habit(hand: number[], trick: Play[], seat: number, need: number, count: number): Play {
    const legal = hand.length > 1 && trick.length ? playable(hand, trick) : hand, last = trick.length === count - 1;
    const wanted = need > 0, pressed = need >= hand.length;
    let best: Play = { seat, card: legal[0] }, top = -Infinity;
    for (const card of legal) for (const as of CARDS[card].kind === 'tigress' ? ['pirate', 'escape'] as const : [undefined]) {
        const play: Play = as ? { seat, card, as } : { seat, card }, strength = power(card, count, as);
        const taking = !trick.length || wins(trick, play);
        // Cards that come after this one may still beat it.
        const chance = !taking ? 0 : last ? 1 : Math.min(1, strength + (trick.length ? (1 - strength) * 0.35 * trick.length / count : 0));
        let value: number;
        if (wanted) {
            value = chance * 10 - (taking ? strength * (last ? 5 : 2) : strength * 9);
            // With tricks to spare a weak lead keeps the strong cards for later.
            if (!trick.length && !pressed) value = chance > 0.6 ? chance * 8 : 3 - strength * 8;
        } else value = -chance * 12 + (taking ? 0 : strength * 6);
        if (value > top) { top = value; best = play; }
    }
    return best;
}

/** Plays the round to its end and returns what it brings each seat. */
function finish(hands: number[][], start: Play[], lead: number, bids: number[], won: number[], bonus: number[], cards: number, first?: Play) {
    const count = hands.length, left = hands.map(hand => [...hand]), taken = [...won], extra = [...bonus];
    let trick = [...start], leader = lead;
    if (trick.length) leader = trick[0].seat;
    let next = first;
    for (;;) {
        while (trick.length < count) {
            const seat = (leader + trick.length) % count;
            if (!left[seat].length) break;
            const play = next ?? habit(left[seat], trick, seat, bids[seat] - taken[seat], count);
            next = undefined;
            left[seat].splice(left[seat].indexOf(play.card), 1);
            trick.push(play);
        }
        if (!trick.length) break;
        const { winner, next: after } = resolve(trick);
        if (winner !== null) {
            taken[winner]++;
            for (const one of bonusCards(trick, winner)) extra[winner] += one.points;
        }
        leader = after;
        trick = [];
        if (left.every(hand => !hand.length)) break;
    }
    return bids.map((bid, seat) => points(cards, bid, taken[seat], extra[seat]));
}

const guess = (hand: number[], count: number) => hand.reduce((sum, card) => sum + power(card, count), 0);

export function playSkullking(view: SkullView, hand: SkullHand, seat: number, stage: string, id: string, log: LogEvent[], expansion: boolean, level: Level, ms: number) {
    if (stage === 'roundEnd') return { type: 'ready' };
    const count = view.counts.length, own = hand.cards;
    const most = level === 'easy' ? 0 : level === 'medium' ? 6 : 2000;
    if (stage === 'bid') {
        const expected = guess(own, count), all = Array.from({ length: view.cards + 1 }, (_, bid) => bid);
        if (!most) return { type: 'bid', bid: roughly(all, bid => -Math.abs(bid - expected), 0.35) };
        const unseen = deck(expansion).filter(card => !own.includes(card)), near = all.filter(bid => Math.abs(bid - expected) <= 2.6 || bid === 0);
        const list = compare(near, ms, most, () => {
            const { hands } = dealOut(unseen, view.counts.map((n, i) => i === seat ? 0 : n), () => true);
            hands[seat] = own;
            const bids = hands.map(cards => Math.max(0, Math.min(view.cards, Math.round(guess(cards, count)))));
            return bid => lead(finish(hands, [], view.lead, bids.map((other, i) => i === seat ? bid : other), view.won, view.bonus, view.cards), seat);
        });
        return { type: 'bid', bid: list[0].option };
    }
    const need = view.bids[seat]! - view.won[seat], legal = hand.playable.length ? hand.playable : playable(own, view.trick);
    const options: Play[] = legal.flatMap((card): Play[] => CARDS[card].kind === 'tigress' ? [{ seat, card, as: 'pirate' }, { seat, card, as: 'escape' }] : [{ seat, card }]);
    const send = ({ card, as }: Play) => ({ type: 'play', card, as: as ?? 'escape' });
    if (options.length === 1) return send(options[0]);
    if (!most) return send(habit(own, view.trick, seat, need, count));
    // Cards that were played, and the colours somebody could not follow.
    const plays = wholeRound(id, log).filter(event => event.kind === 'play') as unknown as Play[], gone = new Set([...own, ...plays.map(play => play.card), ...view.trick.map(play => play.card)]);
    const voids = view.counts.map(() => new Set<number>()), known = plays.length + own.length * count;
    if (known >= 0 && plays.length % count === view.trick.length) for (let i = 0; i < plays.length; i += count) {
        const trick = plays.slice(i, i + count);
        trick.forEach((play, n) => {
            const suit = leadSuit(trick.slice(0, n)), { kind, suit: shown } = CARDS[play.card];
            if (suit !== null && kind === 'number' && shown !== suit) voids[play.seat].add(suit);
        });
    }
    const unseen = deck(expansion).filter(card => !gone.has(card)), bids = view.bids.map(bid => bid ?? 0);
    const list = compare(options, ms, most, () => {
        let best: number[][] = [], fit = Infinity;
        // Hands that suit what everybody announced are more likely.
        for (let i = 0; i < (level === 'hard' ? 4 : 1); i++) {
            const { hands } = dealOut(unseen, view.counts.map((n, other) => other === seat ? 0 : n), (other, card) => !(CARDS[card].kind === 'number' && voids[other].has(CARDS[card].suit!)));
            const gap = hands.reduce((sum, cards, other) => sum + (other === seat ? 0 : Math.abs(guess(cards, count) - (bids[other] - view.won[other]))), 0);
            if (gap < fit) { fit = gap; best = hands; }
        }
        best[seat] = own;
        return play => lead(finish(best, view.trick, view.lead, bids, view.won, view.bonus, view.cards, play), seat);
    });
    return send(list[0].option);
}
/** The own points, and a little for keeping the others down. */
function lead(result: number[], seat: number) {
    return result[seat] - (result.reduce((a, b) => a + b, 0) - result[seat]) / (result.length - 1) * 0.3;
}
