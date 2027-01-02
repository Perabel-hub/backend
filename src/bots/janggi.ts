import type { BoardMove, BoardState } from '../games/board/board.types.js';
import { roughly, type Level } from './level.js';
import { hashNumbers, Search, type SearchGame } from './search.js';

/** Pieces are 1-7 for Cho, who starts below, and 9-15 for Han. */
const KING = 1, GUARD = 2, PAWN = 3, HORSE = 4, ELEPHANT = 5, CHARIOT = 6, CANNON = 7;
const code = (letter: string) => letter ? '.kapnerc'.indexOf(letter.toLowerCase()) + (letter === letter.toLowerCase() ? 8 : 0) : 0;
const WORTH = [0, 20000, 300, 200, 500, 300, 1300, 700];
const inside = (x: number, y: number) => x >= 0 && x < 9 && y >= 0 && y < 10;
const CELLS = Array.from({ length: 90 }, (_, i) => i);
const LINES = [[3, 13, 23], [5, 13, 21], [66, 76, 86], [68, 76, 84]];
const palace = (i: number) => i % 9 >= 3 && i % 9 <= 5 && (i < 27 || i >= 63);
const diagonals = (from: number) => LINES.flatMap(line => {
    const i = line.indexOf(from);
    return i < 0 ? [] : [line.slice(i + 1), line.slice(0, i).reverse()].filter(ray => ray.length);
});
const STRAIGHT = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const RAYS = CELLS.map(from => [...STRAIGHT.map(([dx, dy]) => {
    const cells: number[] = [];
    for (let x = from % 9 + dx, y = Math.floor(from / 9) + dy; inside(x, y); x += dx, y += dy) cells.push(y * 9 + x);
    return cells;
}), ...diagonals(from)]);
/** Kings and guards stay in their palace. */
const COURT = CELLS.map(from => palace(from) ? RAYS[from].filter(ray => ray.length).map(ray => ray[0]).filter(to => palace(to) && Math.abs(Math.floor(to / 9) - Math.floor(from / 9)) <= 1) : []);
const PAWNS = [-1, 1].map(dy => CELLS.map(from => {
    const x = from % 9, y = Math.floor(from / 9);
    const plain = [[x - 1, y], [x + 1, y], [x, y + dy]].filter(([a, b]) => inside(a, b)).map(([a, b]) => b * 9 + a);
    return [...plain, ...diagonals(from).map(ray => ray[0]).filter(to => Math.floor(to / 9) === y + dy)];
}));
/** Each jump is its target after the cells that have to be empty. */
const jumps = (from: number, long: boolean) => {
    const x = from % 9, y = Math.floor(from / 9), out: number[][] = [];
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const swap of [false, true]) {
        const at = (steps: number) => swap ? [x + steps * sy, y + (steps - 1) * sx] : [x + (steps - 1) * sx, y + steps * sy];
        const way = (long ? [1, 2, 3] : [1, 2]).map(at);
        if (way.every(([a, b]) => inside(a, b))) out.push(way.map(([a, b]) => b * 9 + a));
    }
    return out;
};
const HORSES = CELLS.map(from => jumps(from, false)), ELEPHANTS = CELLS.map(from => jumps(from, true));
/** The same jumps, found from their target: where the piece stands and what may block it. */
const reverse = (table: number[][][]) => {
    const out: number[][][] = CELLS.map(() => []);
    table.forEach((list, from) => list.forEach(way => out[way.at(-1)!].push([from, ...way.slice(0, -1)])));
    return out;
};
const HORSES_TO = reverse(HORSES), ELEPHANTS_TO = reverse(ELEPHANTS);

/** Small rewards for good places, seen from Cho. */
const place = (piece: number, i: number) => {
    const kind = piece & 7, x = i % 9, y = piece > 8 ? 9 - Math.floor(i / 9) : Math.floor(i / 9), middle = 4 - Math.abs(4 - x);
    switch (kind) {
        // Pawns gain by advancing until they have passed the enemy palace.
        case PAWN: return [-60, -10, 45, 40, 30, 18, 0, 0, 0, 0][y] + middle * 6;
        case HORSE: return middle * 6 + (y === 9 ? -25 : y <= 5 ? 20 : 8);
        case ELEPHANT: return middle * 3 + (y === 9 ? -15 : 6);
        case CHARIOT: return (y <= 3 ? 20 : 0) + middle * 2;
        case CANNON: return (x === 4 ? 25 : 0) + (y >= 7 ? 12 : 0);
        case KING: return y === 9 ? 25 : y === 8 ? 0 : -45;
        case GUARD: return (x === 4 ? 12 : 0) + (y >= 8 ? 10 : -12);
        default: return 0;
    }
};
const PLACE = Array.from({ length: 16 }, (_, piece) => CELLS.map(i => (piece & 7 ? WORTH[piece & 7] % 20000 + place(piece, i) : 0)));
const HASH_A = hashNumbers(90 * 16 + 1, 3), HASH_B = hashNumbers(90 * 16 + 1, 4), TURN = 1440;
const PASS = 1 << 20;

/** Janggi by the rules of the worker: taking the king is what a check without an answer comes to. */
export class JanggiGame implements SearchGame {
    readonly board = new Int8Array(90);
    side = 0;
    keyA = 0;
    keyB = 0;
    private total = 0;
    /** Chariots, horses, elephants and cannons on the board. */
    private strong = 0;
    private readonly kings = [-1, -1];
    /** The position before each move, and whether the kings faced each other in it. */
    private readonly past: number[] = [];
    private readonly facing: boolean[] = [];
    private passes: number;
    private readonly undo: number[][] = [];

    constructor(letters: string[], side: number, positions: string[] = [], passes = 0) {
        for (const position of positions.slice(0, -1)) {
            this.load([...position.slice(0, 90)].map(letter => letter === '.' ? '' : letter), Number(position[90] ?? 0));
            this.past.push(this.keyA);
        }
        this.load(letters, side);
        this.passes = passes;
    }
    private load(letters: string[], side: number) {
        this.board.fill(0);
        this.keyA = this.keyB = this.total = this.strong = 0;
        letters.forEach((letter, i) => { if (letter) this.put(i, code(letter)); });
        this.side = side;
        if (side) this.turn();
    }
    private turn() {
        this.keyA ^= HASH_A[TURN];
        this.keyB ^= HASH_B[TURN];
    }
    private count(at: number, piece: number, sign: number) {
        this.total += piece > 8 ? -sign * PLACE[piece][at] : sign * PLACE[piece][at];
        if ((piece & 7) >= HORSE) this.strong += sign;
        this.keyA ^= HASH_A[at * 16 + piece];
        this.keyB ^= HASH_B[at * 16 + piece];
    }
    private put(at: number, piece: number) {
        this.board[at] = piece;
        this.count(at, piece, 1);
        if ((piece & 7) === KING) this.kings[piece >> 3] = at;
    }

    generate(out: Int32Array, n: number, noisy: boolean) {
        const { board, side } = this;
        let taken = false;
        const add = (from: number, to: number) => {
            const target = board[to];
            if (!target) { if (!noisy) out[n++] = from | to << 7; }
            else if (target >> 3 !== side) {
                if ((target & 7) === KING) taken = true;
                out[n++] = from | to << 7;
            }
        };
        for (let from = 0; from < 90; from++) {
            const piece = board[from];
            if (!piece || piece >> 3 !== side) continue;
            const kind = piece & 7;
            if (kind === CHARIOT) {
                for (const ray of RAYS[from]) for (let i = 0; i < ray.length; i++) {
                    add(from, ray[i]);
                    if (board[ray[i]]) break;
                }
            } else if (kind === CANNON) {
                for (const ray of RAYS[from]) {
                    let i = 0;
                    while (i < ray.length && !board[ray[i]]) i++;
                    if (i === ray.length || (board[ray[i]] & 7) === CANNON) continue;
                    for (i++; i < ray.length; i++) {
                        const target = board[ray[i]];
                        if (!target || (target & 7) !== CANNON) add(from, ray[i]);
                        if (target) break;
                    }
                }
            } else if (kind === HORSE) {
                for (const way of HORSES[from]) if (!board[way[0]]) add(from, way[1]);
            } else if (kind === ELEPHANT) {
                for (const way of ELEPHANTS[from]) if (!board[way[0]] && !board[way[1]]) add(from, way[2]);
            } else for (const to of kind === PAWN ? PAWNS[side][from] : COURT[from]) add(from, to);
            if (taken) return -1;
        }
        if (!noisy) out[n++] = PASS;
        return n;
    }

    make(move: number) {
        this.past.push(this.keyA);
        this.facing.push(this.faced());
        if (move === PASS) {
            this.undo.push([0, this.keyA, this.keyB, this.total, this.strong, this.passes]);
            this.passes++;
        } else {
            const from = move & 127, to = move >> 7 & 127, piece = this.board[from], target = this.board[to];
            this.undo.push([target, this.keyA, this.keyB, this.total, this.strong, this.passes]);
            if (target) this.count(to, target, -1);
            this.count(from, piece, -1);
            this.board[from] = 0;
            this.put(to, piece);
            this.passes = 0;
        }
        this.side = 1 - this.side;
        this.turn();
    }
    unmake(move: number) {
        const undo = this.undo.pop()!;
        this.side = 1 - this.side;
        this.past.pop();
        this.facing.pop();
        if (move !== PASS) {
            const from = move & 127, to = move >> 7 & 127, piece = this.board[to];
            this.board[from] = piece;
            this.board[to] = undo[0];
            if ((piece & 7) === KING) this.kings[this.side] = from;
        }
        [, this.keyA, this.keyB, this.total, this.strong, this.passes] = undo;
    }
    makeNull() { this.make(PASS); this.passes = 0; }
    unmakeNull() { this.unmake(PASS); }
    nullAllowed() { return this.strong > 4; }

    private faced() {
        const [own, other] = this.kings;
        if ((own - other) % 9) return false;
        for (let i = Math.min(own, other) + 9; i < Math.max(own, other); i += 9) if (this.board[i]) return false;
        return true;
    }

    inCheck() {
        const { board, side } = this, king = this.kings[side], enemy = (1 - side) * 8;
        for (const way of HORSES_TO[king]) if (board[way[0]] === enemy + HORSE && !board[way[1]]) return true;
        for (const way of ELEPHANTS_TO[king]) if (board[way[0]] === enemy + ELEPHANT && !board[way[1]] && !board[way[2]]) return true;
        for (const ray of RAYS[king]) {
            let screen = 0;
            for (let i = 0; i < ray.length; i++) {
                const piece = board[ray[i]];
                if (!piece) continue;
                if (!screen) {
                    if (piece === enemy + CHARIOT) return true;
                    if (!i && piece === enemy + PAWN && PAWNS[1 - side][ray[i]].includes(king)) return true;
                    if ((piece & 7) === CANNON) break;
                    screen = 1;
                } else {
                    if (piece === enemy + CANNON) return true;
                    break;
                }
            }
        }
        return false;
    }

    evaluate() {
        const { board } = this;
        let score = this.total;
        const guards = [0, 0];
        for (let i = 0; i < 90; i++) {
            const piece = board[i], kind = piece & 7;
            if (kind === GUARD) guards[piece >> 3]++;
            else if (kind === CHARIOT) {
                let room = 0;
                for (const ray of RAYS[i]) for (let j = 0; j < ray.length; j++) { room++; if (board[ray[j]]) break; }
                score += piece > 8 ? -room * 5 : room * 5;
            } else if (kind === HORSE) {
                let room = 0;
                for (const way of HORSES[i]) if (!board[way[0]]) room++;
                score += piece > 8 ? -room * 6 : room * 6;
            } else if (kind === ELEPHANT) {
                let room = 0;
                for (const way of ELEPHANTS[i]) if (!board[way[0]] && !board[way[1]]) room++;
                score += piece > 8 ? -room * 5 : room * 5;
            }
        }
        // A bare king suffers more, the more there is left to attack it.
        score += ((guards[0] - guards[1]) * this.strong * 7) | 0;
        return (this.side ? -score : score) + 12;
    }

    drawn() {
        if (this.passes >= 2 || (this.facing.at(-1) && this.faced())) return true;
        const { past } = this;
        for (let i = past.length - 2; i >= 0; i -= 2) if (past[i] === this.keyA) return true;
        return false;
    }
    stuck() { return 0; }
    gain(move: number) {
        if (move === PASS) return 0;
        const target = this.board[move >> 7 & 127];
        return target && WORTH[target & 7] * 16 - (WORTH[this.board[move & 127] & 7] >> 4);
    }
}

export function playJanggi(g: BoardState, id: string, level: Level, ms: number): { move: BoardMove; score: number } {
    const legal = g.legalMoves, game = new JanggiGame(g.board, g.players.indexOf(id), g.positions, g.passes);
    const candidates = legal.map(({ from, to, pass }) => pass ? PASS : from! | to! << 7);
    const search = new Search(game, true, 150);
    const chosen = level === 'hard' ? search.best(candidates, ms)
        : roughly(search.all(candidates, level === 'easy' ? 2 : 3, ms), ({ score }) => score, level === 'easy' ? 60 : 25);
    return { move: legal[candidates.indexOf(chosen.move)], score: chosen.score };
}
