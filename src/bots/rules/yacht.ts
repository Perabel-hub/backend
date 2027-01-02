// Copied from the perabel-yacht worker. Change it there first.
export const UPPER = ['ones', 'twos', 'threes', 'fours', 'fives', 'sixes'] as const;
const YACHT = [...UPPER, 'choice', 'fourKind', 'fullHouse', 'smallStraight', 'largeStraight', 'yacht'] as const;
const YAHTZEE = [...UPPER, 'threeKind', 'fourKind', 'fullHouse', 'smallStraight', 'largeStraight', 'yacht', 'choice'] as const;
export type Category = typeof YAHTZEE[number];
export type Ruleset = 'yacht' | 'yahtzee';
export const categories = (rules: Ruleset): readonly Category[] => rules === 'yacht' ? YACHT : YAHTZEE;

/** The longest run of consecutive faces. */
function run(dice: number[]) {
  let best = 0, length = 0;
  for (let face = 1; face <= 6; face++) {
    length = dice.includes(face) ? length + 1 : 0;
    best = Math.max(best, length);
  }
  return best;
}

export function score(category: Category, dice: number[], rules: Ruleset): number {
  const sum = dice.reduce((a, b) => a + b, 0);
  const counts = [1, 2, 3, 4, 5, 6].map(face => dice.filter(d => d === face).length);
  const most = Math.max(...counts), fixed = rules === 'yahtzee';
  const upper = (UPPER as readonly string[]).indexOf(category);
  if (upper >= 0) return counts[upper] * (upper + 1);
  switch (category) {
    case 'choice': return sum;
    case 'threeKind': return most >= 3 ? sum : 0;
    case 'fourKind': return most >= 4 ? sum : 0;
    // Five of a kind is no full house under the yahtzee rules.
    case 'fullHouse': return (most === 5 && !fixed) || (most === 3 && counts.includes(2)) ? fixed ? 25 : sum : 0;
    case 'smallStraight': return run(dice) >= 4 ? fixed ? 30 : 15 : 0;
    case 'largeStraight': return run(dice) >= 5 ? fixed ? 40 : 30 : 0;
    case 'yacht': return most === 5 ? 50 : 0;
    default: return 0;
  }
}
