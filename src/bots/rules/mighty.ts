// Copied from the perabel-mighty worker. Change it there first.
/** Cards are suit * 13 + rank - 2 with ranks 2..14 (ace); suits are spade, diamond, heart, club. */
export const JOKER = 52, DECK = Array.from({ length: 53 }, (_, id) => id);
export const SPADE = 0, DIAMOND = 1, CLUB = 3;
/** -1 is a game without trump. */
export type Trump = -1 | 0 | 1 | 2 | 3;
export const card = (suit: number, rank: number) => suit * 13 + rank - 2;
export const rankOf = (id: number) => id === JOKER ? 0 : id % 13 + 2;
export const suitOf = (id: number) => id === JOKER ? -1 : Math.floor(id / 13);
export const isPoint = (id: number) => id !== JOKER && rankOf(id) >= 10;
export const mightyOf = (trump: Trump) => trump === SPADE ? card(DIAMOND, 14) : card(SPADE, 14);
export const callerOf = (trump: Trump) => trump === CLUB ? card(SPADE, 3) : card(CLUB, 3);

export interface Play { seat: number; card: number }
export interface Trick {
  plays: Play[];
  /** The suit to follow; a joker that leads names it. */
  suit: number | null;
  /** The joker was called and has to appear without its power. */
  called: boolean;
  number: number;
}

export function playable(hand: number[], trick: Trick, trump: Trump): number[] {
  const mighty = mightyOf(trump);
  if (!trick.plays.length) {
    // The first trick may not be opened with trump unless nothing else is left.
    const plain = hand.filter(id => suitOf(id) !== trump);
    return trick.number === 1 && trump >= 0 && plain.length ? plain : hand;
  }
  if (trick.called && hand.includes(JOKER)) return hand.filter(id => id === JOKER || id === mighty);
  if (!hand.some(id => suitOf(id) === trick.suit)) return hand;
  return hand.filter(id => suitOf(id) === trick.suit || id === mighty || id === JOKER);
}

export function winner(trick: Trick, trump: Trump, last: number): number {
  const mighty = mightyOf(trump);
  const value = (id: number) => {
    if (id === mighty) return 1000;
    if (id === JOKER) return trick.called || trick.number === 1 || trick.number === last ? -1 : 900;
    return rankOf(id) + (suitOf(id) === trump ? 200 : suitOf(id) === trick.suit ? 100 : 0);
  };
  return trick.plays.reduce((a, b) => value(b.card) > value(a.card) ? b : a).seat;
}
