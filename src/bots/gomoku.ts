import type { GomokuState } from '../games/gomoku/gomoku.types.js';
import { isGomokuDoubleThree } from './rules/gomoku-forbidden.js';
import { roughly, type Level } from './level.js';
import { hashNumbers } from './search.js';

/** What a stone makes in one direction. */
const NOTHING = 0, TWO = 1, OPEN_TWO = 2, THREE = 3, OPEN_THREE = 4, FOUR = 5, OPEN_FOUR = 6, FIVE = 7;
/** Four cells on either side of the stone, three values each: empty, own, blocked. */
const SHAPES = new Uint8Array(3 ** 8);
{
    const line = new Int8Array(9), memo = new Map<number, number>();
    const index = () => line.reduce((sum, value) => sum * 3 + value, 0);
    const five = () => {
        let run = 0;
        for (let i = 0; i < 9; i++) { run = line[i] === 1 ? run + 1 : 0; if (run >= 5) return true; }
        return false;
    };
    /** The best shape of the whole line, whoever's turn it is to add a stone. */
    const shape = (): number => {
        const key = index(), known = memo.get(key);
        if (known !== undefined) return known;
        let result = NOTHING;
        if (five()) result = FIVE;
        else {
            const after: number[] = [];
            for (let i = 0; i < 9; i++) if (!line[i]) { line[i] = 1; after.push(shape()); line[i] = 0; }
            const fives = after.filter(next => next === FIVE).length;
            if (fives >= 2) result = OPEN_FOUR;
            else if (fives) result = FOUR;
            else if (after.includes(OPEN_FOUR)) result = OPEN_THREE;
            else if (after.includes(FOUR)) result = THREE;
            else if (after.includes(OPEN_THREE)) result = OPEN_TWO;
            else if (after.includes(THREE)) result = TWO;
        }
        memo.set(key, result);
        return result;
    };
    for (let i = 0; i < SHAPES.length; i++) {
        let rest = i;
        for (let cell = 8; cell >= 0; cell--) if (cell !== 4) { line[cell] = rest % 3; rest = Math.floor(rest / 3); }
        // Stones that stand there already do not count for a new one that adds nothing to them.
        line[4] = 2;
        const without = shape();
        line[4] = 1;
        const made = shape();
        SHAPES[i] = made > without ? made : Math.min(made, TWO);
    }
}
const POWER = [3 ** 7, 3 ** 6, 3 ** 5, 3 ** 4, 27, 9, 3, 1];
const WORTH = [0, 2, 10, 14, 42, 60, 300, 2000];
export const WIN = 30000, WIDTH = 24, MAX_PLY = 60;
/** Kinds of a cell for one colour, strongest first. */
const MAKES_FIVE = 6, MAKES_OPEN_FOUR = 5, MAKES_FOUR_THREE = 4, MAKES_FOUR = 3, MAKES_THREE = 2, MAKES_LITTLE = 1;
const HASH_A = hashNumbers(1000, 7), HASH_B = hashNumbers(1000, 8);
class OutOfTime extends Error {}

/** A board that always knows what a stone of either colour would make on every empty cell. */
export class GomokuGame {
    /** With a border four cells wide: 0 empty, 1 black, 2 white, 3 outside. */
    private readonly cells: Uint8Array;
    private readonly wide: number;
    private readonly steps: number[];
    private readonly shapes: Uint8Array;
    private readonly kinds: Uint8Array;
    private readonly points: Int32Array;
    private readonly near: Int16Array;
    private readonly inner: number[] = [];
    private readonly sum = [0, 0, 0];
    private keyA = 0;
    private keyB = 0;
    private nodes = 0;
    private deadline = Infinity;
    private readonly table = new Map<number, { key: number; depth: number; score: number; kind: number; move: number }>();
    private readonly ranks: Int32Array;
    depth = 0;

    constructor(private readonly size: number, board: number[], private readonly forbid: boolean) {
        this.wide = size + 8;
        this.steps = [1, this.wide, this.wide + 1, this.wide - 1];
        const total = this.wide ** 2;
        this.cells = new Uint8Array(total).fill(3);
        this.shapes = new Uint8Array(total * 8);
        this.kinds = new Uint8Array(total * 2);
        this.points = new Int32Array(total * 2);
        this.near = new Int16Array(total);
        this.ranks = new Int32Array(total);
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { this.inner.push(this.at(x, y)); this.cells[this.at(x, y)] = 0; }
        for (const cell of this.inner) for (let d = 0; d < 4; d++) this.look(cell, d);
        board.forEach((stone, i) => { if (stone) this.place(this.at(i % size, Math.floor(i / size)), stone); });
    }
    at(x: number, y: number) { return (y + 4) * this.wide + x + 4; }
    x(cell: number) { return cell % this.wide - 4; }
    y(cell: number) { return Math.floor(cell / this.wide) - 4; }

    private look(cell: number, d: number) {
        const { cells } = this, step = this.steps[d];
        let black = 0, white = 0;
        for (let i = 0; i < 8; i++) {
            const stone = cells[cell + step * (i < 4 ? i - 4 : i - 3)];
            if (!stone) continue;
            black += POWER[i] * (stone === 1 ? 1 : 2);
            white += POWER[i] * (stone === 2 ? 1 : 2);
        }
        this.shapes[cell * 8 + d] = SHAPES[black];
        this.shapes[cell * 8 + 4 + d] = SHAPES[white];
        this.judge(cell, 0);
        this.judge(cell, 1);
    }
    private judge(cell: number, colour: number) {
        const { shapes } = this, base = cell * 8 + colour * 4, index = cell * 2 + colour;
        let fours = 0, threes = 0, most = 0, points = 0;
        for (let d = 0; d < 4; d++) {
            const shape = shapes[base + d];
            if (shape > most) most = shape;
            if (shape === FOUR) fours++;
            else if (shape === OPEN_THREE) threes++;
            points += WORTH[shape];
        }
        let kind: number;
        if (most === FIVE) kind = MAKES_FIVE;
        // Nobody may open two threes at once, not even together with a four.
        else if (this.forbid && threes >= 2) { kind = 0; points = 0; }
        else if (most === OPEN_FOUR || fours >= 2) { kind = MAKES_OPEN_FOUR; points += 150; }
        else if (fours && threes) { kind = MAKES_FOUR_THREE; points += 120; }
        else if (fours) kind = MAKES_FOUR;
        else if (threes) { kind = MAKES_THREE; if (threes >= 2) points += 90; }
        else kind = points ? MAKES_LITTLE : 0;
        if (!this.cells[cell]) this.sum[colour] += points - this.points[index];
        this.kinds[index] = kind;
        this.points[index] = points;
    }
    private place(cell: number, stone: number) {
        this.sum[0] -= this.points[cell * 2];
        this.sum[1] -= this.points[cell * 2 + 1];
        this.cells[cell] = stone;
        this.update(cell, stone, 1);
    }
    private remove(cell: number) {
        const stone = this.cells[cell];
        this.cells[cell] = 0;
        this.sum[0] += this.points[cell * 2];
        this.sum[1] += this.points[cell * 2 + 1];
        this.update(cell, stone, -1);
    }
    private update(cell: number, stone: number, sign: number) {
        this.keyA ^= HASH_A[cell + stone % 2 * 500] & 0x3fffffff;
        this.keyB ^= HASH_B[cell + stone % 2 * 500];
        const { cells } = this;
        for (let d = 0; d < 4; d++) {
            const step = this.steps[d];
            for (let i = -4; i <= 4; i++) {
                if (!i) continue;
                const other = cell + step * i;
                if (cells[other] !== 3) this.look(other, d);
            }
        }
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) this.near[cell + dy * this.wide + dx] += sign;
    }

    /** Whether the rules allow this stone; the shapes alone only come close. */
    allowed(cell: number, stone: 1 | 2) {
        return !this.forbid || !isGomokuDoubleThree(this.inner.map(i => this.cells[i]), this.size, this.x(cell), this.y(cell), stone);
    }

    /** Writes the moves worth a look, best first. Threats that have to be answered leave few of them. */
    private list(stone: number, most: number): number[] {
        const own = stone - 1, other = 1 - own, { cells, kinds, points, ranks } = this;
        let five = 0, block = 0, open = 0, answer = false;
        const found: number[] = [];
        for (const cell of this.inner) {
            if (cells[cell]) continue;
            const mine = kinds[cell * 2 + own], theirs = kinds[cell * 2 + other];
            if (mine === MAKES_FIVE) five = cell;
            if (theirs === MAKES_FIVE) { if (!block || mine > kinds[block * 2 + own]) block = cell; }
            if (mine === MAKES_OPEN_FOUR) open = cell;
            if (theirs === MAKES_OPEN_FOUR) answer = true;
            if (this.near[cell] && (mine || theirs || this.near[cell] > 1)) {
                ranks[cell] = points[cell * 2 + own] * 5 + points[cell * 2 + other] * 4;
                found.push(cell);
            }
        }
        if (five) return [five];
        if (block) return [block];
        if (open) return [open];
        // An open four is coming: only a four of one's own or a stone in its way helps.
        const useful = answer ? found.filter(cell => kinds[cell * 2 + own] >= MAKES_FOUR || this.guards(cell, other)) : found;
        const sorted = (useful.length ? useful : found).sort((a, b) => ranks[b] - ranks[a]);
        return sorted.length > most ? sorted.slice(0, most) : sorted;
    }
    private guards(cell: number, other: number) {
        if (this.kinds[cell * 2 + other] >= MAKES_FOUR) return true;
        for (let d = 0; d < 4; d++) if (this.shapes[cell * 8 + other * 4 + d] >= THREE) return true;
        return false;
    }

    /** Wins by one four after the other, which leave no choice. Returns the first move, or 0. */
    fours(stone: number, depth: number, budget: { left: number }): number {
        const own = stone - 1, other = 3 - stone, { kinds, cells } = this;
        const tries: number[] = [];
        let must = 0;
        for (const cell of this.inner) {
            if (cells[cell]) continue;
            const mine = kinds[cell * 2 + own];
            if (mine === MAKES_FIVE) return cell;
            if (kinds[cell * 2 + 1 - own] === MAKES_FIVE) must = cell;
            if (mine >= MAKES_FOUR) tries.push(cell);
        }
        if (must && kinds[must * 2 + own] < MAKES_FOUR) return 0;
        const open = tries.find(cell => kinds[cell * 2 + own] === MAKES_OPEN_FOUR);
        if (open && (!must || must === open)) return open;
        if (depth <= 0 || budget.left <= 0) return 0;
        tries.sort((a, b) => this.points[b * 2 + own] - this.points[a * 2 + own]);
        for (const cell of must ? [must] : tries) {
            budget.left--;
            this.place(cell, stone);
            let won = 0;
            const reply = this.inner.find(i => !cells[i] && kinds[i * 2 + own] === MAKES_FIVE);
            if (reply) {
                // The only answer completes a five of the other side or is forbidden: both decide at once.
                if (kinds[reply * 2 + other - 1] !== MAKES_FIVE) {
                    this.place(reply, other);
                    won = this.fours(stone, depth - 1, budget);
                    this.remove(reply);
                }
            }
            this.remove(cell);
            if (won) return cell;
        }
        return 0;
    }

    private judgeAll(stone: number) {
        return Math.max(-9000, Math.min(9000, Math.trunc(this.sum[stone - 1] * 1.25 - this.sum[2 - stone])));
    }

    private visit(stone: number, depth: number, alpha: number, beta: number, ply: number): number {
        if ((++this.nodes & 255) === 0 && Date.now() > this.deadline) throw new OutOfTime();
        const entry = this.table.get(this.keyA), key = this.keyB ^ stone;
        if (entry?.key === key && entry.depth >= depth) {
            if (entry.kind === 0 || (entry.kind === 1 && entry.score >= beta) || (entry.kind === -1 && entry.score <= alpha)) return entry.score;
        }
        if (depth <= 0) {
            if (this.fours(stone, 6, { left: 40 })) return WIN - ply - 6;
            return this.judgeAll(stone);
        }
        const moves = this.list(stone, depth >= 6 ? 14 : depth >= 3 ? 11 : 8);
        if (!moves.length) return 0;
        const own = stone - 1, kind = this.kinds[moves[0] * 2 + own];
        if (kind === MAKES_FIVE) return WIN - ply;
        if (kind === MAKES_OPEN_FOUR && !this.threatened(stone)) return WIN - ply - 2;
        if (entry?.key === key && moves.includes(entry.move)) moves.unshift(...moves.splice(moves.indexOf(entry.move), 1));
        let best = -WIN * 2, chosen = moves[0];
        const first = alpha;
        for (let i = 0; i < moves.length; i++) {
            const cell = moves[i], forced = moves.length === 1;
            this.place(cell, stone);
            let score: number;
            try {
                // Forced answers do not use up the depth.
                const next = forced && ply < MAX_PLY ? depth : depth - 1;
                score = i ? -this.visit(3 - stone, next, -alpha - 1, -alpha, ply + 1) : -this.visit(3 - stone, next, -beta, -alpha, ply + 1);
                if (i && score > alpha && score < beta) score = -this.visit(3 - stone, next, -beta, -alpha, ply + 1);
            } finally { this.remove(cell); }
            if (score > best) { best = score; chosen = cell; }
            if (score > alpha) alpha = score;
            if (alpha >= beta) break;
        }
        if (this.table.size > 400_000) this.table.clear();
        this.table.set(this.keyA, { key, depth, score: best, kind: best >= beta ? 1 : best > first ? 0 : -1, move: chosen });
        return best;
    }
    private threatened(stone: number) {
        return this.inner.some(cell => !this.cells[cell] && this.kinds[cell * 2 + 2 - stone] === MAKES_FIVE);
    }

    moves(stone: 1 | 2, most = WIDTH) { return this.list(stone, most).filter(cell => this.allowed(cell, stone)); }

    best(stone: 1 | 2, ms: number, maxDepth = 24) {
        const moves = this.moves(stone), began = Date.now();
        let best = moves[0] ?? 0, score = 0;
        this.deadline = began + ms;
        if (moves.length <= 1) return { move: best, score };
        const win = this.fours(stone, 16, { left: 4000 });
        if (win && this.allowed(win, stone)) return { move: win, score: WIN };
        try {
            for (this.depth = 2; this.depth <= maxDepth; this.depth++) {
                let alpha = -WIN * 2, found = moves[0];
                for (let i = 0; i < moves.length; i++) {
                    this.place(moves[i], stone);
                    let value: number;
                    try {
                        value = i ? -this.visit(3 - stone, this.depth - 1, -alpha - 1, -alpha, 1) : alpha;
                        if (!i || value > alpha) value = -this.visit(3 - stone, this.depth - 1, -WIN * 2, -alpha, 1);
                    } finally { this.remove(moves[i]); }
                    if (value > alpha) { alpha = value; found = best = moves[i]; score = value; }
                }
                moves.unshift(...moves.splice(moves.indexOf(found), 1));
                if (Math.abs(alpha) > WIN - 200 || Date.now() - began > ms * 0.5) break;
            }
        } catch (error) {
            if (!(error instanceof OutOfTime)) throw error;
        }
        return { move: best, score };
    }
    all(stone: 1 | 2, depth: number, ms: number) {
        this.deadline = Date.now() + ms;
        let result = this.moves(stone).map(move => ({ move, score: 0 }));
        try {
            for (let d = 1; d <= depth; d++) result = result.map(({ move }) => {
                this.place(move, stone);
                try { return { move, score: -this.visit(3 - stone, d - 1, -WIN * 2, WIN * 2, 1) }; } finally { this.remove(move); }
            });
        } catch (error) {
            if (!(error instanceof OutOfTime)) throw error;
        }
        return result;
    }
}

export function playGomoku(g: GomokuState, id: string, level: Level, ms: number): { move: { x: number; y: number }; score: number } {
    const size = g.size ?? 15, stone = g.players.indexOf(id) + 1 as 1 | 2, middle = (size - 1) / 2;
    const stones = g.board.filter(Boolean).length;
    if (!stones) return { move: { x: middle, y: middle }, score: 0 };
    if (stones === 1 && stone === 2) {
        // Next to the first stone, on the side where there is more room.
        const at = g.board.findIndex(Boolean), x = at % size, y = Math.floor(at / size);
        return { move: { x: x + (x < middle || (x === middle && Math.random() < 0.5) ? 1 : -1), y: y + (Math.random() < 0.5 ? 0 : y <= middle ? 1 : -1) }, score: 0 };
    }
    const game = new GomokuGame(size, g.board, g.forbidDoubleThree ?? true);
    const chosen = level === 'hard' ? game.best(stone, ms) : (() => {
        const options = game.all(stone, level === 'easy' ? 2 : 4, ms);
        return options.length ? roughly(options, ({ score }) => score, level === 'easy' ? 45 : 14) : { move: 0, score: 0 };
    })();
    // Every interesting cell may be forbidden: any other will do.
    const cell = chosen.move || g.board.flatMap((value, i) => value ? [] : [game.at(i % size, Math.floor(i / size))]).find(i => game.allowed(i, stone))!;
    return { move: { x: game.x(cell), y: game.y(cell) }, score: chosen.score };
}
