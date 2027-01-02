// Copied from the perabel-tichu worker. Change it there first.
/** Ordinary cards are suit * 13 + rank - 2 with ranks 2..14; the four special cards follow. */
export const ONE = 52, DOG = 53, PHOENIX = 54, DRAGON = 55;
export const DECK = Array.from({ length: 56 }, (_, id) => id);
export const rankOf = (id: number) => id < 52 ? id % 13 + 2 : id === ONE ? 1 : 0;
export const suitOf = (id: number) => id < 52 ? Math.floor(id / 13) : -1;
export const pointsOf = (id: number) =>
  id === DRAGON ? 25 : id === PHOENIX ? -25 : rankOf(id) === 5 ? 5 : [10, 13].includes(rankOf(id)) ? 10 : 0;

export type ComboType = 'dog' | 'single' | 'pair' | 'triple' | 'stairs' | 'fullHouse' | 'straight' | 'four' | 'flush';
export interface Combo { type: ComboType; size: number; rank: number }
export const isBomb = (combo: Combo) => combo.type === 'four' || combo.type === 'flush';

/** Names a set of cards. A lone phoenix is worth half a step more than the single it is played on. */
export function classify(cards: number[], top?: Combo | null): Combo | null {
  const size = cards.length, wild = cards.includes(PHOENIX);
  if (!size || new Set(cards).size !== size) return null;
  if (size === 1) {
    const [card] = cards;
    if (card === DOG) return { type: 'dog', size, rank: 0 };
    if (card === DRAGON) return { type: 'single', size, rank: 20 };
    if (card === PHOENIX) return { type: 'single', size, rank: (top?.type === 'single' ? top.rank : 1) + 0.5 };
    return { type: 'single', size, rank: rankOf(card) };
  }
  if (cards.includes(DOG) || cards.includes(DRAGON)) return null;
  const natural = cards.filter(card => card !== PHOENIX);
  const counts = new Map<number, number>();
  for (const card of natural) counts.set(rankOf(card), (counts.get(rankOf(card)) ?? 0) + 1);
  const ranks = [...counts.keys()].sort((a, b) => a - b), high = ranks.at(-1)!, low = ranks[0];
  const straight = () => {
    if (size < 5 || ranks.length !== natural.length) return null;
    const holes = high - low + 1 - ranks.length;
    if (!wild) return holes ? null : high;
    if (holes === 1) return high;
    if (holes) return null;
    return high < 14 ? high + 1 : low > 2 ? high : null;
  };
  if (!counts.has(1)) {
    if (ranks.length === 1) {
      if (size === 2) return { type: 'pair', size, rank: high };
      if (size === 3) return { type: 'triple', size, rank: high };
      if (size === 4 && !wild) return { type: 'four', size, rank: high };
      return null;
    }
    if (size === 5 && ranks.length === 2) {
      const [a, b] = ranks.map(rank => counts.get(rank)!);
      if (a === 2 && b === 2) return { type: 'fullHouse', size, rank: high };
      if (a === 3 || b === 3) return { type: 'fullHouse', size, rank: a === 3 ? low : high };
      return null;
    }
    if (size >= 4 && size % 2 === 0 && ranks.length === size / 2 && high - low + 1 === ranks.length &&
        [...counts.values()].every(n => n <= 2)) return { type: 'stairs', size, rank: high };
    if (!wild && straight() && natural.every(card => suitOf(card) === suitOf(natural[0]))) return { type: 'flush', size, rank: high };
  }
  const rank = straight();
  return rank ? { type: 'straight', size, rank } : null;
}

export function beats(combo: Combo, top: Combo | null | undefined): boolean {
  if (!top) return true;
  if (combo.type === 'dog' || top.type === 'dog') return false;
  if (isBomb(combo)) {
    if (!isBomb(top)) return true;
    if (combo.type !== top.type) return combo.type === 'flush';
    return combo.size !== top.size ? combo.size > top.size : combo.rank > top.rank;
  }
  // The phoenix alone cannot beat the dragon.
  return combo.type === top.type && combo.size === top.size && combo.rank > top.rank && !(top.rank === 20);
}

/** One representative for every combination in a hand that may be played on `top`. */
export function findPlays(hand: number[], top?: Combo | null): number[][] {
  const wild = hand.includes(PHOENIX), found: number[][] = [];
  const by = (rank: number) => hand.filter(card => card !== PHOENIX && rankOf(card) === rank && rank > 0);
  const add = (cards: number[]) => {
    const combo = classify(cards, top);
    if (combo && beats(combo, top) && !(combo.type === 'dog' && top)) found.push(cards);
  };
  /** Takes `want` cards of each rank, letting the phoenix fill a single gap. */
  const take = (needs: [number, number][]) => {
    const cards: number[] = [];
    let missing = 0;
    for (const [rank, want] of needs) {
      const have = by(rank).slice(0, want);
      cards.push(...have);
      missing += want - have.length;
      if (rank === 1 && !have.length) return;
      if (want > 1 && !have.length) return;
    }
    if (missing > 1 || (missing && !wild)) return;
    add(missing ? [...cards, PHOENIX] : cards);
  };
  const wants = (type: ComboType) => !top || top.type === type;
  if (wants('single')) hand.forEach(card => add([card]));
  for (let rank = 2; rank <= 14; rank++) {
    if (wants('pair')) take([[rank, 2]]);
    if (wants('triple')) take([[rank, 3]]);
    if (wants('fullHouse')) for (let pair = 2; pair <= 14; pair++) if (pair !== rank) take([[rank, 3], [pair, 2]]);
    if (by(rank).length === 4) add(by(rank));
  }
  for (let low = 1; low <= 14; low++) for (let high = low + 1; high <= 14; high++) {
    const span = Array.from({ length: high - low + 1 }, (_, i) => low + i);
    if (wants('stairs') && low > 1) take(span.map(rank => [rank, 2]));
    if (span.length >= 5) {
      if (wants('straight')) take(span.map(rank => [rank, 1]));
      for (let suit = 0; suit < 4 && low > 1; suit++) {
        const flush = span.map(rank => suit * 13 + rank - 2);
        if (flush.every(card => hand.includes(card))) add(flush);
      }
    }
  }
  const seen = new Set<string>();
  return found.filter(cards => {
    const key = [...cards].sort((a, b) => a - b).join();
    return !seen.has(key) && seen.add(key);
  });
}
