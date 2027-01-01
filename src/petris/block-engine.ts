// The same file as features/perabel/solo/blocks/block-engine.ts in the frontend. Change both together, and RULES in ranks.ts with them.
/** Rules of the falling block game. Every function returns a new state, so the same seed and moves always give the same game. */
export const COLUMNS = 10;
/** The field is twenty rows high. New blocks enter in the open rows over it, which are seen as well, and blocks may be stacked up through them. */
export const FIELD = 20, OPEN = 2;
/** All rows that are seen, from the top. */
export const ROWS = FIELD + OPEN;
/** Rows over them that are not seen. What is pushed or stacked up into them is kept and comes down again: forty rows in all. */
export const HIDDEN = 18;
export const BLOCK_COLORS = ["#20daff", "#ffcd32", "#ae68ff", "#4986ff", "#ff813b", "#45e6a3", "#ff467d", "#62728d"];
/** What the board shows before the first game. */
export const SAMPLE: readonly number[] = ["4000000000", "4440000005", "0220000055", "6220300775", "6613334770", "0611144440"].join("").padStart(COLUMNS * ROWS, "0").split("").map(Number);
export const PREVIEWS = 5;
const LINE_POINTS = [0, 100, 300, 500, 800];
/** Points for a spin that clears this many rows, instead of the usual ones. A spin alone is worth nothing. */
const SPIN_POINTS = [0, 800, 1200, 1600, 2000];
const MINI_POINTS = [0, 200, 400, 600, 800];
/** A block on the ground stays loose a little longer after a turn, but not for ever. */
export const MOST_TURNS = 15;

type Cell = readonly [x: number, y: number];
/** Cells of each block inside a square of the given size. */
const SHAPES: readonly { size: number; cells: readonly Cell[] }[] = [
  { size: 4, cells: [[0, 1], [1, 1], [2, 1], [3, 1]] },
  { size: 2, cells: [[0, 0], [1, 0], [0, 1], [1, 1]] },
  { size: 3, cells: [[1, 0], [0, 1], [1, 1], [2, 1]] },
  { size: 3, cells: [[0, 0], [0, 1], [1, 1], [2, 1]] },
  { size: 3, cells: [[2, 0], [0, 1], [1, 1], [2, 1]] },
  { size: 3, cells: [[1, 0], [2, 0], [0, 1], [1, 1]] },
  { size: 3, cells: [[0, 0], [1, 0], [1, 1], [2, 1]] },
];

/** Steps aside that a turned block tries in this order until it fits, to the right and up. They follow the usual rotation system. */
type Kicks = Readonly<Record<string, readonly Cell[]>>;
const KICKS: Kicks = {
  "01": [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]], "10": [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  "12": [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]], "21": [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  "23": [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]], "32": [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  "30": [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]], "03": [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
};
const LONG_KICKS: Kicks = {
  "01": [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]], "10": [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]],
  "12": [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]], "21": [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]],
  "23": [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]], "32": [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]],
  "30": [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]], "03": [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]],
};
const HALF_KICKS: Kicks = {
  "02": [[0, 0], [0, 1], [1, 1], [-1, 1], [1, 0], [-1, 0]], "20": [[0, 0], [0, -1], [-1, -1], [1, -1], [-1, 0], [1, 0]],
  "13": [[0, 0], [1, 0], [1, 2], [1, 1], [0, 2], [0, 1]], "31": [[0, 0], [-1, 0], [-1, 2], [-1, 1], [0, 2], [0, 1]],
};
/** Letters by which players know the blocks. */
export const LETTERS = ["I", "O", "T", "J", "L", "S", "Z"];
/** A block that was turned into a place it could not have fallen into. A mini one is easier and worth less. */
export type Spin = { kind: number; mini: boolean };

export type Piece = { kind: number; turn: number; x: number; y: number };
export type Family = "marathon" | "sprint" | "dig" | "blitz";
type Rules = { family: Family; label: string; /** What tells it from others of its family. */ size: string; /** Rows to clear in a race, where only the time counts. */ target: number; /** Seconds until it ends. */ limit: number };
const race = (family: Family, label: string, target: number): Rules => ({ family, label, size: `${target}줄`, target, limit: 0 });
const blitz = (minutes: number): Rules => ({ family: "blitz", label: `블리츠 · ${minutes}분`, size: `${minutes}분`, target: 0, limit: minutes * 60 });
/** An endless game for points, races for time, and games for points against the clock. */
export const modes = {
  marathon: { family: "marathon", label: "마라톤", size: "", target: 0, limit: 0 } as Rules,
  sprint20: race("sprint", "스프린트 · 20줄", 20), sprint40: race("sprint", "스프린트 · 40줄", 40), sprint100: race("sprint", "스프린트 · 100줄", 100),
  dig: race("dig", "디그", 100),
  blitz1: blitz(1), blitz2: blitz(2), blitz5: blitz(5),
};
export type Mode = keyof typeof modes;
export const modesOf = (family: Family) => (Object.keys(modes) as Mode[]).filter(mode => modes[mode].family === family);
/** The number of a cell that came up from below. */
export const RISING = 8;
/** Rows that rise in the dig mode, and that always stay on the board. */
export const RISING_ROWS = 7;
export type BlockState = {
  mode: Mode;
  elapsed: number;
  /** 0 for an empty cell, otherwise the block number. */
  board: readonly number[];
  /** The hidden rows over it, from the top. */
  above: readonly number[];
  piece: Piece;
  queue: readonly number[];
  held: number | null;
  /** A block may be held once until the next one lands. */
  canHold: boolean;
  seed: number;
  score: number;
  /** Full rows so far. In the dig mode only those count that came up from below. */
  lines: number;
  /** How many blocks have landed. */
  landed: number;
  /** Row positions before compaction, for the most recent landing. */
  cleared: number[];
  /** How many rows came up from below with the most recent landing. */
  risen: number;
  /** Which kick the last turn needed, from 1 on, or 0 when the block has moved in another way since. */
  twist: number;
  /** Turns of the falling block that ended on the ground or lifted it. Turns in the air do not count. */
  turns: number;
  /** How many blocks in a row have cleared something, up to the most recent one. */
  combo: number;
  /** The most recent landing left the board empty. */
  perfect: boolean;
  /** The spin with which the most recent landing cleared rows. */
  spin: Spin | null;
  /** The last rows were cleared by a spin or four at once, and so were the most recent ones as well. */
  strong: boolean;
  chained: boolean;
  over: boolean;
};
export type BlockAction = "left" | "right" | "turn" | "counter" | "flip" | "down" | "drop" | "hold";

export function shapeCells(kind: number, turn = 0): Cell[] {
  const { size, cells } = SHAPES[kind - 1];
  return cells.map(([x, y]) => {
    for (let i = 0; i < turn; i++) [x, y] = [size - 1 - y, x];
    return [x, y];
  });
}
export const pieceCells = (piece: Piece): Cell[] => shapeCells(piece.kind, piece.turn).map(([x, y]) => [x + piece.x, y + piece.y]);

function random(seed: number): [value: number, seed: number] {
  const next = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(next ^ (next >>> 15), 1 | next);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return [((t ^ (t >>> 14)) >>> 0) / 4294967296, next];
}
/** Rows from below, each with one empty cell in a random column. */
function risingRows(count: number, seed: number): [rows: number[], seed: number] {
  const rows: number[] = [];
  for (let i = 0; i < count; i++) {
    let value;
    [value, seed] = random(seed);
    const gap = Math.floor(value * COLUMNS);
    for (let x = 0; x < COLUMNS; x++) rows.push(x === gap ? 0 : RISING);
  }
  return [rows, seed];
}
/** Deals all seven blocks in random order before any of them repeats. */
function refill(queue: readonly number[], seed: number): [number[], number] {
  const bag = [1, 2, 3, 4, 5, 6, 7];
  for (let i = bag.length - 1; i > 0; i--) {
    let value;
    [value, seed] = random(seed);
    const j = Math.floor(value * (i + 1));
    [bag[i], bag[j]] = [bag[j], bag[i]];
  }
  return [[...queue, ...bag], seed];
}
const entering = (kind: number): Piece => ({ kind, turn: 0, x: Math.floor((COLUMNS - SHAPES[kind - 1].size) / 2), y: 0 });
type Field = { board: readonly number[]; above?: readonly number[] };
const filled = ({ board, above }: Field, x: number, y: number) => !!(y < 0 ? above?.[(y + HIDDEN) * COLUMNS + x] : board[y * COLUMNS + x]);
const fits = (field: Field, piece: Piece) =>
  pieceCells(piece).every(([x, y]) => x >= 0 && x < COLUMNS && y < ROWS && y >= -HIDDEN && !filled(field, x, y));
/** Brings a block in. The game ends when others lie in its place (block out); right after a clear it may enter higher up instead. */
function admit(state: BlockState, kind: number): BlockState {
  const piece = entering(kind), highest = state.cleared.length ? -HIDDEN : 0;
  let y = piece.y;
  while (y > highest && !fits(state, { ...piece, y })) y--;
  const free = fits(state, { ...piece, y });
  return { ...state, piece: free ? { ...piece, y } : piece, twist: 0, turns: 0, over: !free };
}
function enter(state: BlockState): BlockState {
  let { queue, seed } = state;
  if (queue.length <= PREVIEWS) [queue, seed] = refill(queue, seed);
  return admit({ ...state, queue: queue.slice(1), seed }, queue[0]);
}
export function newGame(seed: number, mode: Mode = "marathon"): BlockState {
  let below: number[] = [];
  if (mode === "dig") [below, seed] = risingRows(RISING_ROWS, seed);
  const board = [...Array(COLUMNS * ROWS - below.length).fill(0), ...below];
  return enter({ mode, elapsed: 0, board, above: Array(HIDDEN * COLUMNS).fill(0), piece: entering(1), queue: [], held: null, canHold: true, seed, score: 0, lines: 0, landed: 0, cleared: [], risen: 0, twist: 0, turns: 0, combo: 0, perfect: false, spin: null, strong: false, chained: false, over: false });
}
/** Every ten rows make the game faster, and in the endless one every minute as well. */
const MINUTE = 60;
export const levelOf = ({ mode, lines, elapsed }: BlockState) => Math.floor(lines / 10) + (mode === "marathon" ? Math.floor(elapsed / MINUTE) : 0) + 1;
/** Milliseconds a block takes to fall one row. */
export const fallDelay = (level: number) => Math.max(25, Math.round(800 * 0.85 ** (level - 1)));
/** The goal of a race is reached, or the time of a game against the clock is over. */
export function isWon({ mode, lines, elapsed }: BlockState) {
  const { target, limit } = modes[mode];
  return target > 0 && lines >= target || limit > 0 && elapsed >= limit;
}
export const isGrounded = ({ board, above, piece }: BlockState) => !fits({ board, above }, { ...piece, y: piece.y + 1 });

export function landing({ piece, ...field }: Field & { piece: Piece }): Piece {
  let y = piece.y;
  while (fits(field, { ...piece, y: y + 1 })) y++;
  return { ...piece, y };
}
/** The spin the block would score if it landed here. */
export function spinOf(state: BlockState): Spin | null {
  const { piece, twist } = state, { kind, x, y, turn } = piece;
  if (!twist || kind === 2 || !isGrounded(state)) return null;
  if (kind !== 3) {
    // The others count when they are stuck on every side.
    const stuck = [[-1, 0], [1, 0], [0, -1]].every(([dx, dy]) => !fits(state, { ...piece, x: x + dx, y: y + dy }));
    return stuck ? { kind, mini: false } : null;
  }
  // Three of the four corners around the middle of a T have to be filled, clockwise from the top left.
  const corners = [[x, y], [x + 2, y], [x + 2, y + 2], [x, y + 2]].map(([cx, cy]) => cx < 0 || cx >= COLUMNS || cy >= ROWS || filled(state, cx, cy));
  if (corners.filter(Boolean).length < 3) return null;
  return { kind, mini: !(corners[turn] && corners[(turn + 1) % 4]) && twist !== 5 };
}
function land(state: BlockState): BlockState {
  // The hidden rows and the board as one field
  const field = [...state.above, ...state.board], cells = pieceCells(state.piece);
  for (const [x, y] of cells) field[(y + HIDDEN) * COLUMNS + x] = state.piece.kind;
  const rows = Array.from({ length: HIDDEN + ROWS }, (_, y) => field.slice(y * COLUMNS, (y + 1) * COLUMNS));
  const cleared = rows.flatMap((row, y) => row.includes(0) ? [] : [y - HIDDEN]);
  const remaining = rows.filter(row => row.includes(0)).flat();
  // Every cleared row from below is followed by a new one, so there are always as many to dig through.
  const risen = state.mode === "dig" ? cleared.filter(y => rows[y + HIDDEN].includes(RISING)).length : 0;
  const [below, seed] = risingRows(risen, state.seed);
  const spin = cleared.length ? spinOf(state) : null, strong = cleared.length === 4 || !!spin, chained = strong && state.strong;
  const points = (spin ? (spin.mini ? MINI_POINTS : SPIN_POINTS) : LINE_POINTS)[cleared.length] * (chained ? 1.5 : 1);
  const after = [...Array((cleared.length - risen) * COLUMNS).fill(0), ...remaining, ...below];
  const next = {
    ...state,
    combo: cleared.length ? state.combo + 1 : 0,
    perfect: cleared.length > 0 && !risen && !remaining.some(Boolean),
    spin,
    chained,
    strong: cleared.length ? strong : state.strong,
    seed,
    cleared,
    risen,
    above: after.slice(0, HIDDEN * COLUMNS),
    board: after.slice(HIDDEN * COLUMNS),
    canHold: true,
    score: state.score + points * levelOf(state),
    lines: state.lines + (state.mode === "dig" ? risen : cleared.length),
    landed: state.landed + 1,
  };
  // Blocks may come to rest over the field. Only a new one without room ends the game.
  return isWon(next) ? { ...next, over: true } : enter(next);
}

/** One row down by itself. A block that can not fall any further lands. */
export function fall(state: BlockState): BlockState {
  if (state.over) return state;
  return isGrounded(state) ? land(state) : { ...state, twist: 0, piece: { ...state.piece, y: state.piece.y + 1 } };
}
export function play(state: BlockState, action: BlockAction): BlockState {
  if (state.over) return state;
  const { piece } = state;
  if (action === "drop") {
    const end = landing(state);
    return land({ ...state, piece: end, twist: end.y > piece.y ? 0 : state.twist, score: state.score + (end.y - piece.y) * 2 });
  }
  if (action === "down") return isGrounded(state) ? state : { ...fall(state), score: state.score + 1 };
  if (action === "hold") {
    if (!state.canHold) return state;
    const next = { ...state, held: piece.kind, canHold: false, cleared: [] };
    if (state.held === null) return enter(next);
    return admit(next, state.held);
  }
  if (action === "turn" || action === "counter" || action === "flip") {
    const turns = action === "turn" ? 1 : action === "counter" ? 3 : 2;
    const turned = { ...piece, turn: (piece.turn + turns) % 4 };
    const kicks = piece.kind === 2 ? [[0, 0]] : (turns === 2 ? HALF_KICKS : piece.kind === 1 ? LONG_KICKS : KICKS)[`${piece.turn}${turned.turn}`];
    for (const [at, [dx, dy]] of kicks.entries()) {
      const moved = { ...turned, x: turned.x + dx, y: turned.y - dy };
      const lifted = moved.y < piece.y;
      // A block cannot climb for ever.
      if (lifted && state.turns >= MOST_TURNS) continue;
      if (fits(state, moved)) return { ...state, piece: moved, twist: at + 1, turns: state.turns + Number(lifted || isGrounded({ ...state, piece: moved })) };
    }
    return state;
  }
  const moved = { ...piece, x: piece.x + (action === "left" ? -1 : 1) };
  return fits(state, moved) ? { ...state, piece: moved, twist: 0 } : state;
}

/** Catch up even after the browser throttles background timers. */
export function advanceClock(state: BlockState, seconds: number): BlockState {
  if (state.over || seconds <= state.elapsed) return state;
  const { limit } = modes[state.mode];
  return limit && seconds >= limit ? { ...state, elapsed: limit, over: true } : { ...state, elapsed: seconds };
}

/** A race is better when it is shorter, every other game when it brings more points. */
export const isBetter = (mode: Mode, made: number, best?: number) => made > 0 && (best === undefined || (modes[mode].target ? made < best : made > best));
