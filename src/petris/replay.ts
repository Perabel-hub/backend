import { advanceClock, fall, fallDelay, isGrounded, levelOf, newGame, play, type BlockAction, type BlockState, type Mode } from "./block-engine.js";

/** What a letter of the record stands for. Each is followed by the hundredths of a second since the one before, and `*` with how often it was done at once. */
const actions: Record<string, BlockAction | "gravity"> = { L: "left", R: "right", T: "turn", C: "counter", F: "flip", D: "down", X: "drop", H: "hold", G: "gravity" };
/** Nobody places more blocks in a second for a whole game. */
const FASTEST = 10;
/** How late blocks may fall all in all, in milliseconds and as a part of the time played. Slow devices and rests need some room. */
const LATE = 10_000, LATE_SHARE = .1, GRACE = 250;
/** A block on the ground lands after this time. */
const LOOSE = 450;
/** A block moves no farther at once than over the whole board, and a game of hours has fewer moves than this. More would only keep the server busy. */
const AT_ONCE = 45, MOVES = 400_000;

/** Plays a recorded game again. Returns how it ended, or nothing when it cannot have been played like that. */
export function replay(seed: number, mode: Mode, record: string): BlockState | null {
  const step = /([LRTCFDXHGE])([0-9a-z]{1,6})(?:\*([0-9a-z]{1,2}))?/y;
  let state = newGame(seed, mode), hundredths = 0, since = 0, late = 0, charged = 0, moves = 0, done = false;
  while (step.lastIndex < record.length) {
    const found = step.exec(record);
    // Nothing follows the end of a game.
    if (!found || done) return null;
    const [, letter, passed, times = "1"] = found, count = parseInt(times, 36);
    if (count > AT_ONCE || (moves += count) > MOVES) return null;
    hundredths += parseInt(passed, 36);
    const delay = fallDelay(levelOf(state)), due = isGrounded(state) ? Math.max(LOOSE, delay) : delay;
    // Moves to the side do not end the wait for a fall, so only what is new of it counts.
    const overdue = hundredths * 10 - since - due - GRACE;
    if (overdue > charged) { late += overdue - charged; charged = overdue; }
    const before = state = advanceClock(state, hundredths / 100);
    if (letter === "E") { done = true; continue; }
    const action = actions[letter];
    for (let i = 0; i < count; i++) {
      const next = action === "gravity" ? fall(state) : play(state, action);
      if (next === state) return null;
      state = next;
    }
    if (state.piece.y !== before.piece.y || state.turns !== before.turns || state.landed !== before.landed || state.held !== before.held) { since = hundredths * 10; charged = 0; }
  }
  if (!state.over || state.landed > FASTEST * (1 + state.elapsed) || late > LATE + state.elapsed * 1000 * LATE_SHARE) return null;
  return state;
}
