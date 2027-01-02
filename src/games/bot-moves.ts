import { randomInt } from 'node:crypto';
import type { GameOperation } from '../messaging/game-transport.js';
import type { GameRoom } from '../rooms/room.types.js';
import type { BoardMove, BoardState } from './board/board.types.js';
import type { GomokuState } from './gomoku/gomoku.types.js';
import type { TableState } from './table/table.types.js';

/**
 * Simple moves for when a bot could not think (see src/bots) or its move was refused.
 * The worker checks each command like that of a person. A table game may return nothing:
 * then the worker chooses the move, as it does for a player who ran out of time.
 */
export interface BotCommand { operation: Exclude<GameOperation, 'start' | 'advance'>; data: Record<string, unknown> }
type Action = { type: string; [key: string]: unknown };

const chance = (percent: number) => randomInt(100) < percent;
const pick = <T>(items: readonly T[]): T => items[randomInt(items.length)];
const best = <T>(items: readonly T[], value: (item: T) => number): T[] =>
    items.map(item => ({ item, value: value(item) + randomInt(1000) / 1000 })).sort((a, b) => b.value - a.value).map(({ item }) => item);

/** Bots that have something to decide now. */
export function waitingBots(room: GameRoom, isBot: (id: string) => boolean): string[] {
    if (room.status !== 'playing') return [];
    if (room.tableGame) {
        const { phase, turnIds, absent } = room.tableGame;
        return phase === 'playing' ? turnIds.filter(id => isBot(id) && !absent.includes(id)) : [];
    }
    const g = room.gomoku ?? room.boardGame;
    if (!g || g.phase === 'finished') return [];
    const bots = g.players.filter(isBot);
    if (g.phase === 'setup') return bots.filter(id => !room.boardGame!.setupReady?.includes(id));
    if (g.phase === 'scoring') return bots.filter(id => !room.boardGame!.scoringApproved?.includes(id));
    const request = g.undoRequest ?? g.drawRequest;
    return bots.filter(id => request ? request.playerId !== id : g.turnId === id);
}

/** Commands to try in this order. */
export function botCommands(room: GameRoom, id: string): BotCommand[] {
    if (room.tableGame) {
        const { id: game, step, players } = room.tableGame;
        const action = tableAction(room.tableGame, players.indexOf(id));
        return action ? [{ operation: 'tableAction', data: { id: game, step, action } }] : [];
    }
    if (room.gomoku) return gomokuCommands(room.gomoku, id);
    return room.boardGame ? boardCommands(room.boardGame, id) : [];
}

function gomokuCommands(g: GomokuState, id: string): BotCommand[] {
    const base = { id: g.id, moveNumber: g.moves.length };
    if (g.undoRequest) return [{ operation: 'gomokuUndo', data: { ...base, action: 'accept' } }];
    if (g.drawRequest) return [{ operation: 'gomokuDraw', data: { ...base, action: 'accept', requestId: g.drawRequest.id } }];
    const size = g.size ?? 15, own = g.players.indexOf(id) + 1;
    const at = (x: number, y: number) => x < 0 || y < 0 || x >= size || y >= size ? -1 : g.board[y * size + x];
    const line = (x: number, y: number, stone: number) => Math.max(...[[1, 0], [0, 1], [1, 1], [1, -1]].map(([dx, dy]) => {
        let length = 1, open = 0;
        for (const sign of [1, -1]) {
            let step = 1;
            while (at(x + dx * step * sign, y + dy * step * sign) === stone) { length++; step++; }
            if (at(x + dx * step * sign, y + dy * step * sign) === 0) open++;
        }
        return length >= 5 ? 1000 : open ? 4 ** length * open : 0;
    }));
    const middle = (size - 1) / 2;
    const cells = g.board.flatMap((stone, i) => stone ? [] : [{ x: i % size, y: Math.floor(i / size) }]);
    return best(cells, ({ x, y }) => line(x, y, own) * 1.2 + line(x, y, 3 - own) - Math.max(Math.abs(x - middle), Math.abs(y - middle)) / 2)
        .map(cell => ({ operation: 'gomokuMove', data: { ...base, ...cell } }));
}

/** Chess and Janggi share the letters of the pieces that both have. */
const PIECES: Record<string, number> = { k: 1000, q: 9, r: 8, c: 6, n: 4, b: 3, e: 3, a: 3, g: 3, p: 1 };

function boardCommands(g: BoardState, id: string): BotCommand[] {
    const send = (data: object): BotCommand => ({ operation: 'boardMove', data: { id: g.id, moveNumber: g.moves.length, ...data } });
    if (g.phase === 'setup') return [send({ action: 'setup', formation: randomInt(4) })];
    if (g.phase === 'scoring') return [send({ action: 'approve' })];
    if (g.undoRequest) return [send({ action: 'undoAccept', requestId: g.undoRequest.requestId })];
    if (g.drawRequest) return [send({ action: 'drawAccept', requestId: g.drawRequest.requestId })];
    return boardMoves(g, id).map(send);
}

function boardMoves(g: BoardState, id: string): BoardMove[] {
    const moves = g.legalMoves.filter(move => !move.pass), pass = g.legalMoves.filter(move => move.pass);
    if (g.type === 'go') {
        // Answering a pass leads straight to the scoring, which is hard to reach alone.
        if (g.moves.at(-1)?.pass || g.moves.length > g.board.length) return pass;
        const own = g.players.indexOf(id) ? 'w' : 'b', x = (i: number) => i % g.width, y = (i: number) => Math.floor(i / g.width);
        const beside = (i: number) => [x(i) ? i - 1 : -1, x(i) < g.width - 1 ? i + 1 : -1, i - g.width, i + g.width].filter(n => n >= 0 && n < g.board.length);
        const last = g.moves.at(-1)?.to;
        const useful = moves.filter(({ to }) => !beside(to!).every(n => g.board[n] === own));
        return [...best(useful, ({ to }) => last !== undefined && Math.abs(x(to!) - x(last)) + Math.abs(y(to!) - y(last)) <= 3 ? 0.5 : 0), ...pass];
    }
    if (g.type === 'othello') {
        const corners = [0, g.width - 1, g.board.length - g.width, g.board.length - 1];
        return best(moves, ({ to }) => corners.includes(to!) ? 1 : 0);
    }
    // A slight pull forward keeps the pieces from shuffling back and forth.
    const forward = g.players.indexOf(id) ? 1 : -1;
    const value = ({ from, to, promotion }: BoardMove) => (PIECES[g.board[to!]?.toLowerCase()] ?? 0) + (promotion === 'q' ? 8 : 0) +
        Math.sign(Math.floor(to! / g.width) - Math.floor(from! / g.width)) * forward * 0.2;
    return [...best(moves, value), ...pass];
}

/** What a player can see of these games. The worker owns the full types. */
type Dice = { dice: number[]; rolled: number; rollsLeft: number };
type Walls = { left: number[]; spots: string[] };
type Auction = { minBid: number; bids: unknown[]; best: { points: number } | null };
type CardHand = { cards: number[]; playable?: number[]; misdeal?: boolean; hints?: number[][]; canPass?: boolean };
type Tiles = {
    tiles: number[]; drawn: number | null;
    can: { tsumo?: boolean; ron?: boolean; nine?: boolean; discard?: number[]; riichi?: number[]; kan?: number[]; pon?: number[][]; openKan?: boolean; chi?: number[][] };
};

function tableAction(g: TableState, seat: number): Action | null {
    switch (g.type) {
        case 'yacht': return yacht(g.view as Dice);
        case 'quoridor': return quoridor(g.view as Walls, seat);
        case 'skullking': return trick(g, g.hands[seat] as CardHand, { as: pick(['pirate', 'escape']) });
        case 'mighty': return g.stage === 'bid' ? bid(g.view as Auction, g.hands[seat] as CardHand, seat) : trick(g, g.hands[seat] as CardHand, { suit: randomInt(4) });
        case 'tichu': return tichu(g, seat);
        case 'mahjong': return mahjong(g.stage, g.hands[seat] as Tiles);
        // The worker's own choice already shows everything in Yutnori.
        default: return null;
    }
}

function yacht({ dice, rolled, rollsLeft }: Dice): Action | null {
    if (!rolled || !rollsLeft || chance(20)) return null;
    const count = (value: number) => dice.filter(die => die === value).length;
    const kept = dice.reduce((a, b) => count(b) > count(a) ? b : a);
    const hold = dice.flatMap((die, i) => die === kept ? [i] : []);
    return hold.length === dice.length ? null : { type: 'roll', hold };
}

function quoridor({ left, spots }: Walls, seat: number): Action | null {
    if (!left[seat] || !spots.length || !chance(25)) return null;
    const [, dir, x, y] = /^(.)(\d+)-(\d+)$/.exec(pick(spots)) ?? [];
    return dir ? { type: 'wall', dir, x: Number(x), y: Number(y) } : null;
}

function trick(g: TableState, { playable }: CardHand, extra: object): Action | null {
    return g.stage === 'play' && playable?.length && chance(70) ? { type: 'play', card: pick(playable), ...extra } : null;
}

function bid({ minBid, bids, best: highest }: Auction, { cards, misdeal }: CardHand, seat: number): Action | null {
    if (misdeal && !bids[seat] && chance(50)) return { type: 'misdeal' };
    const points = Math.max(minBid, (highest?.points ?? 0) + 1);
    // Card 52 is the joker; every suit has thirteen cards in a row.
    const length = (suit: number) => cards.filter(card => card < 52 && Math.floor(card / 13) === suit).length;
    const trump = [0, 1, 2, 3].reduce((a, b) => length(b) > length(a) ? b : a);
    return points <= minBid + 2 && length(trump) >= 4 && chance(50) ? { type: 'bid', points, trump } : null;
}

function tichu(g: TableState, seat: number): Action | null {
    const { cards, hints, canPass } = g.hands[seat] as CardHand;
    const { calls } = g.view as { calls: unknown[] };
    if (g.stage === 'grand') return chance(5) ? { type: 'grand', call: true } : null;
    if (g.stage !== 'play') return null;
    if (cards.length === 14 && !calls[seat] && chance(8)) return { type: 'tichu' };
    if (!hints?.length || (canPass && chance(35))) return null;
    const play = canPass ? hints[0] : pick(hints);
    // Card 52 is the sparrow, which may wish for a rank from 2 to 14.
    return { type: 'play', cards: play, ...(play.includes(52) && chance(50) ? { wish: 2 + randomInt(13) } : {}) };
}

function mahjong(stage: string, { tiles, drawn, can }: Tiles): Action | null {
    if (stage === 'call') {
        if (can.ron || !chance(40)) return null;
        if (can.openKan) return { type: 'call', call: 'kan' };
        if (can.pon?.length) return { type: 'call', call: 'pon', tiles: can.pon[0] };
        return can.chi?.length ? { type: 'call', call: 'chi', tiles: pick(can.chi) } : null;
    }
    if (stage !== 'turn' || can.tsumo) return null;
    if (can.nine && chance(50)) return { type: 'nine' };
    if (can.riichi?.length && chance(80)) return { type: 'riichi', tile: pick(can.riichi) };
    if (can.kan?.length && chance(60)) return { type: 'kan', tile: pick(can.kan) };
    if (!can.discard?.length) return null;
    // Four tiles of a kind follow each other. The tile with the fewest neighbours goes.
    const kinds = [...tiles, ...(drawn === null ? [] : [drawn])].map(tile => tile >> 2);
    const ties = (tile: number) => {
        const kind = tile >> 2;
        return kinds.reduce((sum, other) => {
            const gap = Math.abs(other - kind), run = kind < 27 && other < 27 && Math.floor(kind / 9) === Math.floor(other / 9);
            return sum + (gap === 0 ? 3 : run && gap === 1 ? 2 : run && gap === 2 ? 1 : 0);
        }, 0);
    };
    return { type: 'discard', tile: best(can.discard, tile => -ties(tile))[0] };
}
