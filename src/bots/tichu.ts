import { compare, dealOut, wholeRound, type LogEvent } from './deal.js';
import { chance, gauss, pick, roughly, type Level } from './level.js';
import { beats, classify, DECK, DOG, DRAGON, isBomb, ONE, PHOENIX, pointsOf, rankOf, type Combo, type ComboType } from './rules/tichu.js';

/** What everybody sees of the match. The rules belong to the perabel-tichu worker. */
export interface TichuView {
    counts: number[]; calls: (null | 'tichu' | 'grand')[]; trick: { seat: number; cards: number[]; combo: Combo }[];
    passed: number[]; out: number[];
}
export interface TichuHand { cards: number[]; hints: number[][]; canPass: boolean }

/** Cards that are played together, without their colours. */
interface Group { type: ComboType; size: number; rank: number; points: number }
const LORD = 20;
const partner = (seat: number) => (seat + 2) % 4, sameTeam = (a: number, b: number) => (a - b) % 2 === 0;

/** How likely a group takes the trick when it is led. */
function power({ type, size, rank }: Pick<Group, 'type' | 'size' | 'rank'>): number {
    const share = (low: number, high: number) => Math.max(0, Math.min(1, (rank - low) / (high - low)));
    switch (type) {
        case 'dog': return 0.4;
        case 'single': return rank === LORD ? 1 : rank > 14 ? 0.8 : rank === 14 ? 0.66 : rank === 13 ? 0.28 : rank === 12 ? 0.1 : 0;
        case 'pair': return share(7, 14) * 0.9;
        case 'triple': return 0.15 + share(4, 14) * 0.8;
        case 'fullHouse': return 0.35 + share(4, 14) * 0.6;
        case 'straight': return Math.min(1, 0.3 + share(6, 14) * 0.55 + (size - 5) * 0.08);
        case 'stairs': return Math.min(1, 0.5 + share(3, 14) * 0.4 + (size - 4) * 0.1);
        default: return 1;
    }
}
/** How often somebody else has to be waited for because of this group. */
const burden = (group: Group) => group.type === 'four' || group.type === 'flush' ? -0.5 : 1 - power(group) * 0.9;
const worth = (rank: number, n: number) => rank === 5 ? 5 * n : rank === 10 || rank === 13 ? 10 * n : 0;

interface Plan { burden: number; groups: Group[] }
const memory = new Map<number, Plan>();
/** The best way to split the ordinary cards into groups; `counts` holds the cards of each rank from 1 to 14. */
function split(counts: number[]): Plan {
    let low = 1;
    while (low <= 14 && !counts[low]) low++;
    if (low > 14) return { burden: 0, groups: [] };
    let key = 0;
    for (let rank = low; rank <= 14; rank++) key = key * 5 + counts[rank];
    key = key * 15 + low;
    const known = memory.get(key);
    if (known) return known;
    let best: Plan = { burden: Infinity, groups: [] };
    const attempt = (group: Group, ranks: number[], each: number) => {
        for (const rank of ranks) counts[rank] -= each;
        const rest = split(counts);
        for (const rank of ranks) counts[rank] += each;
        // A triple will often carry a pair along.
        const total = rest.burden + burden(group) - (group.type === 'triple' ? 0.3 : 0);
        if (total < best.burden) best = { burden: total, groups: [group, ...rest.groups] };
    };
    const n = counts[low];
    for (let size = n; size >= 1; size--)
        attempt({ type: size === 4 ? 'four' : size === 3 ? 'triple' : size === 2 ? 'pair' : 'single', size, rank: low, points: worth(low, size) }, [low], size);
    for (const each of [1, 2]) {
        const ranks = [low];
        let points = worth(low, each);
        for (let rank = low + 1; rank <= 14 && counts[rank] >= each && counts[low] >= each && !(each === 2 && low === 1); rank++) {
            ranks.push(rank);
            points += worth(rank, each);
            if (each === 1 ? ranks.length >= 5 : ranks.length >= 2) attempt({ type: each === 1 ? 'straight' : 'stairs', size: ranks.length * each, rank, points }, ranks, each);
        }
    }
    if (memory.size > 200_000) memory.clear();
    memory.set(key, best);
    return best;
}

function plan(cards: number[]): Plan {
    const counts = Array<number>(15).fill(0), extra: Group[] = [];
    let wild = false;
    for (const card of cards) {
        if (card === DRAGON) extra.push({ type: 'single', size: 1, rank: LORD, points: 25 });
        else if (card === DOG) extra.push({ type: 'dog', size: 1, rank: 0, points: 0 });
        else if (card === PHOENIX) wild = true;
        else counts[rankOf(card)]++;
    }
    let best = split(counts);
    if (wild) {
        const alone: Group = { type: 'single', size: 1, rank: 14.5, points: -25 };
        best = { burden: best.burden + burden(alone), groups: [alone, ...best.groups] };
        for (let rank = 2; rank <= 14; rank++) {
            // The phoenix never makes a bomb.
            if (counts[rank] >= 3 || (!counts[rank] && !(counts[rank - 1] || counts[rank + 1]))) continue;
            counts[rank]++;
            const other = split(counts);
            counts[rank]--;
            if (other.burden < best.burden && !other.groups.some(group => group.type === 'single' && group.rank === rank))
                best = { burden: other.burden, groups: other.groups.map((group, i, all) => i === all.findIndex(one => one.type !== 'single') ? { ...group, points: group.points - 25 } : group) };
        }
    }
    const groups = [...best.groups, ...extra], pairs = groups.filter(group => group.type === 'pair').sort((a, b) => a.rank - b.rank);
    for (const triple of groups.filter(group => group.type === 'triple').sort((a, b) => a.rank - b.rank)) {
        const pair = pairs[0];
        if (!pair || pair.rank > 12) break;
        pairs.shift();
        groups.splice(groups.indexOf(pair), 1);
        groups[groups.indexOf(triple)] = { type: 'fullHouse', size: 5, rank: triple.rank, points: triple.points + pair.points };
    }
    return { groups, burden: groups.reduce((sum, group) => sum + burden(group), 0) };
}

interface Trick { seat: number; group: Group; points: number }
/** Plays the round to its end with simple habits. Returns the points of the two teams. */
function finish(hands: Group[][], counts: number[], start: Trick | null, turn: number, gained: number[], out: number[], calls: TichuView['calls']): [number, number] {
    const points = [...gained], order = [...out], left = [...counts], groups = hands.map(hand => [...hand]);
    let trick = start, seat = turn, quiet = 0;
    const over = () => order.length >= 3 || (order.length === 2 && sameTeam(order[0], order[1]));
    const active = (from: number) => { for (let i = 0; i < 4; i++) if (left[(from + i) % 4] > 0) return (from + i) % 4; return from; };
    const collect = () => {
        const { seat: taker, points: won, group } = trick!;
        const to = group.rank === LORD && group.type === 'single' ? left[(taker + 1) % 4] >= left[(taker + 3) % 4] ? (taker + 1) % 4 : (taker + 3) % 4 : taker;
        points[to] += won;
        trick = null;
        quiet = 0;
        return taker;
    };
    for (let step = 0; step < 300 && !over(); step++) {
        if (trick && seat === trick.seat) { seat = active(collect()); continue; }
        const own = groups[seat];
        if (!left[seat]) { seat = (seat + 1) % 4; continue; }
        let played: Group | undefined;
        if (!trick) {
            const mate = partner(seat), pressed = [1, 3].some(d => left[(seat + d) % 4] === 1), hurry = own.length <= 2;
            let top = -Infinity;
            for (const group of own) {
                let value = group.type === 'dog' ? (left[mate] && own.length > 2 ? 0.9 - left[mate] * 0.03 : hurry ? 0.2 : 0.35)
                    : hurry ? power(group) + 1 : 1 - power(group) + group.size * 0.03 + (group.rank === 1 ? 0.3 : 0);
                if (pressed && group.type === 'single') value += group.rank / 14 - 1.5;
                if (isBomb(group)) value -= hurry ? 0 : 1;
                if (value > top) { top = value; played = group; }
            }
        } else {
            const { group: shown } = trick, friendly = sameTeam(seat, trick.seat), close = left[trick.seat] <= 4;
            if (shown.type !== 'dog') for (const group of own) {
                if (group.type !== shown.type || group.size !== shown.size || group.rank <= shown.rank || (shown.rank === LORD)) continue;
                if (!played || group.rank < played.rank) played = group;
            }
            if (played) {
                const strong = power(played) > 0.5;
                if (friendly && left[seat] > played.size && (strong || close || shown.rank >= 11)) played = undefined;
                else if (!friendly && strong && own.length > 3 && !close && trick.points < 10 && Math.random() < 0.5) played = undefined;
            }
            if (!played && !friendly && (close || trick.points >= 20)) played = own.find(group => isBomb(group) && (!isBomb(shown) || group.rank > shown.rank));
        }
        if (!played) {
            quiet++;
            seat = (seat + 1) % 4;
            if (quiet > 4) seat = active(collect());
            continue;
        }
        quiet = 0;
        own.splice(own.indexOf(played), 1);
        left[seat] = Math.max(0, left[seat] - played.size);
        if (!own.length) { left[seat] = 0; order.push(seat); }
        if (played.type === 'dog') { trick = null; seat = active(partner(seat)); continue; }
        trick = { seat, group: played.rank === 14.5 && trick ? { ...played, rank: trick.group.rank + 0.5 } : played, points: (trick?.points ?? 0) + played.points };
        seat = (seat + 1) % 4;
    }
    if (trick) collect();
    const result: [number, number] = [0, 0], first = order[0];
    if (order.length === 2) result[first % 2] = 200;
    else {
        const last = [0, 1, 2, 3].find(i => !order.includes(i)) ?? 0;
        result[1 - last % 2] += groups[last].reduce((sum, group) => sum + group.points, 0);
        points.forEach((won, i) => { result[(i === last ? first : i) % 2] += won; });
    }
    calls.forEach((call, i) => { if (call) result[i % 2] += (call === 'grand' ? 200 : 100) * (i === first ? 1 : -1); });
    return result;
}

/** How often this hand is the first to be empty. */
function goesFirst(cards: number[], seat: number, ms: number, most: number) {
    const unseen = DECK.filter(card => !cards.includes(card)), until = Date.now() + ms;
    let first = 0, games = 0;
    for (; games < most && (games < 4 || Date.now() < until); games++) {
        // Somebody who has seen eight cards still gets six more.
        const { hands, rest } = dealOut(unseen, [0, 1, 2, 3].map(i => i === seat ? 0 : 14), () => true);
        hands[seat] = [...cards, ...rest];
        const starter = hands.findIndex(hand => hand.includes(ONE)), calls = [0, 1, 2, 3].map(i => i === seat ? 'tichu' as const : null);
        const end = finish(hands.map(hand => plan(hand).groups), hands.map(hand => hand.length), null, starter, [0, 0, 0, 0], [], calls);
        const gap = end[seat % 2] - end[1 - seat % 2];
        // Without the call the gap of a won round lies between -100 and 200.
        if (gap > 0 && (end[0] + end[1] === 200 || end[0] + end[1] === 300)) first++;
    }
    return first / games;
}

export function playTichu(view: TichuView, hand: TichuHand, seat: number, stage: string, id: string, log: LogEvent[], level: Level, ms: number) {
    const own = hand.cards, hard = level === 'hard', mate = partner(seat), blur = level === 'easy' ? 0.55 : level === 'medium' ? 0.2 : 0;
    if (stage === 'roundEnd') return { type: 'ready' };
    if (stage === 'dragon') {
        const [a, b] = [(seat + 1) % 4, (seat + 3) % 4];
        return { type: 'dragon', to: view.counts[a] >= view.counts[b] ? a : b };
    }
    if (stage === 'grand') {
        const strong = own.reduce((sum, card) => sum + (card === DRAGON ? 2.2 : card === PHOENIX ? 2.4 : rankOf(card) === 14 ? 1 : rankOf(card) === 13 ? 0.3 : card === DOG ? -1 : 0), 0);
        const call = strong > 2.6 && !view.calls[mate] && (hard ? goesFirst(own, seat, ms, 600) > 0.6 : strong > (level === 'easy' ? 4.4 : 4));
        return { type: 'grand', call };
    }
    if (stage === 'pass') {
        const full = plan(own).burden, loss = (card: number) => plan(own.filter(other => other !== card)).burden - full;
        const ready = full < 2.4 || view.calls[seat];
        const plain = own.filter(card => card < 52).sort((a, b) => rankOf(a) - rankOf(b));
        // The opponents get cards that are useless here, and nothing that counts.
        const junk = (card: number) => -loss(card) * 1.2 - rankOf(card) * 0.16 - pointsOf(card) * 0.03 + gauss() * blur;
        const give = [...plain].sort((a, b) => junk(b) - junk(a)), first = own.includes(DOG) && ready ? DOG : give.find(card => true)!;
        const second = give.find(card => card !== first && rankOf(card) !== rankOf(first)) ?? give.find(card => card !== first)!;
        const rest = own.filter(card => card !== first && card !== second && card !== DOG);
        const help = (card: number) => (card === DRAGON ? 1.2 : card === PHOENIX ? 1.2 : rankOf(card) / 14) * (ready ? 0.6 : 1.7) - loss(card) * (ready ? 1.6 : 0.7) + gauss() * blur;
        const gift = rest.reduce((a, b) => help(b) > help(a) ? b : a);
        return { type: 'pass', cards: [first, gift, second] };
    }
    if (own.length === 14 && !view.calls[seat] && !view.calls[mate]) {
        const { burden: load } = plan(own);
        if (hard ? load < 3.6 && goesFirst(own, seat, ms * 0.5, 400) > 0.62 : load < (level === 'easy' ? 1.1 : 1.5)) return { type: 'tichu' };
    }
    const current = view.trick.at(-1), shown = current?.combo, enemies = [1, 3].map(d => view.counts[(seat + d) % 4]).filter(Boolean);
    const lying = view.trick.reduce((sum, play) => sum + play.cards.reduce((n, card) => n + pointsOf(card), 0), 0);
    const friendly = !!current && sameTeam(seat, current.seat), close = Math.min(...enemies, 14), before = plan(own).burden;
    /** What a play does for the own hand and for the trick; not to play is worth 0. */
    const judge = (cards: number[]) => {
        if (!cards.length) return 0;
        const combo = classify(cards, shown)!, rest = own.filter(card => !cards.includes(card));
        if (!rest.length) return 50;
        const group = { type: combo.type, size: combo.size, rank: cards[0] === DRAGON && cards.length === 1 ? LORD : combo.rank }, strong = power(group);
        let value = before - plan(rest).burden;
        if (!current) {
            value += (isBomb(combo) ? -1 : 0) - strong * 0.15;
            if (combo.type === 'dog') value += view.counts[mate] ? (view.calls[mate] ? 1 : 0) - 0.1 : -0.3;
            if (close === 1 && combo.type === 'single') value += strong - 1.2;
            return value;
        }
        value += strong * 0.45 + Math.max(0, lying) * 0.012;
        if (friendly) value -= view.calls[mate] || view.counts[mate] <= 3 ? 2.5 : 0.35 + strong * 1.1 + Number(shown!.rank >= 11) * 0.5;
        else if (view.counts[current.seat] <= 3) value += 0.8;
        if (isBomb(combo)) value -= friendly ? 3 : close <= 4 || lying >= 20 || view.calls[current.seat] ? 0 : 1.2;
        return value;
    };
    const plays = [...hand.hints, ...(hand.canPass ? [[]] : [])].filter(cards => !cards.length || beats(classify(cards, shown)!, shown));
    const send = (cards: number[]) => {
        if (!cards.length) return { type: 'skip' };
        // The sparrow asks for a high card that the others must still have.
        const missing = [14, 13, 12, 11, 10].filter(rank => !own.some(card => rankOf(card) === rank));
        return { type: 'play', cards, ...(cards.includes(ONE) && (level !== 'easy' || chance(0.6)) ? { wish: missing.length ? missing[0] : pick([14, 13, 12]) } : {}) };
    };
    if (plays.length === 1) return send(plays[0]);
    const rated = plays.map(cards => ({ cards, value: judge(cards) })).sort((a, b) => b.value - a.value);
    if (!hard || rated[0].value >= 50) return send(roughly(rated, ({ value }) => value, blur).cards);

    const gone = new Set([...own, ...wholeRound(id, log).filter(event => event.kind === 'play' || event.kind === 'bomb').flatMap(event => event.cards ?? [])]);
    const unseen = DECK.filter(card => !gone.has(card)), list = rated.slice(0, 7);
    const after = list.map(({ cards }) => plan(own.filter(card => !cards.includes(card))).groups), next = (seat + 1) % 4;
    const start: Trick | null = current ? { seat: current.seat, points: lying, group: { ...shown!, rank: current.cards[0] === DRAGON ? LORD : shown!.rank, points: 0 } } : null;
    const result = compare(list.map(({ cards, value }, i) => ({ cards, value, i })), ms, 4000, () => {
        const { hands } = dealOut(unseen, view.counts.map((n, i) => i === seat ? 0 : n), () => true), plans = hands.map(cards => plan(cards).groups);
        return ({ cards, value, i }) => {
            const counts = [...view.counts], groups = [...plans], out = [...view.out], combo = cards.length ? classify(cards, shown)! : null;
            counts[seat] -= cards.length;
            groups[seat] = after[i];
            if (!counts[seat]) out.push(seat);
            let trick = start, turn = next;
            if (combo?.type === 'dog') turn = mate;
            else if (combo) trick = { seat, points: lying + cards.reduce((sum, card) => sum + pointsOf(card), 0), group: { ...combo, rank: cards[0] === DRAGON && cards.length === 1 ? LORD : combo.rank, points: 0 } };
            const end = finish(groups, counts, trick, turn, [0, 0, 0, 0], out, view.calls);
            return end[seat % 2] - end[1 - seat % 2] + value * 12;
        };
    });
    return send(result[0].option.cards);
}
