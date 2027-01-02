import type { BoardState } from '../games/board/board.types.js';
import type { Level } from './level.js';

const EMPTY = 0, BLACK = 1, WHITE = 2, EDGE = 3;
export const PASS = -1;
let seed = (Math.random() * 2 ** 32) | 1;
/** Many times faster than Math.random, which matters in a playout. */
const random = (max: number) => {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return Math.floor((seed >>> 0) / 4294967296 * max);
};

/** A board with a border. Chains know their stones and, summed up, their liberties. */
class Board {
    readonly wide: number;
    readonly cells: Uint8Array;
    /** The first stone of the chain, and the next stone in a ring. */
    readonly head: Int16Array;
    readonly next: Int16Array;
    /** Each liberty counts once for every stone beside it: how many, their sum and the sum of squares. */
    readonly count: Int16Array;
    readonly sum: Int32Array;
    readonly squares: Int32Array;
    readonly free: Int16Array;
    readonly place: Int16Array;
    empty = 0;
    ko = 0;
    last = 0;
    earlier = 0;

    constructor(readonly size: number) {
        this.wide = size + 2;
        const total = this.wide ** 2;
        this.cells = new Uint8Array(total).fill(EDGE);
        this.head = new Int16Array(total);
        this.next = new Int16Array(total);
        this.count = new Int16Array(total);
        this.sum = new Int32Array(total);
        this.squares = new Int32Array(total);
        this.free = new Int16Array(size * size);
        this.place = new Int16Array(total);
        for (let y = 1; y <= size; y++) for (let x = 1; x <= size; x++) {
            const at = y * this.wide + x;
            this.cells[at] = EMPTY;
            this.place[at] = this.empty;
            this.free[this.empty++] = at;
        }
    }
    copy(from: Board) {
        this.cells.set(from.cells); this.head.set(from.head); this.next.set(from.next); this.count.set(from.count);
        this.sum.set(from.sum); this.squares.set(from.squares); this.free.set(from.free); this.place.set(from.place);
        this.empty = from.empty; this.ko = from.ko; this.last = from.last; this.earlier = from.earlier;
    }
    private occupy(at: number, stone: number) {
        this.cells[at] = stone;
        const spot = this.place[at], moved = this.free[--this.empty];
        this.free[spot] = moved;
        this.place[moved] = spot;
    }
    private vacate(at: number) {
        this.cells[at] = EMPTY;
        this.place[at] = this.empty;
        this.free[this.empty++] = at;
    }
    private liberty(head: number, at: number, sign: number) {
        this.count[head] += sign;
        this.sum[head] += sign * at;
        this.squares[head] += sign * at * at;
    }
    /** The only liberty of a chain, or 0 when there are more. */
    atari(head: number) {
        const n = this.count[head], sum = this.sum[head];
        return n && n * this.squares[head] === sum * sum ? sum / n : 0;
    }
    legal(at: number, stone: number) {
        if (this.cells[at] !== EMPTY || at === this.ko) return false;
        const { wide } = this;
        for (let d = 0; d < 4; d++) {
            const near = at + (d === 0 ? 1 : d === 1 ? -1 : d === 2 ? wide : -wide), cell = this.cells[near];
            if (cell === EMPTY) return true;
            if (cell === EDGE) continue;
            const last = this.atari(this.head[near]) === at;
            if (cell === stone ? !last : last) return true;
        }
        return false;
    }
    /** An eye of this colour that should not be filled. */
    eye(at: number, stone: number) {
        const { cells, wide } = this;
        for (const near of [at + 1, at - 1, at + wide, at - wide]) if (cells[near] !== stone && cells[near] !== EDGE) return false;
        let enemy = 0, edge = 0;
        for (const near of [at + wide + 1, at + wide - 1, at - wide + 1, at - wide - 1])
            if (cells[near] === 3 - stone) enemy++; else if (cells[near] === EDGE) edge = 1;
        return enemy + edge < 2;
    }
    play(at: number, stone: number) {
        this.earlier = this.last;
        this.last = at;
        this.ko = 0;
        if (at <= 0) return;
        const { cells, head, next, wide } = this;
        this.occupy(at, stone);
        head[at] = at;
        next[at] = at;
        this.count[at] = this.sum[at] = this.squares[at] = 0;
        let captured = 0, prisoner = 0, friends = 0;
        for (let d = 0; d < 4; d++) {
            const near = at + (d === 0 ? 1 : d === 1 ? -1 : d === 2 ? wide : -wide), cell = cells[near];
            if (cell === EMPTY) this.liberty(head[at], near, 1);
            else if (cell === stone) {
                friends++;
                this.liberty(head[near], at, -1);
                if (head[near] !== head[at]) this.join(head[at], head[near]);
            } else if (cell !== EDGE) {
                const chain = head[near];
                this.liberty(chain, at, -1);
                if (!this.count[chain]) { captured += this.take(chain); prisoner = near; }
            }
        }
        if (captured === 1 && !friends && this.count[head[at]] === 1) this.ko = prisoner;
    }
    private join(a: number, b: number) {
        const { head, next } = this;
        for (let i = b; ;) { head[i] = a; i = next[i]; if (i === b) break; }
        const after = next[a];
        next[a] = next[b];
        next[b] = after;
        this.count[a] += this.count[b];
        this.sum[a] += this.sum[b];
        this.squares[a] += this.squares[b];
    }
    private take(chain: number) {
        const { cells, head, next, wide } = this;
        let stones = 0;
        for (let i = chain; ;) {
            const after = next[i];
            this.vacate(i);
            stones++;
            for (let d = 0; d < 4; d++) {
                const near = i + (d === 0 ? 1 : d === 1 ? -1 : d === 2 ? wide : -wide), cell = cells[near];
                if (cell === BLACK || cell === WHITE) this.liberty(head[near], i, 1);
            }
            i = after;
            if (i === chain) break;
        }
        return stones;
    }
    stones(chain: number) {
        let n = 0;
        for (let i = chain; ;) { n++; i = this.next[i]; if (i === chain) return n; }
    }
    /** Whether the new stone would leave its chain with a single liberty. Small throw-ins are fine. */
    selfAtari(at: number, stone: number) {
        const { cells, wide, head } = this;
        let first = 0, size = 1;
        for (let d = 0; d < 4; d++) {
            const near = at + (d === 0 ? 1 : d === 1 ? -1 : d === 2 ? wide : -wide), cell = cells[near];
            if (cell === EMPTY) { if (first && first !== near) return 0; first = near; }
            else if (cell === stone) {
                const chain = head[near], n = this.count[chain];
                if (this.atari(chain) === at) { size += this.stones(chain); continue; }
                // The liberties besides this one: if they are not all the same cell there are two.
                let here = 0;
                for (const side of [at + 1, at - 1, at + wide, at - wide]) if (cells[side] === stone && head[side] === chain) here++;
                const left = n - here, sum = this.sum[chain] - here * at, squares = this.squares[chain] - here * at * at;
                if (left * squares !== sum * sum) return 0;
                const only = sum / left;
                if (first && first !== only) return 0;
                first = only;
                size += this.stones(chain);
            } else if (cell !== EDGE && this.atari(head[near]) === at) return 0;
        }
        return size;
    }
    /** Hane, cut and edge shapes that are usually worth a local answer. */
    shape(at: number, stone: number) {
        const { cells, wide } = this, other = 3 - stone;
        const n = cells[at - wide], s = cells[at + wide], e = cells[at + 1], w = cells[at - 1];
        const ne = cells[at - wide + 1], nw = cells[at - wide - 1], se = cells[at + wide + 1], sw = cells[at + wide - 1];
        const hane = (a: number, left: number, right: number, far: number, l: number, r: number) =>
            (a === BLACK || a === WHITE) && far === EMPTY && ((left === 3 - a && l === EMPTY) || (right === 3 - a && r === EMPTY));
        if (hane(n, nw, ne, s, w, e) || hane(s, sw, se, n, w, e) || hane(e, ne, se, w, n, s) || hane(w, nw, sw, e, n, s)) return true;
        const cut = (a: number, b: number, corner: number, c: number, d: number) =>
            (a === BLACK || a === WHITE) && a === b && corner === 3 - a && c !== a && d !== a;
        if (cut(n, e, ne, s, w) || cut(n, w, nw, s, e) || cut(s, e, se, n, w) || cut(s, w, sw, n, e)) return true;
        // Two stones of one colour pushed apart on the border between both.
        if ((n === other && s === other && e !== other && w !== other) || (e === other && w === other && n !== other && s !== other)) return true;
        if (n === EDGE || s === EDGE || e === EDGE || w === EDGE) {
            const [a, b] = n === EDGE || s === EDGE ? [e, w] : [n, s], inner = n === EDGE ? s : s === EDGE ? n : e === EDGE ? w : e;
            return (inner === BLACK || inner === WHITE) && (a === 3 - inner || b === 3 - inner);
        }
        return false;
    }
}

/** Moves that save or take a chain in trouble next to the last two moves. */
function urgent(board: Board, stone: number, out: number[]) {
    const { cells, head, wide } = board;
    out.length = 0;
    for (const from of [board.last, board.earlier]) {
        if (from <= 0) continue;
        for (let d = 0; d < 5; d++) {
            const near = from + (d === 0 ? 0 : d === 1 ? 1 : d === 2 ? -1 : d === 3 ? wide : -wide), cell = cells[near];
            if (cell !== BLACK && cell !== WHITE) continue;
            const only = board.atari(head[near]);
            if (!only) continue;
            if (cell !== stone) { if (board.legal(only, stone)) out.push(only); continue; }
            // Take a neighbour that is itself in danger, or run if that gains liberties.
            for (let i = head[near], first = i; ;) {
                for (let e = 0; e < 4; e++) {
                    const side = i + (e === 0 ? 1 : e === 1 ? -1 : e === 2 ? wide : -wide);
                    if (cells[side] === 3 - stone) { const end = board.atari(head[side]); if (end && board.legal(end, stone)) out.push(end); }
                }
                i = board.next[i];
                if (i === first) break;
            }
            if (board.legal(only, stone) && !board.selfAtari(only, stone)) out.push(only);
        }
    }
    return out;
}

const URGENT: number[] = [];
function playoutMove(board: Board, stone: number): number {
    if (random(10) < 9) {
        const list = urgent(board, stone, URGENT);
        if (list.length) return list[random(list.length)];
    }
    if (board.last > 0 && random(10) < 9) {
        const { wide, last } = board, start = random(8);
        for (let i = 0; i < 8; i++) {
            const k = (start + i) & 7, at = last + (k === 0 ? 1 : k === 1 ? -1 : k === 2 ? wide : k === 3 ? -wide : k === 4 ? wide + 1 : k === 5 ? wide - 1 : k === 6 ? 1 - wide : -wide - 1);
            if (board.cells[at] === EMPTY && board.shape(at, stone) && board.legal(at, stone) && !board.selfAtari(at, stone)) return at;
        }
    }
    const n = board.empty, start = random(n || 1);
    for (let i = 0; i < n; i++) {
        const at = board.free[(start + i) % n];
        if (board.eye(at, stone) || !board.legal(at, stone)) continue;
        if (board.selfAtari(at, stone) > (random(8) ? 1 : 4)) continue;
        return at;
    }
    return 0;
}

/** The server has little memory to spare. */
const MOST_NODES = 150_000;

class Node {
    children: Node[] | null = null;
    visits = 0;
    wins = 0;
    seen = 0;
    seenWins = 0;
    score = 0;
    constructor(readonly move: number) {}
}

/** Monte Carlo tree search in which every playout also judges the moves that it happened to contain. */
export class GoSearch {
    private readonly board: Board;
    private readonly work: Board;
    private readonly owner: Float64Array;
    private readonly seenFirst: Int8Array;
    private readonly fill: Uint8Array;
    readonly root = new Node(0);
    playouts = 0;
    private nodes = 0;

    constructor(letters: string[], private readonly size: number, private readonly stone: 1 | 2, private readonly komi: number, last: number[] = []) {
        this.board = new Board(size);
        this.work = new Board(size);
        this.owner = new Float64Array(this.board.cells.length);
        this.seenFirst = new Int8Array(this.board.cells.length);
        this.fill = new Uint8Array(this.board.cells.length);
        letters.forEach((letter, i) => { if (letter) this.board.play(this.at(i), letter === 'b' ? BLACK : WHITE); });
        [this.board.earlier, this.board.last] = [last[0] ?? 0, last[1] ?? 0];
        this.board.ko = 0;
    }
    at(i: number) { return (Math.floor(i / this.size) + 1) * (this.size + 2) + i % this.size + 1; }
    index(at: number) { return (Math.floor(at / (this.size + 2)) - 1) * this.size + at % (this.size + 2) - 1; }

    private expand(node: Node, board: Board, stone: number, only?: Set<number>) {
        const { size } = this, wide = size + 2, list: Node[] = [], hot = urgent(board, stone, []);
        const lastX = board.last % wide, lastY = Math.floor(board.last / wide);
        for (let i = 0; i < board.empty; i++) {
            const at = board.free[i];
            if (only ? !only.has(at) : !board.legal(at, stone)) continue;
            if (board.eye(at, stone) && !hot.includes(at)) continue;
            const child = new Node(at), x = at % wide, y = Math.floor(at / wide);
            // What a player knows before reading: [games, wins] as if they had been played already.
            const know = (games: number, share: number) => { child.seen += games; child.seenWins += games * share; };
            know(8, 0.5);
            if (hot.includes(at)) know(24, 1);
            if (board.shape(at, stone)) know(8, 0.9);
            const heavy = board.selfAtari(at, stone);
            if (heavy) know(heavy > 1 ? 30 : 12, 0);
            let caught = 0, near = 0;
            for (const side of [at + 1, at - 1, at + wide, at - wide]) {
                const cell = board.cells[side];
                if (cell === 3 - stone) { if (board.atari(board.head[side]) === at) caught += board.stones(board.head[side]); }
                // Running with a chain that is about to be taken.
                else if (cell === stone && board.atari(board.head[side]) === at && !heavy) caught += board.stones(board.head[side]);
            }
            if (caught) know(caught > 1 ? 40 : 20, 1);
            if (board.last > 0) {
                const dx = Math.abs(x - lastX), dy = Math.abs(y - lastY), distance = dx + dy + Math.max(dx, dy);
                if (distance <= 6) know([0, 0, 18, 16, 12, 8, 5][distance], 0.85);
            }
            const line = Math.min(x, y, size + 1 - x, size + 1 - y);
            for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
                const cx = x + dx, cy = y + dy;
                if (cx < 1 || cy < 1 || cx > size || cy > size) continue;
                const cell = board.cells[cy * wide + cx];
                if (cell) near++;
            }
            if (!near) {
                if (line <= 2) know(20, 0);
                else if (line <= 4) know(14, 0.85);
                // Corners first, then the sides, then the middle.
                const far = Math.max(Math.min(x, size + 1 - x), Math.min(y, size + 1 - y));
                if (size > 9 && line >= 3 && line <= 4 && far <= 5) know(30, 1);
            } else if (line === 1 && near < 5) know(16, 0);
            list.push(child);
        }
        for (let i = list.length - 1; i > 0; i--) { const j = random(i + 1); [list[i], list[j]] = [list[j], list[i]]; }
        node.children = list;
        this.nodes += list.length;
    }

    private select(node: Node) {
        let best: Node | null = null, top = -1;
        for (const child of node.children!) {
            const { visits: n, seen } = child;
            const own = n ? child.wins / n : 0, other = seen ? child.seenWins / seen : 0.5;
            const share = seen / (n + seen + n * seen / 3000);
            const value = n ? share * other + (1 - share) * own : other;
            if (value > top) { top = value; best = child; }
        }
        return best;
    }

    /** Plays one game to its end and remembers what it says about the tree. */
    private simulate() {
        const { work, seenFirst, fill } = this, path = [this.root];
        work.copy(this.board);
        seenFirst.fill(0);
        let stone: number = this.stone, node = this.root, passes = 0;
        while (node.children) {
            const child = this.select(node);
            if (!child) break;
            if (!work.legal(child.move, stone)) { node.children.splice(node.children.indexOf(child), 1); continue; }
            work.play(child.move, stone);
            if (!seenFirst[child.move]) seenFirst[child.move] = stone;
            path.push(child);
            node = child;
            stone = 3 - stone;
        }
        if (!node.children && (node.visits >= 4 || node === this.root) && this.nodes < MOST_NODES) this.expand(node, work, stone);
        for (let moves = 0; passes < 2 && moves < this.size ** 2 * 2.5; moves++) {
            const at = playoutMove(work, stone);
            if (at) { passes = 0; if (!seenFirst[at]) seenFirst[at] = stone; } else passes++;
            work.play(at, stone);
            stone = 3 - stone;
        }
        let black = -this.komi;
        const { cells, wide } = work;
        for (let y = 1; y <= this.size; y++) for (let x = 1; x <= this.size; x++) {
            const at = y * wide + x;
            let owner = cells[at];
            if (!owner) {
                const near = cells[at + 1] | cells[at - 1] | cells[at + wide] | cells[at - wide];
                // Only eyes are left empty; the border counts for both.
                owner = near === 3 ? [cells[at + 1], cells[at - 1], cells[at + wide], cells[at - wide]].find(cell => cell && cell !== EDGE) ?? 0 : near;
            }
            fill[at] = owner;
            if (owner === BLACK) { black++; this.owner[at]++; } else if (owner === WHITE) { black--; this.owner[at]--; }
        }
        this.playouts++;
        const blackWon = black > 0 ? 1 : 0;
        for (let i = 0; i < path.length; i++) {
            const mover = i % 2 ? this.stone : 3 - this.stone, one = path[i];
            one.visits++;
            one.wins += mover === BLACK ? blackWon : 1 - blackWon;
            one.score += black;
            // The children belong to the other side.
            const next = 3 - mover, won = next === BLACK ? blackWon : 1 - blackWon;
            if (one.children) for (const child of one.children) if (seenFirst[child.move] === next) { child.seen++; child.seenWins += won; }
        }
    }

    run(ms: number, playouts = Infinity) {
        const until = Date.now() + ms;
        while (this.playouts < playouts && (this.playouts & 15 || Date.now() < until)) this.simulate();
        return this;
    }
    limit(moves: number[]) { this.expand(this.root, this.board, this.stone, new Set(moves)); return this; }
    best() { return (this.root.children ?? []).reduce<Node | null>((a, b) => !a || b.visits > a.visits ? b : a, null); }
    /** From -1, surely White, to 1, surely Black. */
    belongs(i: number) { return this.playouts ? this.owner[this.at(i)] / this.playouts : 0; }
    /** Points of Black minus those of White with the compensation. */
    get lead() { return this.root.visits ? this.root.score / this.root.visits : 0; }
}

const stoneOf = (g: BoardState, id: string) => g.players.indexOf(id) + 1 as 1 | 2;
function searchFor(g: BoardState, id: string, last: (number | undefined)[]) {
    const size = g.width, cells = last.map(to => to === undefined ? 0 : (Math.floor(to / size) + 1) * (size + 2) + to % size + 1);
    return new GoSearch(g.board, size, stoneOf(g, id), g.komi ?? 6.5, cells);
}

/** Where to play, or PASS when nothing is left to gain. */
export function playGo(g: BoardState, id: string, level: Level, ms: number): { to: number; lead: number; open: number } {
    const points = g.width ** 2, stones = g.board.filter(Boolean).length, own = stoneOf(g, id), sign = own === BLACK ? 1 : -1;
    const moves = g.legalMoves.filter(move => !move.pass).map(({ to }) => to!);
    const last = g.moves.slice(-2).map(({ to }) => to), passed = !!g.moves.at(-1)?.pass;
    const search = searchFor(g, id, [last[0], last[1]]).limit(moves.map(to => (Math.floor(to / g.width) + 1) * (g.width + 2) + to % g.width + 1));
    const [playouts, time] = level === 'easy' ? [g.width > 9 ? 250 : 180, 1500] : level === 'medium' ? [g.width > 9 ? 1200 : 1000, 2500] : [Infinity, ms];
    search.run(Math.min(ms, time), playouts);
    const best = search.best(), lead = search.lead * sign;
    const open = g.board.reduce((sum, _, i) => sum + Number(Math.abs(search.belongs(i)) < 0.6), 0) / points;
    if (!best) return { to: PASS, lead, open };
    if (stones > points * 0.3 && (open < 0.08 || passed)) {
        // Compare with passing by the points it costs: a stone in one's own area gains nothing.
        const other = { ...g, turnId: g.players[2 - own] };
        const after = searchFor(other, other.turnId, [last[1], undefined]).run(Math.min(ms, time) * 0.4, Math.min(playouts, 1500));
        if (open < 0.08 && after.lead * sign > best.score / best.visits * sign - 0.9) return { to: PASS, lead, open };
        // The other side has passed: ending the match is right as soon as the points say so.
        if (passed && open < 0.12 && after.lead * sign > 4) return { to: PASS, lead, open };
    }
    return { to: search.index(best.move), lead, open };
}

/**
 * Chains by their first cell with how surely they survive, from 1 (alive) to -1 (dead).
 * Nothing changes while the players count, so the same position is only looked at once.
 */
let counted: { key: string; chains: { cells: number[]; life: number }[] } | undefined;
export function survival(g: BoardState, id: string, ms: number) {
    const key = g.board.map(stone => stone || '.').join('');
    if (counted?.key === key) return counted.chains;
    const search = searchFor(g, id, []).run(ms, 1500), seen = new Set<number>(), chains: { cells: number[]; life: number }[] = [];
    g.board.forEach((letter, start) => {
        if (!letter || seen.has(start)) return;
        const cells = [start];
        seen.add(start);
        for (const i of cells) for (const near of [i % g.width ? i - 1 : -1, i % g.width < g.width - 1 ? i + 1 : -1, i - g.width, i + g.width])
            if (g.board[near] === letter && !seen.has(near)) { seen.add(near); cells.push(near); }
        const mean = cells.reduce((sum, i) => sum + search.belongs(i), 0) / cells.length;
        chains.push({ cells, life: letter === 'b' ? mean : -mean });
    });
    counted = { key, chains };
    return chains;
}
