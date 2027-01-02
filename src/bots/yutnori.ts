import { roughly, type Level } from './level.js';
import { back, DONE, HOME, walk } from './rules/yutnori.js';

/** What everybody sees of the match. The rules belong to the perabel-yutnori worker. */
export interface YutView {
    sides: number[];
    pieces: { at: number; trail?: number[] }[][];
    throws: number[];
    throwsLeft: number;
    moves: { piece: number; use: number; path: number[] }[];
}
type Board = YutView['pieces'];

/** Turns an average throw needs from each spot to the end, by the shortest way. */
const STEPS = new Map<number, number>([[HOME, 20.5], [DONE, 0], [0, 1]]);
{
    const ways: Record<number, number[]> = {};
    for (let i = 1; i < 20; i++) ways[i] = [i === 19 ? 0 : i + 1];
    for (const [a, b] of [[20, 21], [21, 22], [22, 27], [27, 28], [28, 0], [23, 24], [24, 15], [25, 26], [26, 22]]) ways[a] = [b];
    const length = (at: number): number => at === 0 ? 1 : 1 + length(ways[at][0]);
    for (const at of Object.keys(ways).map(Number)) STEPS.set(at, length(at));
    // A piece that starts on a corner turns inwards, and passing by costs the whole way round.
    STEPS.set(5, 1 + length(20));
    STEPS.set(10, 1 + length(25));
    for (let i = 1; i < 5; i++) STEPS.set(i, 16.5 - i * 0.9);
    for (let i = 6; i < 10; i++) STEPS.set(i, 15 - (i - 5) * 1.1);
}
const chances = (backDo: boolean): [number, number][] => backDo
    ? [[-1, 1 / 16], [1, 3 / 16], [2, 6 / 16], [3, 4 / 16], [4, 1 / 16], [5, 1 / 16]]
    : [[1, 4 / 16], [2, 6 / 16], [3, 4 / 16], [4, 1 / 16], [5, 1 / 16]];

function apply(board: Board, side: number, piece: number, steps: number): { board: Board; caught: number; home: number } | null {
    const { at: from, trail } = board[side][piece];
    if (from === DONE || (steps < 0 && from === HOME)) return null;
    const path = steps > 0 ? walk(from, steps) : [back(from, trail?.at(-1))], to = path.at(-1)!;
    const way = steps < 0 ? (trail ?? []).slice(0, -1) : [...(trail ?? []), ...(from === HOME ? [] : [from]), ...path.slice(0, -1)];
    let caught = 0, home = 0;
    const next = board.map((pieces, s) => pieces.map((one, i) => {
        if (s === side) {
            if (from === HOME ? i !== piece : one.at !== from) return one;
            if (to === DONE) home++;
            return { at: to, trail: way };
        }
        if (to === DONE || one.at !== to) return one;
        caught++;
        return { at: HOME };
    }));
    return { board: next, caught, home };
}

/** How far a side is from bringing everything home, in steps; pieces that ride together count once. */
function need(pieces: Board[number]) {
    let sum = 0;
    const seen = new Set<number>();
    for (const { at } of pieces) {
        if (at === DONE) continue;
        if (at !== HOME && seen.has(at)) { sum += 1; continue; }
        seen.add(at);
        sum += STEPS.get(at)!;
    }
    return sum;
}

/** The chance that one of these sides reaches the spot with its next throws. */
function danger(board: Board, side: number, at: number, odds: [number, number][]) {
    let safe = 1;
    board.forEach((pieces, other) => {
        if (other === side) return;
        let hit = 0;
        for (const [steps, share] of odds) {
            const reaches = (by: number) => pieces.some(piece => piece.at !== DONE && !(by < 0 && piece.at === HOME) &&
                (by > 0 ? walk(piece.at, by).at(-1) : back(piece.at, piece.trail?.at(-1))) === at);
            if (reaches(steps)) hit += share;
            // Yut and mo throw again and may combine both.
            else if (steps >= 4) for (const [more, part] of odds) if (reaches(more) || (more > 0 && reaches(steps + more))) hit += share * part;
        }
        safe *= 1 - hit;
    });
    return 1 - safe;
}

/** In steps: positive is good for this side. */
function judge(board: Board, side: number, odds: [number, number][], careful: boolean) {
    const own = need(board[side]);
    if (!own) return 1000;
    const others = board.map((pieces, other) => other === side ? Infinity : need(pieces)).filter(Number.isFinite);
    // The side that is closest to winning matters most.
    let score = Math.min(...others) * 0.8 + others.reduce((a, b) => a + b, 0) / others.length * 0.2 - own;
    if (careful) for (const at of new Set(board[side].map(piece => piece.at))) {
        if (at === HOME || at === DONE) continue;
        const riding = board[side].filter(piece => piece.at === at).length;
        // Whoever catches also throws again.
        score -= danger(board, side, at, odds) * (riding * (STEPS.get(HOME)! - 2) - STEPS.get(at)! - (riding - 1) * 4 + 5);
    }
    return score;
}

/** One greedy turn of a side: throws, and the best use of each throw in itself. Returns the board, or null once the side is home. */
function turn(board: Board, side: number, odds: [number, number][], nak: boolean, waiting: number[], throwsLeft: number): Board | null {
    const throws = [...waiting];
    let left = throwsLeft;
    while (left || throws.length) {
        while (left) {
            left--;
            if (nak && Math.random() < 0.05) continue;
            let dice = Math.random(), steps = odds.at(-1)![0];
            for (const [result, share] of odds) { dice -= share; if (dice < 0) { steps = result; break; } }
            throws.push(steps);
            if (steps >= 4) left++;
        }
        let best: ReturnType<typeof apply> = null, used = 0, top = -Infinity;
        for (let use = 0; use < throws.length; use++) {
            const seen: number[] = [];
            for (let piece = 0; piece < board[side].length; piece++) {
                const { at } = board[side][piece];
                if (seen.includes(at)) continue;
                seen.push(at);
                const next = apply(board, side, piece, throws[use]);
                if (!next) continue;
                const to = next.board[side][piece].at, riding = board[side].reduce((n, one) => n + Number(one.at === at && at !== HOME), 0) || 1;
                const joins = to !== DONE && board[side].some((one, i) => i !== piece && one.at === to) ? 6 : 0;
                // Progress, company, prisoners with the way they had come, and getting away from danger.
                let value = (STEPS.get(at)! - STEPS.get(to)!) * (1 + (riding - 1) * 0.4) + joins + Math.random();
                if (next.caught) for (const [other, pieces] of board.entries()) if (other !== side) for (const one of pieces) if (one.at === to) value += 9 + 20.5 - STEPS.get(to)!;
                if (to === DONE) value += 2;
                if (value > top) { top = value; best = next; used = use; }
            }
        }
        if (!best) return board;
        const steps = throws.splice(used, 1)[0];
        board = best.board;
        if (best.caught && steps < 4) left++;
        if (best.home && board[side].every(({ at }) => at === DONE)) return null;
    }
    return board;
}

/** Plays one more round many times after each move and takes the one that leaves its side best off. */
function simulated(view: YutView, seat: number, odds: [number, number][], nak: boolean, guess: (move: YutView['moves'][number]) => number, ms: number) {
    const side = view.sides[seat], until = Date.now() + ms, count = view.sides.length, WON = 60;
    const options = view.moves.map(move => ({ move, guess: guess(move), sum: 0, games: 0 })).sort((a, b) => b.guess - a.guess).slice(0, 6);
    const mean = (one: typeof options[number]) => one.sum / one.games;
    for (let n = 0; n < 4000 && Date.now() < until; n++) {
        const lead = n > 80 ? Math.max(...options.map(mean)) : 0;
        for (const option of options) {
            // After a while only the moves that still have a chance are worth more rounds.
            if (n > 80 && mean(option) < lead - 45 / Math.sqrt(option.games)) continue;
            option.games++;
            const steps = view.throws[option.move.use], first = apply(view.pieces, side, option.move.piece, steps)!;
            let board: Board | null = first.board, player = seat;
            if (board[side].every(({ at }) => at === DONE)) return option.move;
            board = turn(board, side, odds, nak, view.throws.filter((_, i) => i !== option.move.use), first.caught && steps < 4 ? 1 : 0);
            for (let i = 0; board && i < count; i++) {
                player = (player + 1) % count;
                board = turn(board, view.sides[player], odds, nak, [], 1);
            }
            option.sum += board ? Math.max(-WON, Math.min(WON, judge(board, side, odds, true))) : view.sides[player] === side ? WON : -WON;
        }
    }
    return options.reduce((a, b) => mean(b) > mean(a) ? b : a).move;
}

export function playYutnori(view: YutView, seat: number, stage: string, { backDo, nak }: { backDo: boolean; nak: boolean }, level: Level, ms: number) {
    if (stage === 'throw') return { type: 'throw' };
    const side = view.sides[seat], odds = chances(backDo), again = 4.2;
    const worth = (board: Board, throws: number[], gained: number, depth: number): number => {
        let best = -Infinity;
        if (depth > 0) throws.forEach((steps, use) => board[side].forEach((_, piece) => {
            const next = apply(board, side, piece, steps);
            if (!next) return;
            const rest = throws.filter((_, i) => i !== use);
            best = Math.max(best, worth(next.board, rest, gained + (next.caught && steps < 4 ? again : 0), depth - 1));
        }));
        return best > -Infinity ? best : judge(board, side, odds, level !== 'easy') + gained;
    };
    const value = (move: YutView['moves'][number]) => {
        const steps = view.throws[move.use], next = apply(view.pieces, side, move.piece, steps)!;
        const rest = view.throws.filter((_, i) => i !== move.use), gained = next.caught && steps < 4 ? again : 0;
        return worth(next.board, rest, gained, 3);
    };
    if (level === 'hard' && view.moves.length > 1) {
        const { piece, use } = simulated(view, seat, odds, nak, value, ms);
        return { type: 'move', piece, use };
    }
    const { piece, use } = roughly(view.moves, value, level === 'easy' ? 5 : 3);
    return { type: 'move', piece, use };
}
