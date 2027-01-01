import { advanceClock, fall, landing, newGame, play, type BlockState, type Mode } from "./block-engine.js";
import { replay } from "./replay.js";

/** Plays a game as the page does, with a block every so many hundredths, and writes its record. */
export function playOut(seed: number, mode: Mode, every: number, until = 400, bot = true) {
  let state = newGame(seed, mode), record = "", at = 0, last = 0;
  const note = (letter: string, count = 1) => { record += letter + (at - last).toString(36) + (count > 1 ? `*${count.toString(36)}` : ""); last = at; };
  const move = (letter: string, action: "left" | "right" | "turn" | "drop", count = 1) => {
    let done = 0;
    for (; done < count; done++) { const next = play(state, action); if (next === state) break; state = next; }
    if (done) note(letter, done);
  };
  while (!state.over && state.landed < until) {
    at += every;
    state = advanceClock(state, at / 100);
    if (state.over) break;
    if (bot) {
      const { turns, side } = best(state);
      move("T", "turn", turns);
      if (side < 0) move("L", "left", -side); else if (side > 0) move("R", "right", side);
    }
    move("X", "drop");
  }
  // Whoever has enough stacks the blocks up to the end.
  while (!state.over) { at += every; state = advanceClock(state, at / 100); if (!state.over) move("X", "drop"); }
  note("E");
  return { state, record };
}
function best(state: BlockState) {
  let found = { turns: 0, side: 0, cost: Infinity };
  for (let turns = 0; turns < 4; turns++) {
    let turned = state;
    for (let i = 0; i < turns; i++) turned = play(turned, "turn");
    for (let side = -6; side <= 6; side++) {
      let moved = turned;
      for (let i = 0; i < Math.abs(side); i++) moved = play(moved, side < 0 ? "left" : "right");
      const after = play({ ...moved, piece: landing(moved) }, "drop");
      let cost = -after.cleared.length * 8;
      const tops = Array.from({ length: 10 }, (_, x) => { let y = 0; while (y < 22 && !after.board[y * 10 + x]) y++; for (let d = y; d < 22; d++) if (!after.board[d * 10 + x]) cost += 9; return 22 - y; });
      tops.forEach((top, x) => { cost += top * .6 + (x ? Math.abs(top - tops[x - 1]) : 0); });
      if (cost < found.cost) found = { turns, side, cost };
    }
  }
  return found;
}

describe("records of games", () => {
  it("come out the same when they are played again", () => {
    for (const [seed, mode, until] of [[7, "marathon", 60], [4294967295, "blitz1", 400], [11, "sprint20", 400], [3, "dig", 60]] as const) {
      const { state, record } = playOut(seed, mode, 40, until);
      expect(replay(seed, mode, record)).toEqual(state);
    }
  });
  it("keep the rules of the page", () => {
    const { state } = playOut(7, "marathon", 40, 60);
    expect([state.score, state.lines, state.landed]).toEqual(GOLDEN);
  });
  it("are refused when they cannot have been played", () => {
    const { record } = playOut(11, "sprint20", 40);
    expect(replay(12, "sprint20", record)).toBeNull();
    expect(replay(11, "sprint20", record.slice(0, -6))).toBeNull();
    expect(replay(11, "sprint20", `${record}X1`)).toBeNull();
    expect(replay(11, "sprint20", "nonsense")).toBeNull();
    expect(replay(11, "sprint20", "")).toBeNull();
    // Faster than any hand
    expect(replay(11, "sprint20", playOut(11, "sprint20", 2).record)).toBeNull();
    // Blocks that hang in the air
    expect(replay(11, "sprint20", playOut(11, "sprint20", 1500).record)).toBeNull();
  });
  it("cannot keep the server busy", () => {
    const begun = performance.now();
    expect(replay(7, "marathon", "T0*zz".repeat(10_000))).toBeNull();
    expect(replay(7, "marathon", "T0*14".repeat(100_000))).toBeNull();
    expect(performance.now() - begun).toBeLessThan(3000);
  });
  it("go on when blocks fall by themselves", () => {
    let state = newGame(5), record = "", at = 0;
    while (!state.over) { at += 80; state = fall(advanceClock(state, at / 100)); record += "G28"; }
    expect(replay(5, "marathon", record)).toEqual(state);
  });
  it("charge a late fall once, however often the player moves meanwhile", () => {
    let state = newGame(5), record = "", at = 0;
    while (!state.over) {
      at += 110;
      state = advanceClock(state, at / 100);
      const left = play(state, "left"), back = play(left, "right");
      const moved = left !== state && back !== left;
      if (moved) state = back;
      state = fall(state);
      record += moved ? "L32R0G0" : "G32";
    }
    expect(replay(5, "marathon", record)).toEqual(state);
  });
});
// The frontend checks the same numbers in tests/play-games.test.mjs. When they change, so must RULES on both sides.
const GOLDEN = [6376, 22, 70];
