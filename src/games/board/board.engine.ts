import { randomUUID } from 'node:crypto';
import { Chess, type Square } from 'chess.js';
import type { GameRoom } from '../../rooms/room.types.js';
import { isBoardGame } from '../catalog.js';
import type { BoardMove, BoardState } from './board.types.js';
import { initialJanggi, janggiCheck, janggiMoves, facingKings } from './janggi.js';
type Command = {
    id?: unknown;
    moveNumber?: unknown;
    from?: unknown;
    to?: unknown;
    pass?: unknown;
    promotion?: unknown;
    action?: unknown;
};
const key = (b: string[]) => b.map(v => v || '.').join('');
const square = (i: number) => `${'abcdefgh'[i % 8]}${8 - Math.floor(i / 8)}` as Square;
const index = (s: string) => (8 - Number(s[1])) * 8 + 'abcdefgh'.indexOf(s[0]);
const directions = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
function neighbours(i: number, width: number) {
    const x = i % width, y = Math.floor(i / width);
    return directions.slice(0, 4).flatMap(([dx, dy]) => x + dx >= 0 && x + dx < width && y + dy >= 0 && y + dy < width ? [(y + dy) * width + x + dx] : []);
}
function group(b: string[], start: number, width: number) {
    const cells = new Set([start]), liberties = new Set<number>(), pending = [start];
    while (pending.length)
        for (const n of neighbours(pending.pop()!, width)) {
            if (!b[n])
                liberties.add(n);
            else if (b[n] === b[start] && !cells.has(n)) {
                cells.add(n);
                pending.push(n);
            }
        }
    return { cells: [...cells], liberties };
}
export function goPlacement(g: BoardState, to: number, side: number) {
    if (g.board[to])
        return null;
    const b = [...g.board], stone = side ? 'w' : 'b', opponent = side ? 'b' : 'w';
    b[to] = stone;
    let captured = 0;
    for (const n of neighbours(to, g.width))
        if (b[n] === opponent) {
            const adjacent = group(b, n, g.width);
            if (!adjacent.liberties.size) {
                captured += adjacent.cells.length;
                adjacent.cells.forEach(i => b[i] = '');
            }
        }
    if (!group(b, to, g.width).liberties.size || g.positions?.includes(key(b)))
        return null;
    return { board: b, captured };
}
export function goScore(g: BoardState): [
    number,
    number
] {
    const board = [...g.board];
    for (const i of g.deadStones ?? [])
        board[i] = '';
    const visited = new Set<number>(), score: [
        number,
        number
    ] = [0, g.komi ?? 6.5];
    board.forEach((p, i) => {
        if (p) {
            score[p === 'b' ? 0 : 1]++;
            return;
        }
        if (visited.has(i))
            return;
        const pending = [i], empty = [i], borders = new Set<string>();
        visited.add(i);
        while (pending.length)
            for (const n of neighbours(pending.pop()!, g.width)) {
                if (board[n])
                    borders.add(board[n]);
                else if (!visited.has(n)) {
                    visited.add(n);
                    empty.push(n);
                    pending.push(n);
                }
            }
        if (borders.size === 1)
            score[[...borders][0] === 'b' ? 0 : 1] += empty.length;
    });
    return score;
}
export function othelloFlips(board: string[], to: number, side: number) {
    if (board[to])
        return [];
    const own = side ? 'w' : 'b', other = side ? 'b' : 'w', out: number[] = [];
    for (const [dx, dy] of directions) {
        let x = to % 8 + dx, y = Math.floor(to / 8) + dy;
        const line: number[] = [];
        while (x >= 0 && x < 8 && y >= 0 && y < 8 && board[y * 8 + x] === other) {
            line.push(y * 8 + x);
            x += dx;
            y += dy;
        }
        if (line.length && x >= 0 && x < 8 && y >= 0 && y < 8 && board[y * 8 + x] === own)
            out.push(...line);
    }
    return out;
}
export class BoardEngine {
    start(room: GameRoom) {
        if (!isBoardGame(room.gameType) || room.players.length !== 2)
            throw new Error('2인 보드게임 설정을 확인해 주세요.');
        const type = room.gameType, width = type === 'janggi' ? 9 : type === 'go' ? (room.boardSize === 15 ? 19 : room.boardSize ?? 19) : 8, height = type === 'janggi' ? 10 : width;
        const g: BoardState = { id: randomUUID(), type, phase: 'playing', players: [...room.players], width, height, board: Array<string>(width * height).fill(''), moves: [], turnId: room.players[0], winnerId: null, result: '', startedAt: Date.now(), finishedAt: null, legalMoves: [], passes: 0, captures: [0, 0] };
        if (type === 'chess') {
            const chess = new Chess();
            this.syncChess(g, chess);
        }
        if (type === 'janggi')
            g.board = initialJanggi();
        if (type === 'othello') {
            g.board[27] = 'w';
            g.board[28] = 'b';
            g.board[35] = 'b';
            g.board[36] = 'w';
        }
        if (type === 'go') {
            g.komi = room.goKomi ?? 6.5;
            g.handicap = room.goHandicap ?? 0;
            g.turnSeconds = room.goTurnSeconds ?? 0;
            const low = width === 9 ? 2 : 3, high = width - 1 - low, mid = Math.floor(width / 2);
            const points = [[high,low],[low,high],[high,high],[low,low],[low,mid],[high,mid],[mid,low],[mid,high]];
            if (g.handicap) {
                const count = g.handicap;
                const selected = points.slice(0, [5,7,9].includes(count) ? count - 1 : count);
                if ([5,7,9].includes(count)) selected.push([mid,mid]);
                for (const [x,y] of selected) g.board[y * width + x] = 'b';
                g.turnId = g.players[1];
            }
            this.resetClock(g);
        }
        g.positions = [key(g.board)];
        room.boardGame = g;
        this.refresh(g);
        return room;
    }
    private syncChess(g: BoardState, chess: Chess) {
        g.board = chess.board().flat().map(p => p ? (p.color === 'w' ? p.type.toUpperCase() : p.type) : '');
        g.fen = chess.fen();
        g.check = chess.isCheck();
        g.legalMoves = chess.moves({ verbose: true }).map(m => ({ from: index(m.from), to: index(m.to), ...(m.promotion ? { promotion: m.promotion } : {}) }));
    }
    private chess(g: BoardState) {
        const chess = new Chess();
        for (const m of g.moves)
            chess.move({ from: square(m.from!), to: square(m.to!), ...(m.promotion ? { promotion: m.promotion } : {}) });
        return chess;
    }
    private resetClock(g: BoardState) {
        if (g.type === 'go') g.endsAt = g.phase === 'playing' && g.turnSeconds ? Date.now() + g.turnSeconds * 1000 : 0;
    }
    advance(room: GameRoom) {
        const g = room.boardGame;
        if (g?.type === 'go' && g.phase === 'playing' && g.endsAt && Date.now() >= g.endsAt && !Object.keys(room.disconnected ?? {}).length)
            this.finish(g, g.players.find(p => p !== g.turnId) ?? null, '시간 초과 · 상대 승리');
        return room;
    }
    private refresh(g: BoardState) {
        if (g.phase !== 'playing') {
            g.legalMoves = [];
            return;
        }
        const side = g.players.indexOf(g.turnId);
        if (g.type === 'janggi') {
            g.check = janggiCheck(g.board, side);
            g.legalMoves = janggiMoves(g.board, side);
        }
        if (g.type === 'othello')
            g.legalMoves = g.board.flatMap((_, to) => othelloFlips(g.board, to, side).length ? [{ to }] : []);
        if (g.type === 'go')
            g.legalMoves = [...g.board.flatMap((_, to) => goPlacement(g, to, side) ? [{ to }] : []), { pass: true }];
    }
    private finish(g: BoardState, winner: string | null, result: string) {
        g.phase = 'finished';
        g.winnerId = winner;
        g.result = result;
        g.turnId = '';
        g.finishedAt = Date.now();
        g.legalMoves = [];
        g.endsAt = 0; g.undoRequest = null; g.drawRequest = null; g.boardUndoState = undefined;
    }
    move(room: GameRoom, actor: string, data: Command) {
        const g = room.boardGame;
        if (!g || room.gameType !== g.type || room.status !== 'playing' || g.phase === 'finished' || data?.id !== g.id || !room.players.includes(actor) || !g.players.includes(actor))
            throw new Error('현재 대국의 참가자만 둘 수 있어요.');
        if (Object.keys(room.disconnected ?? {}).length)
            throw new Error('상대방의 재접속을 기다리고 있어요.');
        if (data.moveNumber !== g.moves.length)
            throw new Error('최신 대국 상태를 확인해 주세요.');
        if (g.type === 'go' && g.phase === 'playing' && g.endsAt && Date.now() >= g.endsAt) return this.advance(room);
        if (g.type === 'go' && g.phase === 'playing' && ['undoRequest','undoAccept','undoReject'].includes(String(data.action))) {
            if (data.action === 'undoRequest') {
                if (!g.undoState || g.undoRequest) throw new Error('무르기를 요청할 수 없어요.');
                g.undoRequest = { playerId: actor, moveNumber: g.moves.length };
            } else {
                if (!g.undoRequest || g.undoRequest.playerId === actor || !g.undoState) throw new Error('상대방의 무르기 요청을 확인해 주세요.');
                if (data.action === 'undoAccept') {
                    Object.assign(g, g.undoState);
                    g.moves.pop();
                    delete g.undoState;
                    this.resetClock(g);
                    this.refresh(g);
                }
                g.undoRequest = null;
            }
            g.id = randomUUID();
            return room;
        }
        if (g.phase === 'scoring') {
            if (data.action === 'resume') {
                g.id = randomUUID();
                g.phase = 'playing';
                g.passes = 0;
                g.deadStones = [];
                g.scoringApproved = [];
                delete g.score;
                g.result = '';
                this.resetClock(g);
                this.refresh(g);
                return room;
            }
            if (data.action === 'approve') {
                g.scoringApproved = [...new Set([...(g.scoringApproved ?? []), actor])];
                g.id = randomUUID();
                if (g.scoringApproved.length === 2) {
                    g.score = goScore(g);
                    this.finish(g, g.score[0] === g.score[1] ? null : g.players[g.score[0] > g.score[1] ? 0 : 1], `계가 완료 · 흑 ${g.score[0]} / 백 ${g.score[1]} (덤 ${g.komi ?? 6.5}집)`);
                }
                return room;
            }
            if (data.action === 'dead' && Number.isInteger(data.to) && Number(data.to) >= 0 && Number(data.to) < g.board.length && g.board[Number(data.to)]) {
                const cells = group(g.board, Number(data.to), g.width).cells, dead = new Set(g.deadStones ?? []), remove = dead.has(Number(data.to));
                cells.forEach(i => remove ? dead.delete(i) : dead.add(i));
                g.id = randomUUID();
                g.deadStones = [...dead];
                g.scoringApproved = [];
                g.score = goScore(g);
                return room;
            }
            throw new Error('사석을 표시하거나 계가에 동의해 주세요.');
        }
        if (g.type === 'go' && g.undoRequest) throw new Error('무르기 요청에 먼저 응답해 주세요.');
        if (g.turnId !== actor)
            throw new Error('내 차례에 둘 수 있어요.');
        const move = g.legalMoves.find(m => data.pass === true ? m.pass === true : !m.pass && m.to === data.to && (m.from === undefined || m.from === data.from) && (!m.promotion || m.promotion === (data.promotion ?? 'q')));
        if (!move)
            throw new Error('둘 수 없는 위치예요.');
        const side = g.players.indexOf(actor), other = 1 - side, wasFacing = g.type === 'janggi' && facingKings(g.board);
        if (g.type === 'chess') {
            const chess = this.chess(g);
            chess.move({ from: square(move.from!), to: square(move.to!), ...(move.promotion ? { promotion: move.promotion } : {}) });
            g.moves.push(move);
            this.syncChess(g, chess);
            if (chess.isGameOver())
                this.finish(g, chess.isCheckmate() ? actor : null, chess.isCheckmate() ? '체크메이트' : '무승부');
            else
                g.turnId = g.players[other];
            return room;
        }
        if (g.type === 'go') {
            g.undoRequest = null;
            g.undoState = { board: [...g.board], captures: [...g.captures], passes: g.passes, turnId: g.turnId, positions: [...(g.positions ?? [])] };
        }
        if (g.type === 'go' && !move.pass) {
            const placed = goPlacement(g, move.to!, side)!;
            g.board = placed.board;
            g.captures[side] += placed.captured;
            g.positions!.push(key(g.board));
        }
        if (g.type === 'othello') {
            const flips = othelloFlips(g.board, move.to!, side);
            [move.to!, ...flips].forEach(i => g.board[i] = side ? 'w' : 'b');
        }
        if (g.type === 'janggi' && !move.pass) {
            g.board[move.to!] = g.board[move.from!];
            g.board[move.from!] = '';
        }
        g.moves.push(move);
        g.passes = move.pass ? g.passes + 1 : 0;
        g.turnId = g.players[other];
        if (g.type === 'go' && g.passes >= 2) {
            g.phase = 'scoring';
            g.deadStones = [];
            g.scoringApproved = [];
            g.score = goScore(g);
            g.result = '사석을 표시하고 양쪽 모두 계가에 동의해 주세요.';
        }
        if (g.type === 'janggi') {
            const position = key(g.board) + other;
            g.positions!.push(position);
            if (wasFacing && facingKings(g.board))
                this.finish(g, null, '빅장 수락 · 무승부');
            else if (g.passes >= 2 || g.positions!.filter(p => p === position).length >= 3)
                this.finish(g, null, '반복 또는 양쪽 한 수 쉼 · 무승부');
        }
        this.resetClock(g);
        this.refresh(g);
        if (g.phase === 'playing' && g.type === 'janggi' && g.check && !g.legalMoves.length)
            this.finish(g, actor, '외통 · 승리');
        if (g.phase === 'playing' && g.type === 'othello' && !g.legalMoves.length) {
            g.turnId = actor;
            this.refresh(g);
            if (!g.legalMoves.length) {
                g.score = [g.board.filter(p => p === 'b').length, g.board.filter(p => p === 'w').length];
                this.finish(g, g.score[0] === g.score[1] ? null : g.players[g.score[0] > g.score[1] ? 0 : 1], `대국 종료 · 흑 ${g.score[0]} : 백 ${g.score[1]}`);
            }
        }
        return room;
    }
    resign(room: GameRoom, actor: string, data: {
        id?: unknown;
    }) {
        const g = room.boardGame;
        if (!g || g.id !== data?.id || g.phase === 'finished' || !g.players.includes(actor) || !room.players.includes(actor))
            throw new Error('진행 중인 대국을 확인해 주세요.');
        this.finish(g, g.players.find(p => p !== actor) ?? null, '기권 · 상대 승리');
        return room;
    }
    leave(room: GameRoom, actor: string) {
        const g = room.boardGame;
        if (g && g.phase !== 'finished' && g.players.includes(actor))
            this.finish(g, g.players.find(p => p !== actor) ?? null, '상대방 퇴장 · 부전승');
    }
}
