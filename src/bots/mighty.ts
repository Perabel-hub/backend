import { compare, dealOut, wholeRound, type LogEvent } from './deal.js';
import { chance, gauss, roughly, type Level } from './level.js';
import { callerOf, card as cardOf, DECK, isPoint, JOKER, mightyOf, playable, rankOf, suitOf, winner, type Play, type Trick, type Trump } from './rules/mighty.js';

/** What everybody sees of the match. The rules belong to the perabel-mighty worker. */
interface Bid { trump: Trump; points: number }
type Friend = { kind: 'card'; card: number } | { kind: 'first' } | { kind: 'none' };
export interface MightyView {
    minBid: number; bids: (Bid | 'pass' | null)[]; best: (Bid & { seat: number }) | null; declarer: number | null; friend: Friend | null;
    friendSeat: number | null; trick: Trick; counts: number[]; points: number[][];
}
export interface MightyHand { cards: number[]; playable: number[]; misdeal: boolean; isFriend: boolean }
const LAST = 10, MAX = 20, SEATS = 5;

/** What the declarer's side wins or loses; the same sum as in the worker. */
function settle(bid: Bid, minBid: number, points: number, alone: boolean) {
    const won = points >= bid.points;
    let base = won ? (bid.points - minBid + 1) * 2 + points - bid.points : bid.points - points;
    if (bid.trump === -1) base *= 2;
    if (alone) base *= 2;
    if (won ? points === MAX : points <= 10) base *= 2;
    return won ? base : -base;
}

interface Table {
    hands: number[][];
    trump: Trump;
    declarer: number;
    friend: Friend;
    /** The seat that helps the declarer, as the cards lie. */
    partner: number | null;
    points: number[];
    buried: number;
}

/** How likely a card takes the trick from here on, and what it costs to give it away. */
function strength(table: Table, seat: number, card: number, trick: Trick) {
    const { trump, hands } = table;
    if (card === mightyOf(trump)) return 1;
    if (card === JOKER) return trick.number === 1 || trick.number === LAST || trick.called ? 0 : 0.95;
    const suit = suitOf(card), rank = rankOf(card);
    let higher = 0, ruff = 0;
    const after = SEATS - 1 - trick.plays.length;
    for (let i = 1; i <= after; i++) {
        const other = hands[(seat + i) % SEATS];
        let follows = false, over = false, trumps = false;
        for (const one of other) {
            if (one === JOKER || one === mightyOf(trump)) continue;
            const s = suitOf(one);
            if (s === suit) { follows = true; if (rankOf(one) > rank) over = true; }
            if (s === trump) trumps = true;
        }
        if (over) higher++;
        if (!follows && trumps && suit !== trump) ruff++;
    }
    return Math.max(0, 1 - higher * 0.6 - ruff * 0.5);
}
function cost(trump: Trump, card: number, number: number) {
    if (card === mightyOf(trump)) return 13;
    if (card === JOKER) return number >= LAST - 1 ? 0 : 11;
    const rank = rankOf(card);
    return (suitOf(card) === trump ? 2.5 + rank * 0.35 : rank === 14 ? 3 : rank * 0.08);
}

/** A sensible card for this seat. */
function habit(table: Table, trick: Trick, seat: number): number {
    const { hands, trump, declarer, partner } = table, legal = playable(hands[seat], trick, trump);
    if (legal.length === 1) return legal[0];
    const attack = (one: number) => one === declarer || one === partner, side = attack(seat);
    let best = legal[0], top = -Infinity;
    if (!trick.plays.length) {
        for (const card of legal) {
            const holds = strength(table, seat, card, { ...trick, suit: suitOf(card) });
            let value = holds * (4 + (isPoint(card) ? 2 : 0)) - cost(trump, card, trick.number) * 0.5 - (isPoint(card) ? (1 - holds) * 4 : 0);
            // The declarer draws the trumps first, and the others avoid helping with that.
            if (suitOf(card) === trump) value += side ? holds * 3 : -2;
            if (value > top) { top = value; best = card; }
        }
        return best;
    }
    const holder = winner(trick, trump, LAST), lying = trick.plays.filter(play => isPoint(play.card)).length;
    const shown = trick.plays.find(play => play.seat === holder)!.card, last = trick.plays.length === SEATS - 1, friendly = attack(holder) === side;
    const kept = last ? 1 : strength(table, seat, shown, trick);
    for (const card of legal) {
        const point = Number(isPoint(card));
        const takes = winner({ ...trick, plays: [...trick.plays, { seat, card }] }, trump, LAST) === seat;
        const ours = takes ? last ? 1 : strength(table, seat, card, trick) : friendly ? kept : 0;
        const value = (lying + point + (last ? 0 : 1)) * (ours * 2 - 1) * 2.2 - cost(trump, card, trick.number) * (takes || card === JOKER ? 0.55 : 1)
            + (takes && friendly ? -2.5 * kept : 0);
        if (value > top) { top = value; best = card; }
    }
    return best;
}

/** Plays the round to its end and returns the points of the declarer's side. */
function finish(table: Table, start: Trick, leader: number, first?: { card: number; suit?: number; callJoker?: boolean }) {
    const hands = table.hands.map(hand => [...hand]), points = [...table.points], live: Table = { ...table, hands };
    let trick: Trick = { ...start, plays: [...start.plays] }, lead = trick.plays.length ? trick.plays[0].seat : leader, next = first;
    for (;;) {
        while (trick.plays.length < SEATS) {
            const seat = (lead + trick.plays.length) % SEATS, { card, suit, callJoker } = next ?? { card: habit(live, trick, seat), suit: undefined, callJoker: undefined };
            next = undefined;
            if (!trick.plays.length) {
                if (card === JOKER) trick.suit = suit ?? bestSuit(hands[seat], live.trump);
                else trick.suit = suitOf(card);
                const holder = hands.findIndex(hand => hand.includes(JOKER));
                trick.called = card === callerOf(live.trump) && trick.number !== 1 && (callJoker ??
                    (holder >= 0 && holder !== seat && side(live, holder) !== side(live, seat)));
            }
            hands[seat].splice(hands[seat].indexOf(card), 1);
            trick.plays.push({ seat, card });
        }
        const taker = winner(trick, live.trump, LAST);
        points[taker] += trick.plays.filter(play => isPoint(play.card)).length;
        if (trick.number === 1 && live.friend.kind === 'first' && taker !== live.declarer) live.partner = taker;
        if (trick.number >= LAST) break;
        lead = taker;
        trick = { plays: [], suit: null, called: false, number: trick.number + 1 };
    }
    const total = points[live.declarer] + (live.partner === null ? 0 : points[live.partner]) + live.buried;
    return { points: total, alone: live.partner === null, partner: live.partner };
}
const side = (table: Table, seat: number) => seat === table.declarer || seat === table.partner;
const bestSuit = (hand: number[], trump: Trump) => [0, 1, 2, 3].map(suit => ({ suit, n: hand.filter(card => suitOf(card) === suit).length + Number(suit === trump) * 1.5 }))
    .reduce((a, b) => b.n > a.n ? b : a).suit;

/** Which three cards to lay aside and whom to ask for help. */
function plan(hand: number[], trump: Trump): { bury: number[]; friends: Friend[] } {
    const mighty = mightyOf(trump), lengths = [0, 1, 2, 3].map(suit => hand.filter(card => suitOf(card) === suit).length);
    const keep = (card: number) => {
        if (card === JOKER || card === mighty) return 100;
        const suit = suitOf(card), rank = rankOf(card);
        if (suit === trump) return 50 + rank;
        // Short suits go first, so that they can be trumped; points that would be lost are safe below.
        return (rank === 14 ? 30 : rank === 13 && hand.includes(cardOf(suit, 14)) ? 22 : rank * 0.35 - (isPoint(card) ? 3 : 0)) + lengths[suit] * 2.5;
    };
    const bury = [...hand].sort((a, b) => keep(a) - keep(b)).slice(0, 3);
    const wanted = [mighty, JOKER, ...(trump >= 0 ? [cardOf(trump, 14), cardOf(trump, 13)] : []), ...[0, 1, 2, 3].map(suit => cardOf(suit, 14))].filter(card => !hand.includes(card));
    return { bury, friends: [...new Set(wanted)].slice(0, 3).map(card => ({ kind: 'card', card })) };
}
const partnerOf = (hands: number[][], declarer: number, friend: Friend) => {
    if (friend.kind !== 'card') return null;
    const holder = hands.findIndex((hand, seat) => seat !== declarer && hand.includes(friend.card));
    return holder < 0 ? null : holder;
};
function asDeclarer(hands: number[][], declarer: number, trump: Trump, bury: number[], friend: Friend): Table {
    return { hands, trump, declarer, friend, partner: partnerOf(hands, declarer, friend), points: [0, 0, 0, 0, 0], buried: bury.filter(isPoint).length };
}

/** What a hand of ten could bring as declarer: points for many imagined deals, by trump. */
function prospects(own: number[], seat: number, ms: number, most: number) {
    const unseen = DECK.filter(card => !own.includes(card)), value = (trump: Trump) => own.reduce((sum, card) =>
        sum + (card === JOKER || card === mightyOf(trump) ? 3 : trump >= 0 && suitOf(card) === trump ? 1.2 + rankOf(card) / 10 : rankOf(card) === 14 ? 1.5 : 0), trump < 0 ? -0.5 : 0);
    const trumps = ([-1, 0, 1, 2, 3] as Trump[]).sort((a, b) => value(b) - value(a)).slice(0, 2), until = Date.now() + ms;
    const found = trumps.map(trump => ({ trump, games: [] as { points: number; alone: boolean }[] }));
    for (let n = 0; n < most && (n < 2 || Date.now() < until); n++) {
        const { hands, rest } = dealOut(unseen, [0, 1, 2, 3, 4].map(i => i === seat ? 0 : 10), () => true);
        for (const { trump, games } of found) {
            const all = [...own, ...rest], { bury, friends } = plan(all, trump);
            const table = hands.map((hand, i) => i === seat ? all.filter(card => !bury.includes(card)) : hand);
            games.push(finish(asDeclarer(table, seat, trump, bury, friends[0] ?? { kind: 'first' }), { plays: [], suit: null, called: false, number: 1 }, seat));
        }
    }
    return found;
}
const mean = (bid: Bid, minBid: number, games: { points: number; alone: boolean }[]) =>
    games.reduce((sum, { points, alone }) => sum + settle(bid, minBid, points, alone) * (alone ? 4 : 2), 0) / games.length;

export function playMighty(view: MightyView, hand: MightyHand, seat: number, stage: string, id: string, log: LogEvent[], level: Level, ms: number) {
    const own = hand.cards, hard = level === 'hard', { best, minBid } = view;
    if (stage === 'roundEnd') return { type: 'ready' };
    if (stage === 'bid') {
        if (hand.misdeal && !view.bids[seat]) return { type: 'misdeal' };
        let choice: Bid | null = null, top = level === 'easy' ? 1 + gauss() * 2.5 : 0.5;
        for (const { trump, games } of prospects(own, seat, ms, hard ? 400 : level === 'medium' ? 20 : 12)) {
            const points = Math.max(minBid, best ? best.points + Number(!(trump === -1 && best.trump !== -1)) : 0);
            if (points > MAX) continue;
            const bid = { trump, points }, value = mean(bid, minBid, games);
            if (value > top) { top = value; choice = bid; }
        }
        return choice ? { type: 'bid', ...choice } : { type: 'pass' };
    }
    if (stage === 'prepare') {
        const { trump, points } = best!, { bury, friends } = plan(own, trump), unseen = DECK.filter(card => !own.includes(card));
        const options = (friends.length ? friends : [{ kind: 'first' } as Friend]).slice(0, level === 'easy' ? 1 : 3);
        const results = options.map(() => [] as { points: number; alone: boolean }[]);
        const list = compare(options.map((friend, i) => ({ friend, i })), ms, hard ? 500 : 25, () => {
            const { hands } = dealOut(unseen, [0, 1, 2, 3, 4].map(i => i === seat ? 0 : 10), () => true);
            hands[seat] = own.filter(card => !bury.includes(card));
            return ({ friend, i }) => {
                const end = finish(asDeclarer(hands, seat, trump, bury, friend), { plays: [], suit: null, called: false, number: 1 }, seat);
                results[i].push(end);
                return settle({ trump, points }, minBid, end.points, end.alone) * (end.alone ? 4 : 2);
            };
        });
        const { friend, i } = list[0].option;
        let promise = points;
        // A safe hand earns more with a higher promise.
        if (hard) for (let more = points + 1; more <= MAX; more++)
            if (mean({ trump, points: more }, minBid, results[i]) > mean({ trump, points: promise }, minBid, results[i]) + 0.5) promise = more;
        return { type: 'prepare', bury, trump, points: promise, friend };
    }
    const { trick } = view, { trump } = best!, legal = hand.playable.length ? hand.playable : playable(own, trick, trump);
    const friend = view.friend ?? { kind: 'none' as const }, declarer = view.declarer!, leading = !trick.plays.length, mighty = mightyOf(trump);
    const plays = wholeRound(id, log).filter(event => event.kind === 'play') as unknown as Play[];
    const gone = new Set([...own, ...plays.map(play => play.card), ...trick.plays.map(play => play.card), ...view.points.flat()]);
    const options = legal.flatMap((card): { card: number; suit?: number; callJoker?: boolean }[] =>
        leading && card === JOKER ? [0, 1, 2, 3].map(suit => ({ card, suit })) :
            leading && card === callerOf(trump) && trick.number !== 1 && !gone.has(JOKER) ? [{ card, callJoker: true }, { card, callJoker: false }] : [{ card }]);
    const send = (option: typeof options[number]) => ({ type: 'play', suit: 0, ...option });
    if (options.length === 1) return send(options[0]);
    const voids = view.counts.map(() => new Set<number>());
    if (plays.length === (trick.number - 1) * SEATS + trick.plays.length) for (let i = 0; i < plays.length; i += SEATS) {
        const [opening, ...others] = plays.slice(i, i + SEATS), suit = suitOf(opening.card);
        if (suit >= 0) for (const play of others) if (suitOf(play.card) !== suit && play.card !== JOKER && play.card !== mighty) voids[play.seat].add(suit);
    }
    const unseen = DECK.filter(card => !gone.has(card)), counts = view.counts.map((n, i) => i === seat ? 0 : n);
    const deal = (): Table => {
        const { hands, rest } = dealOut(unseen, counts, (other, card) => card === JOKER || card === mighty || !voids[other].has(suitOf(card)));
        // Nobody lays the strongest cards aside.
        if (seat !== declarer) rest.forEach((card, i) => {
            if (card !== JOKER && card !== mighty && !(suitOf(card) === trump && rankOf(card) > 10)) return;
            const swap = hands[declarer].findIndex(other => other !== JOKER && other !== mighty && suitOf(other) !== trump);
            if (swap >= 0) [rest[i], hands[declarer][swap]] = [hands[declarer][swap], card];
        });
        hands[seat] = own;
        const partner = view.friendSeat ?? partnerOf(hands, declarer, friend);
        return { hands, trump, declarer, friend, partner, points: view.points.map(cards => cards.length), buried: rest.filter(isPoint).length };
    };
    if (level === 'easy') {
        const table = deal();
        if (chance(0.9)) { const card = habit(table, trick, seat); return send(options.find(option => option.card === card)!); }
        return send(roughly(options, ({ card }) => -cost(trump, card, trick.number), 2));
    }
    const list = compare(options, ms, hard ? 3000 : 6, () => {
        const table = deal();
        return option => {
            const end = finish(table, trick, seat, option), value = settle(best!, minBid, end.points, end.alone);
            const gain = seat === declarer ? value * (end.alone ? 4 : 2) : seat === end.partner ? value : -value;
            // Among equal results every point still counts a little.
            return gain + (side({ ...table, partner: end.partner }, seat) ? 1 : -1) * end.points * 0.3;
        };
    });
    return send(list[0].option);
}
