import type { BoardMove, BoardState } from '../games/board/board.types.js';
import { roughly, type Level } from './level.js';
import { hashNumbers, Search, type SearchGame } from './search.js';

const HASH_A = hashNumbers(64 * 3 + 1, 5), HASH_B = hashNumbers(64 * 3 + 1, 6), TURN = 192, PASS = 1 << 20;
const STEPS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const CELLS = Array.from({ length: 64 }, (_, i) => i);
/** Rays with at least one cell between the start and the end, because nothing shorter turns a disc. */
const RAYS = CELLS.map(from => STEPS.map(([dx, dy]) => {
    const cells: number[] = [];
    for (let x = from % 8 + dx, y = (from >> 3) + dy; x >= 0 && x < 8 && y >= 0 && y < 8; x += dx, y += dy) cells.push(y * 8 + x);
    return Int8Array.from(cells);
}).filter(ray => ray.length > 1));
const NEAR = CELLS.map(from => STEPS.map(([dx, dy]) => [from % 8 + dx, (from >> 3) + dy]).filter(([x, y]) => x >= 0 && x < 8 && y >= 0 && y < 8).map(([x, y]) => y * 8 + x));
const QUARTER = [[500, -140, 30, 10], [-140, -240, -10, -5], [30, -10, 6, 2], [10, -5, 2, 1]];
const PLACE = CELLS.map(i => QUARTER[Math.min(i >> 3, 7 - (i >> 3))][Math.min(i & 7, 7 - (i & 7))]);
/** Each corner with its neighbours, which stop being dangerous once it is taken. */
const CORNERS = [[0, 1, 8, 9], [7, 6, 15, 14], [56, 57, 48, 49], [63, 62, 55, 54]];
const EDGES = [[0, 1], [0, 8], [7, 8], [56, 1]];

export class OthelloGame implements SearchGame {
    /** 1 for Black, 2 for White. */
    readonly board = new Int8Array(64);
    readonly count = [0, 0, 0];
    keyA = 0;
    keyB = 0;
    /** Plays for the most discs instead of a good position. */
    exact = false;
    private readonly turned: number[][] = [];

    constructor(letters: string[], public side: number) {
        letters.forEach((letter, i) => { if (letter) this.set(i, letter === 'b' ? 1 : 2); });
        if (side === 2) this.turn();
    }
    private turn() {
        this.keyA ^= HASH_A[TURN];
        this.keyB ^= HASH_B[TURN];
    }
    private set(at: number, disc: number) {
        const old = this.board[at];
        if (old) { this.count[old]--; this.mix(at * 3 + old); }
        this.board[at] = disc;
        if (disc) { this.count[disc]++; this.mix(at * 3 + disc); }
    }
    private mix(index: number) {
        this.keyA ^= HASH_A[index];
        this.keyB ^= HASH_B[index];
    }
    get empty() { return 64 - this.count[1] - this.count[2]; }

    private legal(at: number, side: number) {
        const { board } = this, other = 3 - side;
        if (board[at]) return false;
        for (const ray of RAYS[at]) {
            if (board[ray[0]] !== other) continue;
            for (let i = 1; i < ray.length; i++) {
                const disc = board[ray[i]];
                if (disc === other) continue;
                if (disc === side) return true;
                break;
            }
        }
        return false;
    }
    generate(out: Int32Array, n: number) {
        const start = n;
        // Moves begin at 1, because 0 is no move.
        for (let at = 0; at < 64; at++) if (!this.board[at] && this.legal(at, this.side)) out[n++] = at + 1;
        if (n === start && CELLS.some(at => this.legal(at, 3 - this.side))) out[n++] = PASS;
        return n;
    }
    make(move: number) {
        const turned: number[] = [], { board, side } = this, other = 3 - side;
        if (move !== PASS) {
            const at = move - 1;
            for (const ray of RAYS[at]) {
                if (board[ray[0]] !== other) continue;
                let end = 1;
                while (end < ray.length && board[ray[end]] === other) end++;
                if (end < ray.length && board[ray[end]] === side) for (let i = 0; i < end; i++) turned.push(ray[i]);
            }
            this.set(at, side);
            for (const cell of turned) this.set(cell, side);
        }
        this.turned.push(turned);
        this.side = other;
        this.turn();
    }
    unmake(move: number) {
        const side = 3 - this.side;
        for (const cell of this.turned.pop()!) this.set(cell, this.side);
        if (move !== PASS) this.set(move - 1, 0);
        this.side = side;
        this.turn();
    }
    makeNull() {}
    unmakeNull() {}
    nullAllowed() { return false; }
    inCheck() { return false; }
    drawn() { return false; }
    stuck() {
        const ahead = this.count[this.side] - this.count[3 - this.side];
        return this.exact ? ahead * 100 : Math.sign(ahead) * 15000 + ahead * 100;
    }
    gain(move: number) {
        if (move === PASS) return 0;
        const at = move - 1, place = PLACE[at];
        // In the last moves the side with fewer answers loses, so those positions are looked at first.
        if (this.exact && this.empty > 6) {
            this.make(move);
            let answers = 0;
            for (let i = 0; i < 64; i++) if (!this.board[i] && this.legal(i, this.side)) answers++;
            this.unmake(move);
            return 2000 - answers * 60 + place;
        }
        return place === 500 ? 1000 : place > 5 ? place : 0;
    }

    evaluate() {
        const { board, side, count, empty } = this, other = 3 - side;
        if (this.exact || !empty) return (count[side] - count[other]) * 100;
        if (!count[other]) return 20000;
        let score = 0, moves = 0, answers = 0, open = 0;
        for (let i = 0; i < 64; i++) {
            const disc = board[i];
            if (disc) { if (!this.taken(i)) score += disc === side ? PLACE[i] : -PLACE[i]; continue; }
            if (this.legal(i, side)) moves++;
            if (this.legal(i, other)) answers++;
            for (const near of NEAR[i]) if (board[near]) open += board[near] === side ? -1 : 1;
        }
        // Discs that reach from a taken corner along the edge can never be turned again.
        for (const [corner, step] of EDGES) for (const [from, way] of [[corner, step], [corner + step * 7, -step]]) {
            const disc = board[from];
            if (!disc) continue;
            for (let i = 0; i < 8 && board[from + way * i] === disc; i++) score += disc === side ? 55 : -55;
        }
        for (const [corner] of CORNERS) if (board[corner]) score += board[corner] === side ? 260 : -260;
        score += 900 * (moves - answers) / (moves + answers + 2) + 9 * open;
        if (!moves && answers) score -= 250;
        return Math.trunc(score + (empty < 16 ? (count[side] - count[other]) * 6 : 0));
    }
    /** Whether the corner next to this cell is taken, so that standing beside it is no longer a mistake. */
    private taken(at: number) {
        for (const [corner, a, b, c] of CORNERS) if (at === corner) return true; else if (at === a || at === b || at === c) return !!this.board[corner];
        return false;
    }
}

export function playOthello(g: BoardState, id: string, level: Level, ms: number): BoardMove {
    const game = new OthelloGame(g.board, g.players.indexOf(id) + 1), moves = g.legalMoves.map(({ to }) => to! + 1);
    const pass = (move: number) => ({ to: move - 1 });
    const search = new Search(game, false);
    if (level !== 'hard') {
        game.exact = game.empty <= (level === 'easy' ? 4 : 8);
        return pass(roughly(search.all(moves, game.exact ? 10 : level === 'easy' ? 2 : 4, ms), ({ score }) => score, level === 'easy' ? 110 : 45).move);
    }
    // Every symmetric first move is equally good.
    if (game.empty === 60) return pass(moves[Math.floor(Math.random() * moves.length)]);
    if (game.empty <= 14) {
        game.exact = true;
        const solved = search.best(moves, ms * 1.4, game.empty + 2);
        if (search.depth >= game.empty) return pass(solved.move);
        game.exact = false;
        return pass(new Search(game, false).best(moves, ms * 0.6).move);
    }
    return pass(search.best(moves, ms).move);
}
