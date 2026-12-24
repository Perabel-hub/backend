import type { BoardMove } from './board.types.js';
// Uppercase: Cho (bottom), lowercase: Han (top). Default before each player confirms their own formation.
export function initialJanggi() {
    const b = Array<string>(90).fill('');
    for (const side of [0, 1]) {
        const put = (x: number, y: number, p: string) => { b[(side ? y : 9 - y) * 9 + x] = side ? p.toLowerCase() : p; };
        ['R', 'N', 'E', 'A', '', 'A', 'E', 'N', 'R'].forEach((p, x) => put(x, 0, p));
        put(4, 1, 'K');
        put(1, 2, 'C');
        put(7, 2, 'C');
        for (const x of [0, 2, 4, 6, 8])
            put(x, 3, 'P');
    }
    return b;
}
const sideOf = (p: string) => p === p.toUpperCase() ? 0 : 1;
const palace = (x: number, y: number, side: number) => x >= 3 && x <= 5 && (side ? y >= 0 && y <= 2 : y >= 7 && y <= 9);
const palaceLines = [[3, 13, 23], [5, 13, 21], [66, 76, 86], [68, 76, 84]];
function pseudo(b: string[], from: number): number[] {
    const p = b[from];
    if (!p)
        return [];
    const s = sideOf(p), type = p.toUpperCase(), x = from % 9, y = Math.floor(from / 9), out: number[] = [];
    const add = (tx: number, ty: number) => {
        if (tx < 0 || tx >= 9 || ty < 0 || ty >= 10)
            return;
        const to = ty * 9 + tx;
        if (!b[to] || sideOf(b[to]) !== s)
            out.push(to);
    };
    const diagNeighbours = () => palaceLines.flatMap(line => {
        const i = line.indexOf(from);
        return i < 0 ? [] : [line[i - 1], line[i + 1]].filter((v): v is number => v !== undefined);
    });
    if (type === 'K' || type === 'A') {
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]])
            if (palace(x + dx, y + dy, s))
                add(x + dx, y + dy);
        for (const to of diagNeighbours())
            if (palace(to % 9, Math.floor(to / 9), s))
                add(to % 9, Math.floor(to / 9));
    }
    else if (type === 'P') {
        const dy = s ? 1 : -1;
        add(x - 1, y);
        add(x + 1, y);
        add(x, y + dy);
        for (const to of diagNeighbours())
            if (Math.floor(to / 9) === y + dy)
                add(to % 9, Math.floor(to / 9));
    }
    else if (type === 'N' || type === 'E') {
        for (const sx of [-1, 1])
            for (const sy of [-1, 1])
                for (const swap of [false, true]) {
                    const dx = (type === 'N' ? 1 : 2) * sx, dy = (type === 'N' ? 2 : 3) * sy;
                    const tx = x + (swap ? dy : dx), ty = y + (swap ? dx : dy);
                    if (tx < 0 || tx >= 9 || ty < 0 || ty >= 10)
                        continue;
                    const bx = x + (swap ? sy : 0), by = y + (swap ? 0 : sy);
                    if (b[by * 9 + bx])
                        continue;
                    if (type === 'E') {
                        const cx = x + (swap ? 2 * sy : sx), cy = y + (swap ? sx : 2 * sy);
                        if (b[cy * 9 + cx])
                            continue;
                    }
                    add(tx, ty);
                }
    }
    else if (type === 'R' || type === 'C') {
        const ray = (cells: number[]) => {
            let screen = false;
            for (const to of cells) {
                if (type === 'R') {
                    if (!b[to] || sideOf(b[to]) !== s)
                        out.push(to);
                    if (b[to])
                        break;
                }
                else if (!screen) {
                    if (b[to]) {
                        if (b[to].toUpperCase() === 'C')
                            break;
                        screen = true;
                    }
                }
                else {
                    if (!b[to])
                        out.push(to);
                    else {
                        if (sideOf(b[to]) !== s && b[to].toUpperCase() !== 'C')
                            out.push(to);
                        break;
                    }
                }
            }
        };
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const cells: number[] = [];
            for (let step = 1; step < 10; step++) {
                const tx = x + dx * step, ty = y + dy * step;
                if (tx < 0 || tx >= 9 || ty < 0 || ty >= 10)
                    break;
                cells.push(ty * 9 + tx);
            }
            ray(cells);
        }
        for (const line of palaceLines) {
            const i = line.indexOf(from);
            if (i >= 0) {
                ray(line.slice(i + 1));
                ray(line.slice(0, i).reverse());
            }
        }
    }
    return [...new Set(out)];
}
export function janggiCheck(board: string[], side: number) {
    const king = board.indexOf(side ? 'k' : 'K');
    if (king < 0)
        return true;
    return board.some((p, i) => p && sideOf(p) !== side && pseudo(board, i).includes(king));
}
export function facingKings(b: string[]) {
    const a = b.indexOf('K'), c = b.indexOf('k');
    if (a < 0 || c < 0 || a % 9 !== c % 9)
        return false;
    for (let i = Math.min(a, c) + 9; i < Math.max(a, c); i += 9)
        if (b[i])
            return false;
    return true;
}
export function janggiMoves(b: string[], side: number): BoardMove[] {
    const moves: BoardMove[] = [];
    b.forEach((p, from) => {
        if (!p || sideOf(p) !== side)
            return;
        for (const to of pseudo(b, from)) {
            if (b[to]?.toUpperCase() === 'K')
                continue;
            const copy = [...b];
            copy[to] = p;
            copy[from] = '';
            if (!janggiCheck(copy, side))
                moves.push({ from, to });
        }
    });
    if (!janggiCheck(b, side))
        moves.push({ pass: true });
    return moves;
}
