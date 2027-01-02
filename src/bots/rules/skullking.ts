// Copied from the perabel-skullking worker. Change it there first.
/** Suits 0-2 are ordinary, 3 is the black trump. Numbers are card ids: suit * 14 + rank - 1. */
export const TRUMP = 3;
export type Kind = 'number' | 'escape' | 'pirate' | 'tigress' | 'mermaid' | 'king' | 'loot' | 'kraken' | 'whale';
export interface Card { id: number; kind: Kind; suit?: number; rank?: number }
const specials: [Kind, number][] = [['escape', 5], ['pirate', 5], ['tigress', 1], ['mermaid', 2], ['king', 1], ['loot', 2], ['kraken', 1], ['whale', 1]];
export const CARDS: readonly Card[] = [
  ...Array.from({ length: 56 }, (_, id): Card => ({ id, kind: 'number', suit: Math.floor(id / 14), rank: id % 14 + 1 })),
  ...specials.flatMap(([kind, count]) => Array.from({ length: count }, () => kind)).map((kind, i): Card => ({ id: 56 + i, kind })),
];
const EXPANSION: Kind[] = ['loot', 'kraken', 'whale'];
export const deck = (expansion: boolean) =>
  CARDS.filter(card => expansion || !EXPANSION.includes(card.kind)).map(card => card.id);

export interface Play { seat: number; card: number; as?: 'pirate' | 'escape' }
export function kindOf(play: Play): Kind {
  const { kind } = CARDS[play.card];
  return kind === 'tigress' ? play.as ?? 'pirate' : kind;
}
const isEscape = (kind: Kind) => kind === 'escape' || kind === 'loot';

/** The suit to follow. A character that leads frees everyone; escapes pass the choice on. */
export function leadSuit(plays: Play[]): number | null {
  for (const play of plays) {
    const kind = kindOf(play);
    if (kind === 'number') return CARDS[play.card].suit!;
    if (!isEscape(kind)) return null;
  }
  return null;
}

export function playable(hand: number[], plays: Play[]): number[] {
  const suit = leadSuit(plays);
  if (suit === null || !hand.some(id => CARDS[id].suit === suit)) return hand;
  return hand.filter(id => CARDS[id].kind !== 'number' || CARDS[id].suit === suit);
}

function strongest(plays: Play[]): Play {
  const kinds = plays.map(kindOf), first = (kind: Kind) => plays[kinds.indexOf(kind)];
  const pirate = first('pirate'), mermaid = first('mermaid'), king = first('king');
  if (king) return mermaid ?? king;
  if (pirate) return pirate;
  if (mermaid) return mermaid;
  const suit = leadSuit(plays), numbers = plays.filter((_, i) => kinds[i] === 'number');
  if (!numbers.length) return plays.find((_, i) => isEscape(kinds[i])) ?? plays[0];
  const value = ({ card }: Play) => {
    const c = CARDS[card];
    return c.rank! + (c.suit === TRUMP ? 100 : c.suit === suit ? 50 : 0);
  };
  return numbers.reduce((a, b) => value(b) > value(a) ? b : a);
}

/** `winner` is null when the trick is destroyed; `next` always leads the following trick. */
export function resolve(plays: Play[]): { winner: number | null; next: number } {
  // The creature played last decides when both are on the table.
  const creature = plays.findLast(play => ['kraken', 'whale'].includes(kindOf(play)));
  if (!creature) {
    const { seat } = strongest(plays);
    return { winner: seat, next: seat };
  }
  if (kindOf(creature) === 'kraken') {
    const rest = plays.filter(play => !['kraken', 'whale'].includes(kindOf(play)));
    return { winner: null, next: rest.length ? strongest(rest).seat : creature.seat };
  }
  const numbers = plays.filter(play => kindOf(play) === 'number');
  if (!numbers.length) return { winner: null, next: creature.seat };
  // The whale strips every colour, including trump. The first of equal numbers wins.
  const best = numbers.reduce((a, b) => CARDS[b.card].rank! > CARDS[a.card].rank! ? b : a);
  return { winner: best.seat, next: best.seat };
}

/** Every card in a won trick that brings its winner a bonus, paid only when the bid is exact. */
export function bonusCards(plays: Play[], winner: number): { card: number; points: number }[] {
  const kinds = plays.map(kindOf), won = kinds[plays.findIndex(play => play.seat === winner)];
  // The whale leaves nothing of the characters.
  const caught = kinds.includes('whale') ? undefined : ({ pirate: ['mermaid', 20], king: ['pirate', 30], mermaid: ['king', 40] } as Partial<Record<Kind, [Kind, number]>>)[won];
  return plays.flatMap(({ card }, i) => {
    const { rank, suit } = CARDS[card], points = rank === 14 ? suit === TRUMP ? 20 : 10 : caught?.[0] === kinds[i] ? caught[1] : 0;
    return points ? [{ card, points }] : [];
  });
}
export const trickBonus = (plays: Play[], winner: number) => bonusCards(plays, winner).reduce((sum, { points }) => sum + points, 0);
