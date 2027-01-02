import { roughly, type Level } from './level.js';
import { hashNumbers } from './search.js';

/** What everybody sees of the match. The rules belong to the perabel-quoridor worker. */
export interface QuoridorView {
    size: number;
    pawns: { cell: number; goal: 'top' | 'bottom' | 'left' | 'right' }[];
    walls: { x: number; y: number; dir: 'h' | 'v' }[];
    left: number[];
    moves: number[];
    spots: string[];
}
const WIN = 20000, FAR = 99;
const HASH_A = hashNumbers(1400, 9), HASH_B = hashNumbers(1400, 10);
class OutOfTime extends Error {}

/** Moves: a cell for the pawn, or WALL + crossing * 2 + 1 for a standing wall. */
const WALL = 1000;

export class QuoridorGame {
    private readonly size: number;
    private readonly cells: number;
    /** For each cell one bit per direction that is closed: up, right, down, left. */
    private readonly closed: Uint8Array;
    private readonly crossings: Uint8Array;
    readonly pawns: number[];
    private readonly goals: Uint8Array[];
    readonly left: number[];
    private readonly count: number;
    private keyA = 0;
    private keyB = 0;
    private nodes = 0;
    private deadline = Infinity;
    private readonly table = new Map<number, { key: number; depth: number; score: number; kind: number; move: number }>();
    private readonly steps: number[];
    private readonly fields: Uint8Array[];
    private readonly queue: Uint8Array;
    depth = 0;

    constructor(view: QuoridorView, private readonly me: number) {
        const { size } = view;
        this.size = size;
        this.cells = size * size;
        this.steps = [-size, 1, size, -1];
        this.closed = new Uint8Array(this.cells);
        this.crossings = new Uint8Array(this.cells);
        this.queue = new Uint8Array(this.cells);
        this.count = view.pawns.length;
        this.fields = view.pawns.map(() => new Uint8Array(this.cells));
        for (let i = 0; i < size; i++) { this.closed[i] |= 1; this.closed[(size - 1) * size + i] |= 4; this.closed[i * size] |= 8; this.closed[i * size + size - 1] |= 2; }
        this.pawns = view.pawns.map(pawn => pawn.cell);
        this.left = [...view.left];
        this.goals = view.pawns.map(({ goal }) => Uint8Array.from({ length: this.cells }, (_, cell) => {
            const x = cell % size, y = Math.floor(cell / size);
            return Number(goal === 'top' ? y === 0 : goal === 'bottom' ? y === size - 1 : goal === 'left' ? x === 0 : x === size - 1);
        }));
        for (const { x, y, dir } of view.walls) this.build(y * size + x, dir === 'v' ? 1 : 0, true);
        this.pawns.forEach((cell, i) => this.mix(cell * 4 + i));
    }
    private mix(index: number) { this.keyA ^= HASH_A[index] & 0x3fffffff; this.keyB ^= HASH_B[index]; }

    private build(at: number, standing: number, up: boolean) {
        const { closed, size } = this;
        const set = (cell: number, bit: number) => { if (up) closed[cell] |= bit; else closed[cell] &= ~bit; };
        if (standing) { set(at, 2); set(at + size, 2); set(at + 1, 8); set(at + size + 1, 8); }
        else { set(at, 4); set(at + 1, 4); set(at + size, 1); set(at + size + 1, 1); }
        this.crossings[at] = up ? 1 : 0;
        this.mix(500 + at * 2 + standing);
    }
    private fits(at: number, standing: number) {
        const { closed, size } = this;
        if (this.crossings[at]) return false;
        return standing ? !(closed[at] & 2 || closed[at + size] & 2) : !(closed[at] & 4 || closed[at + 1] & 4);
    }

    /** Steps from every cell to the goal of this player. */
    private field(seat: number) {
        const { closed, queue, steps, cells } = this, goal = this.goals[seat], out = this.fields[seat];
        let end = 0;
        for (let cell = 0; cell < cells; cell++) if (goal[cell]) { out[cell] = 0; queue[end++] = cell; } else out[cell] = FAR;
        for (let i = 0; i < end; i++) {
            const cell = queue[i], next = out[cell] + 1, shut = closed[cell];
            for (let d = 0; d < 4; d++) {
                if (shut & 1 << d) continue;
                const to = cell + steps[d];
                if (out[to] > next) { out[to] = next; queue[end++] = to; }
            }
        }
        return out;
    }
    private distance(seat: number) { return this.field(seat)[this.pawns[seat]]; }

    pawnMoves(seat: number) {
        const { closed, steps, pawns } = this, from = pawns[seat], out: number[] = [];
        for (let d = 0; d < 4; d++) {
            if (closed[from] & 1 << d) continue;
            const near = from + steps[d];
            if (!pawns.includes(near)) { out.push(near); continue; }
            const far = near + steps[d];
            if (!(closed[near] & 1 << d) && !pawns.includes(far)) { out.push(far); continue; }
            for (const side of [(d + 1) % 4, (d + 3) % 4]) if (!(closed[near] & 1 << side)) { const to = near + steps[side]; if (!pawns.includes(to)) out.push(to); }
        }
        return out;
    }

    /** Walls that stand in the way of an opponent, or that lean on a wall or a pawn nearby. */
    private walls(seat: number, wide: boolean) {
        if (!this.left[seat]) return [];
        const { size, closed, steps, pawns } = this, out: number[] = [], seen = new Set<number>();
        const add = (x: number, y: number, standing: number) => {
            if (x < 0 || y < 0 || x >= size - 1 || y >= size - 1) return;
            const at = y * size + x, move = WALL + at * 2 + standing;
            if (seen.has(move) || !this.fits(at, standing)) return;
            seen.add(move);
            out.push(move);
        };
        for (let other = 0; other < this.count; other++) {
            if (other === seat || (this.count > 2 && other !== this.ahead(seat))) continue;
            const field = this.field(other);
            let edge = [pawns[other]];
            for (let n = 0; n < (wide ? 12 : 5) && edge.length; n++) {
                const next: number[] = [];
                for (const cell of edge) for (let d = 0; d < 4; d++) {
                    if (closed[cell] & 1 << d) continue;
                    const to = cell + steps[d];
                    if (field[to] !== field[cell] - 1) continue;
                    const x = Math.min(cell % size, to % size), y = Math.min(Math.floor(cell / size), Math.floor(to / size));
                    if (d % 2) { add(x, y, 1); add(x, y - 1, 1); } else { add(x, y, 0); add(x - 1, y, 0); }
                    if (!next.includes(to)) next.push(to);
                }
                edge = next;
            }
        }
        if (wide) for (const cell of pawns) {
            const px = cell % size, py = Math.floor(cell / size);
            for (let y = py - 2; y <= py + 1; y++) for (let x = px - 2; x <= px + 1; x++) { add(x, y, 0); add(x, y, 1); }
        }
        return out;
    }
    /** The opponent closest to winning. */
    private ahead(seat: number) {
        let best = -1, least = FAR * 2;
        for (let i = 0; i < this.count; i++) if (i !== seat) {
            const turns = this.distance(i) * 4 + (i - seat + this.count) % this.count;
            if (turns < least) { least = turns; best = i; }
        }
        return best;
    }
    private open() { for (let i = 0; i < this.count; i++) if (this.distance(i) >= FAR) return false; return true; }

    /** Returns whether the move is allowed; one that is not leaves everything as it was. */
    private make(seat: number, move: number) {
        if (move >= WALL) {
            const at = move - WALL >> 1, standing = move & 1;
            this.build(at, standing, true);
            if (!this.open()) { this.build(at, standing, false); return false; }
            this.left[seat]--;
        } else {
            this.mix(this.pawns[seat] * 4 + seat);
            this.pawns[seat] = move;
            this.mix(move * 4 + seat);
        }
        return true;
    }
    private unmake(seat: number, move: number, from: number) {
        if (move >= WALL) { this.build(move - WALL >> 1, move & 1, false); this.left[seat]++; }
        else { this.mix(move * 4 + seat); this.pawns[seat] = from; this.mix(from * 4 + seat); }
    }

    /** For the bot: how many steps it is ahead of the closest opponent, and what its walls are worth. */
    private judge(turn: number) {
        const { me, count } = this, own = this.distance(me), walls = this.left;
        let worst = Infinity;
        for (let i = 0; i < count; i++) {
            if (i === me) continue;
            const other = this.distance(i), first = (me - turn + count) % count < (i - turn + count) % count;
            let score = (other - own) * 100 + (walls[me] - walls[i]) * 55 + (first ? 50 : -50);
            // Without walls left nobody can stop the pawn that arrives first.
            if (!walls[i] && (first ? own <= other : own < other)) score += 2500 - own * 20;
            if (!walls[me] && count === 2 && (first ? other < own : other <= own)) score -= 2500 - other * 20;
            if (score < worst) worst = score;
        }
        return worst;
    }

    /** The bot wants the most, everybody else the least for it. */
    private visit(turn: number, depth: number, alpha: number, beta: number, ply: number): number {
        if ((++this.nodes & 127) === 0 && Date.now() > this.deadline) throw new OutOfTime();
        const before = (turn + this.count - 1) % this.count;
        if (this.goals[before][this.pawns[before]]) return before === this.me ? WIN - ply : ply - WIN;
        if (depth <= 0) return this.judge(turn);
        const key = this.keyB ^ (turn + this.left.reduce((sum, n) => sum * 25 + n, 0) * 4), entry = this.table.get(this.keyA);
        if (entry?.key === key && entry.depth >= depth &&
            (entry.kind === 0 || (entry.kind === 1 && entry.score >= beta) || (entry.kind === -1 && entry.score <= alpha))) return entry.score;
        const own = turn === this.me, moves = this.moves(turn, false);
        if (entry?.key === key && moves.includes(entry.move)) moves.unshift(...moves.splice(moves.indexOf(entry.move), 1));
        const from = this.pawns[turn], next = (turn + 1) % this.count, low = alpha, high = beta;
        let best = own ? -WIN * 2 : WIN * 2, chosen = 0, tried = 0;
        for (const move of moves) {
            if (!this.make(turn, move)) continue;
            tried++;
            let score: number;
            try { score = this.visit(next, depth - 1, alpha, beta, ply + 1); } finally { this.unmake(turn, move, from); }
            if (own ? score > best : score < best) { best = score; chosen = move; }
            if (own) alpha = Math.max(alpha, score); else beta = Math.min(beta, score);
            if (alpha >= beta) break;
        }
        if (!tried) return this.visit(next, depth - 1, alpha, beta, ply + 1);
        if (this.table.size > 300_000) this.table.clear();
        this.table.set(this.keyA, { key, depth, score: best, kind: best >= high ? 1 : best <= low ? -1 : 0, move: chosen });
        return best;
    }
    private moves(seat: number, wide: boolean) {
        const field = Uint8Array.from(this.field(seat));
        return [...this.pawnMoves(seat).sort((a, b) => field[a] - field[b]), ...this.walls(seat, wide)];
    }

    /** Every move with its value for the bot, as deep as the time allows. */
    all(depth: number, ms: number, close = 160) {
        const from = this.pawns[this.me], next = (this.me + 1) % this.count;
        this.deadline = Date.now() + ms;
        let result = this.moves(this.me, true).filter(move => {
            if (!this.make(this.me, move)) return false;
            this.unmake(this.me, move, from);
            return true;
        }).map(move => ({ move, score: -WIN * 2 }));
        let found: typeof result = [];
        try {
            for (this.depth = 1; this.depth <= depth; this.depth++) {
                found = [];
                let top = -WIN * 2;
                for (const { move } of result) {
                    this.make(this.me, move);
                    // Only what comes close to the best move needs an exact value.
                    try { found.push({ move, score: this.visit(next, this.depth - 1, top - close, WIN * 2, 1) }); } finally { this.unmake(this.me, move, from); }
                    top = Math.max(top, found.at(-1)!.score);
                }
                result = found.sort((a, b) => b.score - a.score);
                if (top > WIN - 100 || result.length < 2) break;
            }
        } catch (error) {
            if (!(error instanceof OutOfTime)) throw error;
            // The best moves come first, so the part that is complete already knows more.
            if (found.length) result = found.sort((a, b) => b.score - a.score);
        }
        return result;
    }
}

export function playQuoridor(view: QuoridorView, seat: number, level: Level, ms: number) {
    const game = new QuoridorGame(view, seat), two = view.pawns.length === 2;
    const depth = level === 'easy' ? 1 : level === 'medium' ? 2 : 20;
    const options = game.all(depth, ms, level === 'hard' ? 4 : 160).filter(({ move }) => {
        if (move < WALL) return view.moves.includes(move);
        const at = move - WALL >> 1;
        return view.spots.includes(`${move & 1 ? 'v' : 'h'}${at % view.size}-${Math.floor(at / view.size)}`);
    });
    if (!options.length) return null;
    // Equal moves are chosen by chance even at the top, so that no two matches are alike.
    const { move } = roughly(options, ({ score }) => score, level === 'easy' ? 85 : level === 'medium' ? 40 : two ? 2 : 4);
    const at = move - WALL >> 1;
    return move < WALL ? { type: 'move', to: move }
        : { type: 'wall', dir: move & 1 ? 'v' : 'h', x: at % view.size, y: Math.floor(at / view.size) };
}
