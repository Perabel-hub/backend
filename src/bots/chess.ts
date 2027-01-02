import type { BoardMove, BoardState } from '../games/board/board.types.js';
import { chance, pick, roughly, type Level } from './level.js';
import { hashNumbers, Search, type SearchGame } from './search.js';

// Piece-square tables after PeSTO (Ronald Friederich), seen from White with a8 first: pawn, knight, bishop, rook, queen, king.
const MIDDLE = [
    [0,0,0,0,0,0,0,0, 98,134,61,95,68,126,34,-11, -6,7,26,31,65,56,25,-20, -14,13,6,21,23,12,17,-23, -27,-2,-5,12,17,6,10,-25, -26,-4,-4,-10,3,3,33,-12, -35,-1,-20,-23,-15,24,38,-22, 0,0,0,0,0,0,0,0],
    [-167,-89,-34,-49,61,-97,-15,-107, -73,-41,72,36,23,62,7,-17, -47,60,37,65,84,129,73,44, -9,17,19,53,37,69,18,22, -13,4,16,13,28,19,21,-8, -23,-9,12,10,19,17,25,-16, -29,-53,-12,-3,-1,18,-14,-19, -105,-21,-58,-33,-17,-28,-19,-23],
    [-29,4,-82,-37,-25,-42,7,-8, -26,16,-18,-13,30,59,18,-47, -16,37,43,40,35,50,37,-2, -4,5,19,50,37,37,7,-2, -6,13,13,26,34,12,10,4, 0,15,15,15,14,27,18,10, 4,15,16,0,7,21,33,1, -33,-3,-14,-21,-13,-12,-39,-21],
    [32,42,32,51,63,9,31,43, 27,32,58,62,80,67,26,44, -5,19,26,36,17,45,61,16, -24,-11,7,26,24,35,-8,-20, -36,-26,-12,-1,9,-7,6,-23, -45,-25,-16,-17,3,0,-5,-33, -44,-16,-20,-9,-1,11,-6,-71, -19,-13,1,17,16,7,-37,-26],
    [-28,0,29,12,59,44,43,45, -24,-39,-5,1,-16,57,28,54, -13,-17,7,8,29,56,47,57, -27,-27,-16,-16,-1,17,-2,1, -9,-26,-9,-10,-2,-4,3,-3, -14,2,-11,-2,-5,2,14,5, -35,-8,11,2,8,15,-3,1, -1,-18,-9,10,-15,-25,-31,-50],
    [-65,23,16,-15,-56,-34,2,13, 29,-1,-20,-7,-8,-4,-38,-29, -9,24,2,-16,-20,6,22,-22, -17,-20,-12,-27,-30,-25,-14,-36, -49,-1,-27,-39,-46,-44,-33,-51, -14,-14,-22,-46,-44,-30,-15,-27, 1,7,-8,-64,-43,-16,9,8, -15,36,12,-54,8,-28,24,14],
];
const END = [
    [0,0,0,0,0,0,0,0, 178,173,158,134,147,132,165,187, 94,100,85,67,56,53,82,84, 32,24,13,5,-2,4,17,17, 13,9,-3,-7,-7,-8,3,-1, 4,7,-6,1,0,-5,-1,-8, 13,8,8,10,13,0,2,-7, 0,0,0,0,0,0,0,0],
    [-58,-38,-13,-28,-31,-27,-63,-99, -25,-8,-25,-2,-9,-25,-24,-52, -24,-20,10,9,-1,-9,-19,-41, -17,3,22,22,22,11,8,-18, -18,-6,16,25,16,17,4,-18, -23,-3,-1,15,10,-3,-20,-22, -42,-20,-10,-5,-2,-20,-23,-44, -29,-51,-23,-15,-22,-18,-50,-64],
    [-14,-21,-11,-8,-7,-9,-17,-24, -8,-4,7,-12,-3,-13,-4,-14, 2,-8,0,-1,-2,6,0,4, -3,9,12,9,14,10,3,2, -6,3,13,19,7,10,-3,-9, -12,-3,8,10,13,3,-7,-15, -14,-18,-7,-1,4,-9,-15,-27, -23,-9,-23,-5,-9,-16,-5,-17],
    [13,10,18,15,12,12,8,5, 11,13,13,11,-3,3,8,3, 7,7,7,5,4,-3,-5,-3, 4,3,13,1,2,1,-1,2, 3,5,8,4,-5,-6,-8,-11, -4,0,-5,-1,-7,-12,-8,-16, -6,-6,0,2,-9,-9,-11,-3, -9,2,3,-1,-5,-13,4,-20],
    [-9,22,22,27,27,19,10,20, -17,20,32,41,58,25,30,0, -20,6,9,49,47,35,19,9, 3,22,24,45,57,40,57,36, -18,28,19,47,31,34,39,23, -16,-27,15,6,9,17,10,5, -22,-23,-30,-16,-16,-23,-36,-32, -33,-28,-22,-43,-5,-32,-20,-41],
    [-74,-35,-18,-18,-11,15,4,-17, -12,17,14,17,17,38,23,11, 10,17,23,15,20,45,44,13, -8,22,24,27,26,33,26,3, -18,-4,21,24,27,23,9,-11, -19,-3,11,21,23,16,7,-9, -27,-11,4,13,14,4,-5,-17, -53,-34,-21,-11,-28,-14,-24,-43],
];
const VALUE_MIDDLE = [82, 337, 365, 477, 1025, 0], VALUE_END = [94, 281, 297, 512, 936, 0], PHASE = [0, 1, 1, 2, 4, 0];
const WORTH = [100, 320, 330, 500, 900, 20000];
const PASSED = [0, 90, 55, 32, 18, 9, 5, 0];

const PAWN = 0, KNIGHT = 1, BISHOP = 2, ROOK = 3, QUEEN = 4, KING = 5, NONE = -1;
/** Pieces are 0-5 for White and 8-13 for Black. */
const code = (letter: string) => letter ? 'pnbrqk'.indexOf(letter.toLowerCase()) + (letter === letter.toLowerCase() ? 8 : 0) : NONE;
const STEPS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const ray = (from: number, [dx, dy]: number[], most: number) => {
    const cells: number[] = [];
    for (let x = from % 8 + dx, y = (from >> 3) + dy; cells.length < most && x >= 0 && x < 8 && y >= 0 && y < 8; x += dx, y += dy) cells.push(y * 8 + x);
    return cells;
};
const SQUARES = Array.from({ length: 64 }, (_, i) => i);
const RAYS = SQUARES.map(from => STEPS.map(step => ray(from, step, 7)));
const JUMPS = SQUARES.map(from => [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]].flatMap(step => ray(from, step, 1)));
const NEAR = SQUARES.map(from => STEPS.flatMap(step => ray(from, step, 1)));
const HASH_A = hashNumbers(64 * 16 + 96, 1), HASH_B = hashNumbers(64 * 16 + 96, 2);
const TURN = 1024, RIGHTS = 1025, PASSING = 1041;
/** Rights that end when something leaves or reaches a square. */
const KEEPS = SQUARES.map(i => 15 & ~({ 63: 1, 56: 2, 60: 3, 7: 4, 0: 8, 4: 12 }[i] ?? 0));

/** Moves: from, to (6 bits each), the promoted piece (3) and a mark for castling or taking in passing (1). */
const pack = (from: number, to: number, promoted = 0, special = 0) => from | to << 6 | promoted << 12 | special << 15 | 1 << 16;

/**
 * Chess as it is played here: a king may stay in danger and is then taken, and a player who can only move into danger has to.
 * Searching until a king falls therefore plays by exactly these rules.
 */
export class ChessGame implements SearchGame {
    readonly board = new Int8Array(64).fill(NONE);
    side = 0;
    rights = 0;
    passing = NONE;
    halfmoves = 0;
    keyA = 0;
    keyB = 0;
    private middle = 0;
    private end = 0;
    private phase = 0;
    private readonly kings = [NONE, NONE];
    private readonly past: number[] = [];
    private readonly undo: number[][] = [];

    constructor(fen: string, positions: string[] = []) {
        for (const position of positions.slice(0, -1)) {
            this.load(position);
            this.past.push(this.keyA);
        }
        this.load(fen);
    }

    private load(fen: string) {
        const [ranks, turn, rights, passing, halfmoves] = fen.split(' ');
        this.board.fill(NONE);
        this.middle = this.end = this.phase = this.keyA = this.keyB = 0;
        [...ranks.replaceAll('/', '').replace(/\d/g, n => '.'.repeat(Number(n)))].forEach((letter, i) => { if (letter !== '.') this.put(i, code(letter)); });
        this.side = turn === 'b' ? 1 : 0;
        this.rights = [...rights].reduce((sum, right) => sum | ({ K: 1, Q: 2, k: 4, q: 8 }[right] ?? 0), 0);
        this.passing = passing === '-' ? NONE : 'abcdefgh'.indexOf(passing[0]) + (8 - Number(passing[1])) * 8;
        this.halfmoves = Number(halfmoves ?? 0);
        if (this.side) this.toggle(TURN);
        this.toggle(RIGHTS + this.rights);
        if (this.passing !== NONE) this.toggle(PASSING + this.passing % 8);
    }

    private toggle(index: number) {
        this.keyA ^= HASH_A[index];
        this.keyB ^= HASH_B[index];
    }
    private put(at: number, piece: number) {
        this.board[at] = piece;
        this.count(at, piece, 1);
        if ((piece & 7) === KING) this.kings[piece >> 3] = at;
    }
    private lift(at: number) {
        this.count(at, this.board[at], -1);
        this.board[at] = NONE;
    }
    private count(at: number, piece: number, sign: number) {
        const kind = piece & 7, black = piece >> 3, index = black ? at ^ 56 : at, way = black ? -sign : sign;
        this.middle += way * (VALUE_MIDDLE[kind] + MIDDLE[kind][index]);
        this.end += way * (VALUE_END[kind] + END[kind][index]);
        this.phase += sign * PHASE[kind];
        this.toggle(at * 16 + piece);
    }

    generate(out: Int32Array, n: number, noisy: boolean) {
        const { board, side } = this, enemy = (piece: number) => piece >> 3 === 1 - side && piece >= 0;
        for (let from = 0; from < 64; from++) {
            const piece = board[from];
            if (piece < 0 || piece >> 3 !== side) continue;
            const kind = piece & 7;
            if (kind === PAWN) {
                const forward = side ? 8 : -8, next = from + forward, x = from & 7;
                const last = next < 8 || next >= 56;
                if (board[next] < 0 && (!noisy || last)) {
                    if (last) for (const to of noisy ? [QUEEN] : [QUEEN, KNIGHT, ROOK, BISHOP]) out[n++] = pack(from, next, to);
                    else {
                        out[n++] = pack(from, next);
                        if (from >> 3 === (side ? 1 : 6) && board[next + forward] < 0) out[n++] = pack(from, next + forward);
                    }
                }
                for (let dx = -1; dx <= 1; dx += 2) {
                    if (x + dx < 0 || x + dx > 7) continue;
                    const to = next + dx, target = board[to];
                    if (enemy(target)) {
                        if ((target & 7) === KING) return -1;
                        if (last) for (const promoted of [QUEEN, KNIGHT, ROOK, BISHOP]) out[n++] = pack(from, to, promoted);
                        else out[n++] = pack(from, to);
                    } else if (to === this.passing && target < 0 && board[from + dx] === (side ? PAWN : PAWN + 8)) out[n++] = pack(from, to, 0, 1);
                }
                continue;
            }
            if (kind === KNIGHT || kind === KING) {
                const cells = kind === KNIGHT ? JUMPS[from] : NEAR[from];
                for (let i = 0; i < cells.length; i++) {
                    const target = board[cells[i]];
                    if (target < 0) { if (!noisy) out[n++] = pack(from, cells[i]); }
                    else if (enemy(target)) {
                        if ((target & 7) === KING) return -1;
                        out[n++] = pack(from, cells[i]);
                    }
                }
                if (kind === KING && !noisy && from === (side ? 4 : 60)) {
                    const rook = side ? ROOK + 8 : ROOK;
                    if (this.rights & (side ? 4 : 1) && board[from + 3] === rook && board[from + 1] < 0 && board[from + 2] < 0) out[n++] = pack(from, from + 2, 0, 1);
                    if (this.rights & (side ? 8 : 2) && board[from - 4] === rook && board[from - 1] < 0 && board[from - 2] < 0 && board[from - 3] < 0) out[n++] = pack(from, from - 2, 0, 1);
                }
                continue;
            }
            for (let d = kind === BISHOP ? 4 : 0; d < (kind === ROOK ? 4 : 8); d++) {
                const cells = RAYS[from][d];
                for (let i = 0; i < cells.length; i++) {
                    const target = board[cells[i]];
                    if (target < 0) { if (!noisy) out[n++] = pack(from, cells[i]); continue; }
                    if (enemy(target)) {
                        if ((target & 7) === KING) return -1;
                        out[n++] = pack(from, cells[i]);
                    }
                    break;
                }
            }
        }
        return n;
    }

    make(move: number) {
        const { board, side } = this, from = move & 63, to = move >> 6 & 63, promoted = move >> 12 & 7, special = move >> 15 & 1;
        const piece = board[from], target = board[to];
        this.undo.push([target, this.rights, this.passing, this.halfmoves, this.keyA, this.keyB, this.middle, this.end, this.phase, piece]);
        this.past.push(this.keyA);
        if (target >= 0) this.lift(to);
        this.lift(from);
        this.put(to, promoted ? promoted + side * 8 : piece);
        const pawn = (piece & 7) === PAWN;
        if (special) {
            if (pawn) this.lift(to + (side ? -8 : 8));
            else {
                const rook = to > from ? from + 3 : from - 4, kind = board[rook];
                this.lift(rook);
                this.put(from + to >> 1, kind);
            }
        }
        this.toggle(RIGHTS + this.rights);
        this.rights &= KEEPS[from] & KEEPS[to];
        this.toggle(RIGHTS + this.rights);
        if (this.passing !== NONE) this.toggle(PASSING + this.passing % 8);
        this.passing = NONE;
        if (pawn && Math.abs(to - from) === 16) {
            const other = side ? PAWN : PAWN + 8, x = to & 7;
            if ((x > 0 && board[to - 1] === other) || (x < 7 && board[to + 1] === other)) {
                this.passing = from + to >> 1;
                this.toggle(PASSING + x);
            }
        }
        this.halfmoves = pawn || target >= 0 ? 0 : this.halfmoves + 1;
        this.side = 1 - side;
        this.toggle(TURN);
    }

    unmake(move: number) {
        const { board } = this, from = move & 63, to = move >> 6 & 63, special = move >> 15 & 1;
        const [target, rights, passing, halfmoves, keyA, keyB, middle, end, phase, piece] = this.undo.pop()!;
        const side = this.side = 1 - this.side;
        board[to] = target;
        board[from] = piece;
        if ((piece & 7) === KING) this.kings[side] = from;
        if (target >= 0 && (target & 7) === KING) this.kings[1 - side] = to;
        if (special) {
            if ((piece & 7) === PAWN) board[to + (side ? -8 : 8)] = side ? PAWN : PAWN + 8;
            else {
                const middleSquare = from + to >> 1;
                board[to > from ? from + 3 : from - 4] = board[middleSquare];
                board[middleSquare] = NONE;
            }
        }
        Object.assign(this, { rights, passing, halfmoves, keyA, keyB, middle, end, phase });
        this.past.pop();
    }

    makeNull() {
        this.undo.push([this.passing, this.keyA, this.keyB]);
        this.past.push(this.keyA);
        if (this.passing !== NONE) this.toggle(PASSING + this.passing % 8);
        this.passing = NONE;
        this.side = 1 - this.side;
        this.toggle(TURN);
    }
    unmakeNull() {
        [this.passing, this.keyA, this.keyB] = this.undo.pop()!;
        this.past.pop();
        this.side = 1 - this.side;
    }
    nullAllowed() { return this.phase > 6; }

    inCheck() { return this.attacked(this.kings[this.side], 1 - this.side); }

    private attacked(at: number, by: number) {
        const { board } = this, own = by * 8, x = at & 7, row = at + (by ? -8 : 8);
        if (row >= 0 && row < 64 && ((x > 0 && board[row - 1] === own + PAWN) || (x < 7 && board[row + 1] === own + PAWN))) return true;
        for (const from of JUMPS[at]) if (board[from] === own + KNIGHT) return true;
        for (let d = 0; d < 8; d++) {
            const cells = RAYS[at][d];
            for (let i = 0; i < cells.length; i++) {
                const piece = board[cells[i]];
                if (piece < 0) continue;
                if (piece >> 3 === by) {
                    const kind = piece & 7;
                    if (kind === QUEEN || kind === (d < 4 ? ROOK : BISHOP) || (!i && kind === KING)) return true;
                }
                break;
            }
        }
        return false;
    }

    evaluate() {
        const { board } = this, phase = Math.min(24, this.phase);
        let middle = this.middle, end = this.end;
        const files = [new Int8Array(10), new Int8Array(10)], first = [new Int8Array(10).fill(9), new Int8Array(10).fill(9)], bishops = [0, 0];
        for (let i = 8; i < 56; i++) {
            const piece = board[i];
            if (piece < 0 || (piece & 7) !== PAWN) continue;
            const side = piece >> 3, file = (i & 7) + 1, row = side ? 7 - (i >> 3) : i >> 3;
            files[side][file]++;
            // The pawn furthest back decides whether an enemy pawn can still be stopped.
            first[side][file] = first[side][file] === 9 ? row : Math.max(first[side][file], row);
        }
        for (let i = 0; i < 64; i++) {
            const piece = board[i];
            if (piece < 0) continue;
            const side = piece >> 3, sign = side ? -1 : 1, file = (i & 7) + 1, kind = piece & 7;
            if (kind === PAWN) {
                const row = side ? 7 - (i >> 3) : i >> 3, other = first[1 - side];
                let free = true;
                // An enemy row counted from its own side is 7 minus the row seen from here.
                for (let f = file - 1; f <= file + 1; f++) if (other[f] !== 9 && 7 - other[f] < row) free = false;
                if (free) { middle += sign * PASSED[row] >> 1; end += sign * PASSED[row]; }
                if (files[side][file] > 1) { middle -= sign * 8; end -= sign * 14; }
                if (!files[side][file - 1] && !files[side][file + 1]) { middle -= sign * 12; end -= sign * 12; }
            } else if (kind === BISHOP) bishops[side]++;
            else if (kind === ROOK && !files[side][file]) middle += sign * (files[1 - side][file] ? 12 : 26);
            if (kind === BISHOP || kind === ROOK || kind === QUEEN) {
                let room = 0;
                for (let d = kind === BISHOP ? 4 : 0; d < (kind === ROOK ? 4 : 8); d++) {
                    const cells = RAYS[i][d];
                    for (let j = 0; j < cells.length; j++) { room++; if (board[cells[j]] >= 0) break; }
                }
                const worth = kind === QUEEN ? 1 : kind === BISHOP ? 4 : 2;
                middle += sign * room * worth;
                end += sign * room * worth;
            } else if (kind === KING) {
                const ahead = side ? 8 : -8;
                for (let dx = -1; dx <= 1; dx++) {
                    const to = i + ahead + dx;
                    if ((i & 7) + dx >= 0 && (i & 7) + dx < 8 && to >= 0 && to < 64 && board[to] === side * 8 + PAWN) middle += sign * 12;
                }
            }
        }
        for (const side of [0, 1]) if (bishops[side] > 1) { middle += side ? -28 : 28; end += side ? -45 : 45; }
        let score = (middle * phase + end * (24 - phase)) / 24;
        if (phase < 10 && Math.abs(score) > 350) {
            // Drives a bare king to the edge and brings the own king along.
            const winner = score > 0 ? 0 : 1, own = this.kings[winner], other = this.kings[1 - winner];
            const ox = other & 7, oy = other >> 3, edge = Math.max(3 - ox, ox - 4) + Math.max(3 - oy, oy - 4);
            const apart = Math.abs((own & 7) - ox) + Math.abs((own >> 3) - oy);
            score += (winner ? -1 : 1) * (edge * 10 + (14 - apart) * 4);
        }
        return Math.trunc(this.side ? -score : score) + 10;
    }

    drawn() {
        if (this.halfmoves >= 100) return true;
        const { past } = this;
        for (let i = past.length - 2, stop = past.length - this.halfmoves; i >= Math.max(0, stop); i -= 2) if (past[i] === this.keyA) return true;
        return false;
    }
    stuck() { return 0; }
    gain(move: number) {
        const target = this.board[move >> 6 & 63], promoted = move >> 12 & 7;
        const won = (target >= 0 ? WORTH[target & 7] : 0) + (promoted ? WORTH[promoted] : 0) + (move >> 15 & 1 && (this.board[move & 63] & 7) === PAWN ? 100 : 0);
        return won && won * 16 - (WORTH[this.board[move & 63] & 7] >> 4);
    }
}

/** Sound openings, so that no two matches start alike. */
const OPENINGS = [
    'e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5a4 g8f6 e1g1 f8e7', 'e2e4 e7e5 g1f3 b8c6 f1c4 f8c5 c2c3 g8f6 d2d3 d7d6', 'e2e4 c7c5 g1f3 d7d6 d2d4 c5d4 f3d4 g8f6 b1c3 a7a6',
    'e2e4 e7e6 d2d4 d7d5 b1c3 g8f6 c1g5 f8e7', 'e2e4 c7c6 d2d4 d7d5 b1c3 d5e4 c3e4 c8f5 e4g3 f5g6', 'e2e4 e7e5 g1f3 b8c6 d2d4 e5d4 f3d4 g8f6 d4c6 b7c6',
    'd2d4 d7d5 c2c4 e7e6 b1c3 g8f6 c1g5 f8e7 e2e3 e8g8', 'd2d4 d7d5 c2c4 c7c6 g1f3 g8f6 b1c3 d5c4 a2a4 c8f5', 'd2d4 g8f6 c2c4 g7g6 b1c3 f8g7 e2e4 d7d6 g1f3 e8g8',
    'd2d4 g8f6 c2c4 e7e6 b1c3 f8b4 e2e3 e8g8', 'd2d4 d7d5 g1f3 g8f6 c1f4 e7e6 e2e3 c7c5', 'c2c4 e7e5 b1c3 g8f6 g1f3 b8c6 g2g3 d7d5', 'g1f3 d7d5 g2g3 g8f6 f1g2 e7e6 e1g1 f8e7',
].map(line => line.split(' '));
const name = (i: number) => 'abcdefgh'[i % 8] + (8 - Math.floor(i / 8));

export const LETTERS = ['p', 'n', 'b', 'r', 'q', 'k'];

/** The moves of the board state, as the search writes them. */
export function chessCandidates(game: ChessGame, legal: BoardMove[]) {
    const out = new Int32Array(256), end = game.generate(out, 0, false);
    // A king that can be taken ends the match at once.
    if (end < 0) return [];
    return [...out.subarray(0, end)].filter(move => legal.some(({ from, to, promotion }) =>
        from === (move & 63) && to === (move >> 6 & 63) && (promotion ?? 'p') === LETTERS[move >> 12 & 7]));
}

/** The move, and how good the position is for the bot in hundredths of a pawn. */
export function playChess(g: BoardState, level: Level, ms: number): { move: BoardMove; score: number } {
    const legal = g.legalMoves;
    const king = legal.find(({ to }) => g.board[to!]?.toLowerCase() === 'k');
    if (king) return { move: king, score: 30000 };
    const played = g.moves.map(({ from, to }) => name(from!) + name(to!));
    if (level !== 'easy' || chance(0.5)) {
        const lines = OPENINGS.filter(line => line.length > played.length && played.every((move, i) => line[i] === move));
        const next = lines.length ? pick(lines)[played.length] : undefined;
        const book = next && legal.find(({ from, to }) => name(from!) + name(to!) === next);
        if (book) return { move: book, score: 0 };
    }
    const game = new ChessGame(g.fen!, g.positions), candidates = chessCandidates(game, legal);
    if (!candidates.length) return { move: legal[0], score: 0 };
    const search = new Search(game, true, 40);
    const chosen = level === 'hard' ? search.best(candidates, ms)
        : roughly(search.all(candidates, level === 'easy' ? 2 : 3, ms), ({ score }) => score, level === 'easy' ? 55 : 22);
    const from = chosen.move & 63, to = chosen.move >> 6 & 63, promoted = chosen.move >> 12 & 7;
    return { move: { from, to, ...(promoted ? { promotion: LETTERS[promoted] } : {}) }, score: chosen.score };
}
