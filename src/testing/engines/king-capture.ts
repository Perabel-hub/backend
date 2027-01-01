import type { BoardMove, BoardState } from '../../games/board/board.types.js';

// Attacked squares do not restrict movement, even for kings: a king that is left in danger can be taken.
// A checkmate ends the match at once.
const straight = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const diagonal = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const all = [...straight, ...diagonal];
const knight = [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]];
const directions: Record<string, number[][]> = { r: straight, b: diagonal, q: all, k: all, n: knight };
const rooks = { K: 63, Q: 56, k: 7, q: 0 };
const square = (i: number) => 'abcdefgh'[i % 8] + (8 - Math.floor(i / 8));
const white = (piece: string) => piece === piece.toUpperCase();

export function chessMoves(board: string[], first: boolean, rights: string, ep: string) {
    const moves: BoardMove[] = [];
    board.forEach((piece, from) => {
        if (!piece || white(piece) !== first) return;
        const x = from % 8, y = Math.floor(from / 8);
        const kind = piece.toLowerCase();
        if (kind === 'p') {
            const forward = first ? -8 : 8;
            const next = from + forward;
            const pawnMove = (to: number) => {
                if (to < 8 || to >= 56) {
                    for (const promotion of ['q', 'r', 'b', 'n']) moves.push({ from, to, promotion });
                } else moves.push({ from, to });
            };
            if (board[next] === '') {
                pawnMove(next);
                if (y === (first ? 6 : 1) && !board[next + forward]) pawnMove(next + forward);
            }
            for (const dx of [-1, 1]) {
                if (x + dx < 0 || x + dx > 7) continue;
                const to = next + dx;
                if (board[to] ? white(board[to]) !== first
                    : ep === square(to) && board[from + dx] === (first ? 'p' : 'P')) pawnMove(to);
            }
            return;
        }
        for (const [dx, dy] of directions[kind]) {
            for (let a = x + dx, b = y + dy; a >= 0 && a < 8 && b >= 0 && b < 8; a += dx, b += dy) {
                const to = b * 8 + a;
                if (board[to] && white(board[to]) === first) break;
                moves.push({ from, to });
                if (board[to] || kind === 'k' || kind === 'n') break;
            }
        }
        if (kind !== 'k' || from !== (first ? 60 : 4)) return;
        const rook = first ? 'R' : 'r';
        if (rights.includes(first ? 'K' : 'k') && board[from + 3] === rook && !board[from + 1] && !board[from + 2])
            moves.push({ from, to: from + 2 });
        if (rights.includes(first ? 'Q' : 'q') && board[from - 4] === rook && !board[from - 1] && !board[from - 2] && !board[from - 3])
            moves.push({ from, to: from - 2 });
    });
    return moves;
}

/** Puts a move on the board, with castling, a pawn taken in passing and promotion. */
function place(board: string[], { from, to, promotion }: BoardMove) {
    const piece = board[from!], first = white(piece), kind = piece.toLowerCase();
    if (kind === 'p' && !board[to!] && from! % 8 !== to! % 8) board[to! + (first ? 8 : -8)] = '';
    if (castles(piece, from!, to!)) {
        const rook = to! > from! ? from! + 3 : from! - 4;
        board[(from! + to!) / 2] = board[rook];
        board[rook] = '';
    }
    board[from!] = '';
    board[to!] = promotion ? (first ? promotion.toUpperCase() : promotion) : piece;
}
const castles = (piece: string, from: number, to: number) => piece.toLowerCase() === 'k' && Math.abs(to - from) === 2;
const attacked = (board: string[], first: boolean) =>
    chessMoves(board, !first, '-', '-').some(({ to }) => board[to!] === (first ? 'K' : 'k'));

/** The king is attacked and no move saves it. Castling is no way out of a check, taking the other king is. */
function checkmate({ board, legalMoves }: BoardState, first: boolean) {
    return attacked(board, first) && !legalMoves.some(move => {
        if (board[move.to!].toLowerCase() === 'k') return true;
        if (castles(board[move.from!], move.from!, move.to!)) return false;
        const next = [...board];
        place(next, move);
        return !attacked(next, first);
    });
}

// Keep the old FEN snapshot contract so undo restores castling, en passant and the draw clock.
function updatePosition(g: BoardState, first: boolean, rights: string, ep: string, halfmoves: number) {
    const ranks = Array.from({ length: 8 }, (_, i) =>
        g.board.slice(i * 8, i * 8 + 8).map(p => p || '.').join('').replace(/\.+/g, run => String(run.length)));
    const position = [ranks.join('/'), first ? 'w' : 'b', rights || '-', ep].join(' ');
    g.fen = [position, halfmoves, 1 + Math.floor(g.moves.length / 2)].join(' ');
    // Captures and pawn moves make all earlier positions unreachable.
    if (halfmoves === 0) g.positions = [];
    (g.positions ??= []).push(position);
    g.legalMoves = chessMoves(g.board, first, rights, ep);
    g.check = false;
    return halfmoves >= 100 || !g.legalMoves.length || g.positions.filter(p => p === position).length >= 3;
}

export function startChess(g: BoardState) {
    g.board = [...'rnbqkbnrpppppppp', ...Array<string>(32).fill(''), ...'PPPPPPPPRNBQKBNR'];
    updatePosition(g, true, 'KQkq', '-', 0);
}

export function playChess(g: BoardState, move: BoardMove): 'capture' | 'mate' | 'draw' | 'playing' {
    const from = move.from!, to = move.to!;
    const board = g.board, piece = board[from], target = board[to];
    const first = white(piece), pawn = piece.toLowerCase() === 'p';
    const [, , castling, , clock] = g.fen!.split(' ');
    const rights = [...castling].filter(right => {
        const corner = rooks[right as keyof typeof rooks];
        return right !== '-' && from !== corner && to !== corner && from !== (white(right) ? 60 : 4);
    }).join('');
    place(board, move);
    g.moves.push(move);

    let ep = '-';
    if (pawn && Math.abs(to - from) === 16) {
        const adjacent = [to - 1, to + 1].some(i =>
            Math.floor(i / 8) === Math.floor(to / 8) && board[i] === (first ? 'p' : 'P'));
        if (adjacent) ep = square((from + to) / 2);
    }
    const draw = updatePosition(g, !first, rights, ep, pawn || target ? 0 : Number(clock) + 1);
    if (target.toLowerCase() === 'k') return 'capture';
    if (checkmate(g, !first)) return 'mate';
    return draw ? 'draw' : 'playing';
}
