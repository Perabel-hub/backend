import { shuffle } from './level.js';

export interface LogEvent { kind: string; seat?: number; card?: number; cards?: number[]; [key: string]: unknown }
/** What happened since the cards were dealt, as far as everybody remembers it. */
export const sinceDeal = (log: LogEvent[]) => log.slice(log.findLastIndex(event => event.kind === 'deal') + 1);

/** The log of a match only keeps its last events. A bot that is asked every few turns can remember the whole round. */
const rounds = new Map<string, LogEvent[]>();
export function wholeRound(id: string, log: LogEvent[]): LogEvent[] {
    const recent = sinceDeal(log), known = log.some(event => event.kind === 'deal') ? [] : rounds.get(id) ?? [];
    const last = Number(known.at(-1)?.n ?? 0), all = [...known, ...recent.filter(event => Number(event.n) > last)];
    rounds.delete(id);
    rounds.set(id, all);
    if (rounds.size > 200) rounds.delete(rounds.keys().next().value!);
    return all;
}

/**
 * Gives every other seat cards it could hold: as many as it has, and none that its earlier plays rule out.
 * What is left over was never dealt or lies hidden.
 */
export function dealOut(unseen: number[], counts: number[], may: (seat: number, card: number) => boolean) {
    for (let attempt = 0; ; attempt++) {
        const pack = shuffle([...unseen]), hands = counts.map(() => [] as number[]), strict = attempt < 20;
        // The seats that may hold the least choose first.
        const order = counts.map((_, seat) => seat).filter(seat => counts[seat] > 0)
            .sort((a, b) => (strict ? pack.filter(card => may(a, card)).length - counts[a] - pack.filter(card => may(b, card)).length + counts[b] : 0));
        let complete = true;
        for (const seat of order) {
            for (let i = pack.length - 1; i >= 0 && hands[seat].length < counts[seat]; i--)
                if (!strict || may(seat, pack[i])) hands[seat].push(pack.splice(i, 1)[0]);
            if (hands[seat].length < counts[seat]) complete = false;
        }
        if (complete || !strict) return { hands, rest: pack };
    }
}

/** Tries every option on the same imagined deals until the time is up, and drops the ones that fall behind. */
export function compare<T>(options: T[], ms: number, most: number, deal: () => (option: T) => number): { option: T; mean: number; games: number }[] {
    const list = options.map(option => ({ option, sum: 0, squares: 0, games: 0, mean: 0 })), until = Date.now() + (options.length > 1 ? ms : ms / 10);
    for (let n = 0; n < most && (n < 2 || Date.now() < until); n++) {
        const play = deal();
        const lead = Math.max(...list.map(one => one.mean));
        for (const one of list) {
            if (n >= 24) {
                const spread = Math.sqrt(Math.max(1, one.squares / one.games - one.mean ** 2) / one.games);
                if (one.mean < lead - 2.5 * spread) continue;
            }
            const value = play(one.option);
            one.games++;
            one.sum += value;
            one.squares += value * value;
            one.mean = one.sum / one.games;
        }
    }
    return list.sort((a, b) => b.mean - a.mean);
}
