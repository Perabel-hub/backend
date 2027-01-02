// Copied from the perabel-yutnori worker. Change it there first.
/**
 * Spots: 0 is the start/finish corner, 1-19 run around the outside (5, 10 and 15 are corners).
 * 20-21 lead from corner 5 to the centre 22 and 23-24 on to 15; 25-26 lead from corner 10 to the
 * centre and 27-28 on to 0.
 */
export const HOME = -1, DONE = 99, CENTER = 22;
const forward: Record<number, number> = {
  20: 21, 21: CENTER, 23: 24, 24: 15, 25: 26, 26: CENTER, 27: 28, 28: 0,
};

/** The spots passed one by one, beginning after `from`. A piece that starts on a corner turns inwards. */
export function walk(from: number, steps: number): number[] {
  const path: number[] = [];
  let at = from, previous = from;
  for (let i = 0; i < steps; i++) {
    let next: number;
    if (at === HOME) next = 1;
    else if (at === 0) next = DONE;
    else if (i === 0 && at === 5) next = 20;
    else if (i === 0 && at === 10) next = 25;
    // Stopping on the centre opens the short way home; passing through keeps the line.
    else if (at === CENTER) next = i === 0 || previous === 26 ? 27 : 23;
    else next = forward[at] ?? (at === 19 ? 0 : at + 1);
    path.push(next);
    if (next === DONE) break;
    previous = at;
    at = next;
  }
  return path;
}

/** One step back. `came` is where the piece stood before, which decides at a junction. */
export function back(at: number, came?: number): number {
  switch (at) {
    case 1: return 0;
    case 0: return came !== undefined && [27, 28, CENTER].includes(came) ? 28 : 19;
    case 15: return came !== undefined && [23, 24, CENTER, 20, 21].includes(came) ? 24 : 14;
    case 20: return 5;
    case 21: return 20;
    case CENTER: return came !== undefined && [10, 25, 26].includes(came) ? 26 : 21;
    case 23: return CENTER;
    case 25: return 10;
    case 27: return CENTER;
    default: return at - 1;
  }
}
