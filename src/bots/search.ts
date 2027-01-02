/** What a two-player game without hidden information tells the search. A move is a number of at most 31 bits and never 0. */
export interface SearchGame {
    /** Writes the moves from `start` on and returns the end, or -1 when the enemy king can be taken. */
    generate(out: Int32Array, start: number, noisy: boolean): number;
    make(move: number): void;
    unmake(move: number): void;
    /** Gives the turn away to see whether the position is good enough even so. */
    makeNull(): void;
    unmakeNull(): void;
    nullAllowed(): boolean;
    /** For the side to move. */
    evaluate(): number;
    inCheck(): boolean;
    /** The position has been on the board before, or the rules end the game without a winner. */
    drawn(): boolean;
    /** The result when nothing can be moved. */
    stuck(): number;
    /** Positive for a capture or a promotion, the best ones first. */
    gain(move: number): number;
    keyA: number;
    keyB: number;
}

export const MATE = 30000;
const INFINITE = 32000, MAX_PLY = 64, WIDTH = 256, BITS = 18, SIZE = 1 << BITS, MASK = SIZE - 1;
const EXACT = 1, LOWER = 2, UPPER = 3;
class OutOfTime extends Error {}

/** Iterative deepening with a transposition table, null moves, late move reductions and a quiet search. */
export class Search {
    private readonly moves = new Int32Array((MAX_PLY + 2) * WIDTH);
    private readonly order = new Int32Array((MAX_PLY + 2) * WIDTH);
    private readonly tableKey = new Int32Array(SIZE);
    private readonly tableMove = new Int32Array(SIZE);
    private readonly tableScore = new Int16Array(SIZE);
    private readonly tableInfo = new Int16Array(SIZE);
    private readonly killers = new Int32Array((MAX_PLY + 2) * 2);
    private readonly history = new Int32Array(1 << 14);
    private nodes = 0;
    private deadline = Infinity;
    depth = 0;

    /** `contempt` is what the one who thinks would give up to play on instead of a draw. */
    constructor(private readonly game: SearchGame, private readonly quiet = true, private readonly contempt = 0) {}

    /** The best move within the time. `candidates` are in the order in which they are worth trying. */
    best(candidates: number[], ms: number, maxDepth = MAX_PLY - 20): { move: number; score: number } {
        const moves = [...candidates].sort((a, b) => this.game.gain(b) - this.game.gain(a));
        let best = moves[0], score = 0;
        const began = Date.now();
        this.deadline = began + ms;
        try {
            for (this.depth = 1; this.depth <= maxDepth; this.depth++) {
                let alpha = -INFINITE, found = moves[0];
                for (let i = 0; i < moves.length; i++) {
                    this.game.make(moves[i]);
                    let value: number;
                    try {
                        value = i && -this.visit(this.depth - 1, -alpha - 1, -alpha, 1, true);
                        if (!i || value > alpha) value = -this.visit(this.depth - 1, -INFINITE, -alpha, 1, true);
                    } finally { this.game.unmake(moves[i]); }
                    if (value > alpha) {
                        alpha = value;
                        found = moves[i];
                        // A better move counts even if the time runs out before this depth is complete.
                        best = found;
                        score = value;
                    }
                }
                moves.splice(moves.indexOf(found), 1);
                moves.unshift(found);
                if (Math.abs(alpha) > MATE - 200 || moves.length === 1 || Date.now() - began > ms * 0.55) break;
            }
        } catch (error) {
            if (!(error instanceof OutOfTime)) throw error;
        }
        return { move: best, score };
    }

    /** Every candidate with its own value, for players who do not always find the best one. */
    all(candidates: number[], depth: number, ms: number): { move: number; score: number }[] {
        this.deadline = Date.now() + ms;
        let result = candidates.map(move => ({ move, score: 0 }));
        try {
            for (let d = 1; d <= depth; d++) result = candidates.map(move => {
                this.game.make(move);
                try { return { move, score: -this.visit(d - 1, -INFINITE, INFINITE, 1, true) }; }
                finally { this.game.unmake(move); }
            });
        } catch (error) {
            if (!(error instanceof OutOfTime)) throw error;
        }
        return result.sort((a, b) => b.score - a.score);
    }

    private tick() {
        if ((++this.nodes & 1023) === 0 && Date.now() > this.deadline) throw new OutOfTime();
    }

    private visit(depth: number, alpha: number, beta: number, ply: number, mayPass: boolean): number {
        this.tick();
        const { game } = this;
        if (game.drawn()) return ply & 1 ? this.contempt : -this.contempt;
        const check = game.inCheck();
        if (check) depth++;
        if (ply >= MAX_PLY) return game.evaluate();
        if (depth <= 0) return this.quiet ? this.settle(alpha, beta, ply) : game.evaluate();
        const slot = game.keyA & MASK, key = game.keyB;
        let hinted = 0;
        if (this.tableKey[slot] === key) {
            hinted = this.tableMove[slot];
            const info = this.tableInfo[slot];
            if (info >> 2 >= depth) {
                let score = this.tableScore[slot];
                if (score > MATE - 200) score -= ply; else if (score < 200 - MATE) score += ply;
                const kind = info & 3;
                if (kind === EXACT || (kind === LOWER && score >= beta) || (kind === UPPER && score <= alpha)) return score;
            }
        }
        const narrow = beta - alpha === 1;
        if (mayPass && narrow && !check && depth >= 3 && beta < MATE - 200 && game.nullAllowed() && game.evaluate() >= beta) {
            game.makeNull();
            let score: number;
            try { score = -this.visit(depth - 3 - (depth >> 2), -beta, 1 - beta, ply + 1, false); }
            finally { game.unmakeNull(); }
            if (score >= beta) return score > MATE - 200 ? beta : score;
        }
        const start = ply * WIDTH, end = game.generate(this.moves, start, false);
        if (end < 0) return MATE - ply;
        if (end === start) return game.stuck();
        for (let i = start; i < end; i++) {
            const move = this.moves[i], gain = game.gain(move);
            this.order[i] = move === hinted ? 1 << 30 : gain > 0 ? (1 << 28) + gain
                : move === this.killers[ply * 2] ? (1 << 27) + 1 : move === this.killers[ply * 2 + 1] ? 1 << 27 : this.history[move & 16383];
        }
        let best = -INFINITE, chosen = 0;
        const first = alpha;
        for (let i = start; i < end; i++) {
            this.lift(i, end);
            const move = this.moves[i], calm = this.order[i] < 1 << 27, tried = i - start;
            game.make(move);
            let score: number;
            try {
                if (!tried) score = -this.visit(depth - 1, -beta, -alpha, ply + 1, true);
                else {
                    const less = calm && depth >= 3 && tried >= 4 && !check ? 1 + Number(tried >= 12) + Number(depth >= 7) : 0;
                    score = -this.visit(depth - 1 - less, -alpha - 1, -alpha, ply + 1, true);
                    if (less && score > alpha) score = -this.visit(depth - 1, -alpha - 1, -alpha, ply + 1, true);
                    if (score > alpha && score < beta) score = -this.visit(depth - 1, -beta, -alpha, ply + 1, true);
                }
            } finally { game.unmake(move); }
            if (score > best) { best = score; chosen = move; }
            if (score > alpha) alpha = score;
            if (alpha >= beta) {
                if (game.gain(move) <= 0) {
                    if (this.killers[ply * 2] !== move) {
                        this.killers[ply * 2 + 1] = this.killers[ply * 2];
                        this.killers[ply * 2] = move;
                    }
                    const index = move & 16383;
                    this.history[index] = Math.min(1 << 26, this.history[index] + depth * depth);
                }
                break;
            }
        }
        this.tableKey[slot] = key;
        this.tableMove[slot] = chosen;
        this.tableScore[slot] = best > MATE - 200 ? best + ply : best < 200 - MATE ? best - ply : best;
        this.tableInfo[slot] = depth << 2 | (best >= beta ? LOWER : best > first ? EXACT : UPPER);
        return best;
    }

    /** Captures only, until the position is calm enough to judge. */
    private settle(alpha: number, beta: number, ply: number): number {
        this.tick();
        const { game } = this, start = ply * WIDTH;
        const end = game.generate(this.moves, start, true);
        if (end < 0) return MATE - ply;
        let best = game.evaluate();
        if (best >= beta || ply >= MAX_PLY) return best;
        if (best > alpha) alpha = best;
        for (let i = start; i < end; i++) this.order[i] = game.gain(this.moves[i]);
        for (let i = start; i < end; i++) {
            this.lift(i, end);
            const move = this.moves[i];
            game.make(move);
            let score: number;
            try { score = -this.settle(-beta, -alpha, ply + 1); } finally { game.unmake(move); }
            if (score > best) best = score;
            if (score > alpha) alpha = score;
            if (alpha >= beta) break;
        }
        return best;
    }

    private lift(i: number, end: number) {
        let top = i;
        for (let j = i + 1; j < end; j++) if (this.order[j] > this.order[top]) top = j;
        if (top === i) return;
        const move = this.moves[i], order = this.order[i];
        this.moves[i] = this.moves[top];
        this.order[i] = this.order[top];
        this.moves[top] = move;
        this.order[top] = order;
    }
}

/** Numbers for hashing positions. The same seed gives the same numbers, which keeps the bots testable. */
export function hashNumbers(count: number, seed: number) {
    const out = new Int32Array(count);
    for (let i = 0; i < count; i++) {
        seed = seed + 0x6D2B79F5 | 0;
        let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        out[i] = t ^ t >>> 14;
    }
    return out;
}
