import { randomUUID } from 'node:crypto';
import type { GameRoom } from '../../rooms/room.types.js';
import { isGomokuDoubleThree } from './gomoku-forbidden.js';
import { hasPossibleFive } from './gomoku-draw.js';
export class GomokuEngine {
    start(room: GameRoom) {
        room.gomoku = {
            forbidDoubleThree: room.gomokuForbidDoubleThree ?? true,
            startedAt: Date.now(),
            finishedAt: null,
            pausedAt: null,
            pausedDurationMs: 0,
            allowUndo: room.gomokuAllowUndo ?? false,
            undoRequest: null,
            drawRequest: null,
            size: room.boardSize ?? 15,
            turnSeconds: room.gomokuTurnSeconds ?? 60,
            endsAt: room.gomokuTurnSeconds === 0
                ? 0
                : Date.now() + (room.gomokuTurnSeconds ?? 60) * 1000,
            id: randomUUID(),
            phase: 'playing',
            players: [...room.players],
            board: Array((room.boardSize ?? 15) ** 2).fill(0),
            moves: [],
            turnId: room.players[0],
            winnerId: null,
            winningCells: [],
            result: '',
        };
    }
    move(room: GameRoom, actor: string, data: {
        id?: unknown;
        x?: unknown;
        y?: unknown;
        moveNumber?: unknown;
    }) {
        const g = room.gomoku;
        if (room.gameType !== 'gomoku' ||
            room.status !== 'playing' ||
            !g ||
            g.phase !== 'playing' ||
            data?.id !== g.id)
            throw new Error('진행 중인 대국을 확인해 주세요.');
        if (g.turnId !== actor || !room.players.includes(actor))
            throw new Error('내 차례에만 돌을 놓을 수 있어요.');
        if (g.endsAt && Date.now() >= g.endsAt)
            return this.advance(room);
        if (data.moveNumber !== g.moves.length)
            throw new Error('최신 대국 상태를 확인해 주세요.');
        if (g.drawRequest) throw new Error('무승부 요청을 먼저 처리해 주세요.');
        const size = g.size ?? 15;
        const { x, y } = data;
        if (!Number.isInteger(x) ||
            !Number.isInteger(y) ||
            Number(x) < 0 ||
            Number(x) >= size ||
            Number(y) < 0 ||
            Number(y) >= size)
            throw new Error('판 안의 교차점을 선택해 주세요.');
        const col = Number(x), row = Number(y), index = row * size + col;
        if (g.board[index])
            throw new Error('이미 돌이 놓인 자리예요.');
        const stone = g.players.indexOf(actor) === 0 ? 1 : 2;
        if ((g.forbidDoubleThree ?? true) && isGomokuDoubleThree(g.board, size, col, row, stone))
            throw new Error('3·3 금수 자리에는 돌을 놓을 수 없어요.');
        g.undoRequest = null;
        g.drawRequest = null;
        g.board[index] = stone;
        g.moves.push({ x: col, y: row, stone });
        for (const [dx, dy] of [
            [1, 0],
            [0, 1],
            [1, 1],
            [1, -1],
        ]) {
            const cells = [index];
            for (const sign of [-1, 1]) {
                for (let step = 1; step < size; step++) {
                    const cx = col + dx * step * sign, cy = row + dy * step * sign;
                    if (cx < 0 ||
                        cx >= size ||
                        cy < 0 ||
                        cy >= size ||
                        g.board[cy * size + cx] !== stone)
                        break;
                    cells.push(cy * size + cx);
                }
            }
            if (cells.length >= 5) {
                g.endsAt = 0;
                g.phase = 'finished';
                g.finishedAt = Date.now();
                g.undoRequest = null;
                g.drawRequest = null;
                g.winnerId = actor;
                g.winningCells = cells;
                g.result = `${stone === 1 ? '흑' : '백'} 승리 · 오목 완성`;
                g.turnId = '';
                return room;
            }
        }
        const full = g.moves.length === size * size;
        if (full || !hasPossibleFive(g.board, size)) {
            g.endsAt = 0;
            g.phase = 'finished';
            g.finishedAt = Date.now();
            g.undoRequest = null;
            g.drawRequest = null;
            g.winnerId = null;
            g.winningCells = [];
            g.result = full ? '무승부 · 판이 가득 찼어요' : '무승부 · 양쪽 모두 오목을 완성할 수 없어요';
            g.turnId = '';
        }
        else {
            g.turnId = g.players[stone === 1 ? 1 : 0];
            g.endsAt =
                g.turnSeconds === 0 ? 0 : Date.now() + (g.turnSeconds ?? 60) * 1000;
        }
        return room;
    }
    resign(room: GameRoom, actor: string, data: {
        id?: unknown;
    }) {
        const g = this.activePlayer(room, actor, data?.id);
        if (!Object.keys(room.disconnected ?? {}).length &&
            g.endsAt &&
            Date.now() >= g.endsAt)
            return this.advance(room);
        g.phase = 'finished';
        g.finishedAt = Date.now();
        g.winnerId = g.players.find((id) => id !== actor)!;
        g.turnId = '';
        g.endsAt = 0;
        g.undoRequest = null;
        g.drawRequest = null;
        g.result = `${g.players.indexOf(actor) === 0 ? '흑' : '백'} 포기 · ${g.players.indexOf(actor) === 0 ? '백' : '흑'} 승리`;
        return room;
    }
    private activePlayer(room: GameRoom, actor: string, id: unknown) {
        const g = room.gomoku;
        if (room.gameType !== 'gomoku' ||
            room.status !== 'playing' ||
            !g ||
            g.phase !== 'playing' ||
            g.id !== id ||
            !g.players.includes(actor))
            throw new Error('진행 중인 대국의 참가자만 사용할 수 있어요.');
        return g;
    }
    undo(room: GameRoom, actor: string, data: {
        id?: unknown;
        moveNumber?: unknown;
        action?: unknown;
    }) {
        const g = this.activePlayer(room, actor, data?.id);
        if (g.drawRequest) throw new Error('무승부 요청을 먼저 처리해 주세요.');
        if (!g.allowUndo)
            throw new Error('무르기를 허용하지 않은 대국이에요.');
        if (g.endsAt && Date.now() >= g.endsAt)
            return this.advance(room);
        if (data.moveNumber !== g.moves.length)
            throw new Error('최신 대국 상태를 확인해 주세요.');
        if (data.action === 'request') {
            if (g.undoRequest)
                throw new Error('이미 무르기 요청을 확인하고 있어요.');
            if (!g.moves.some((m) => m.stone === g.players.indexOf(actor) + 1))
                throw new Error('아직 둔 돌이 없어요.');
            g.undoRequest = { playerId: actor, moveNumber: g.moves.length };
        }
        else if (data.action === 'accept' || data.action === 'reject') {
            const request = g.undoRequest;
            if (!request ||
                request.playerId === actor ||
                request.moveNumber !== g.moves.length)
                throw new Error('상대의 유효한 무르기 요청이 없어요.');
            if (data.action === 'accept') {
                const from = g.moves.findLastIndex((m) => m.stone === g.players.indexOf(request.playerId) + 1);
                const removed = g.moves.splice(from);
                for (const move of removed)
                    g.board[move.y * (g.size ?? 15) + move.x] = 0;
                g.turnId = request.playerId;
                g.winningCells = [];
                g.winnerId = null;
                g.result = '';
                g.endsAt =
                    g.turnSeconds === 0 ? 0 : Date.now() + (g.turnSeconds ?? 60) * 1000;
                // Invalidate queued commands from the board before the takeback.
                g.id = randomUUID();
            }
            g.undoRequest = null;
            g.drawRequest = null;
        }
        else
            throw new Error('무르기 요청을 확인해 주세요.');
        return room;
    }
    draw(room: GameRoom, actor: string, data: { id?: unknown; moveNumber?: unknown; action?: unknown; requestId?: unknown }) {
      const g = this.activePlayer(room, actor, data?.id);
      if (Object.keys(room.disconnected ?? {}).length) throw new Error('재접속을 기다려 주세요.');
      if (g.endsAt && Date.now() >= g.endsAt) return this.advance(room);
      if (data.moveNumber !== g.moves.length) throw new Error('최신 대국 상태를 확인해 주세요.');
      if (data.action === 'request') {
        if (g.drawRequest || g.undoRequest) throw new Error('이미 진행 중인 요청이 있어요.');
        g.drawRequest = { id: randomUUID(), playerId: actor, moveNumber: g.moves.length };
      } else if (data.action === 'accept' || data.action === 'reject') {
        const request = g.drawRequest;
        if (!request || request.playerId === actor || request.id !== data.requestId || request.moveNumber !== g.moves.length)
          throw new Error('유효한 무승부 요청이 없어요.');
        g.drawRequest = null;
        if (data.action === 'accept') {
          g.phase = 'finished';
          g.finishedAt = Date.now();
          g.winnerId = null;
          g.winningCells = [];
          g.turnId = '';
          g.endsAt = 0;
          g.undoRequest = null;
          g.result = '무승부 · 상호 합의';
        }
      } else throw new Error('무승부 요청을 확인해 주세요.');
      return room;
    }
    advance(room: GameRoom) {
        const g = room.gomoku;
        if (!g || g.phase !== 'playing' || !g.endsAt || Date.now() < g.endsAt)
            return room;
        const loser = g.turnId;
        g.phase = 'finished';
        g.finishedAt = Date.now();
        g.undoRequest = null;
        g.drawRequest = null;
        g.winnerId = g.players.find((id) => id !== loser) ?? null;
        g.result = `${g.players[0] === loser ? '흑' : '백'} 시간 초과 · ${g.players[0] === loser ? '백' : '흑'} 승리`;
        g.turnId = '';
        g.endsAt = 0;
        return room;
    }
    leave(room: GameRoom, actor: string) {
        const g = room.gomoku;
        if (!g || g.phase !== 'playing' || !g.players.includes(actor))
            return;
        g.phase = 'finished';
        g.finishedAt = Date.now();
        g.undoRequest = null;
        g.drawRequest = null;
        g.endsAt = 0;
        g.winnerId = g.players.find((id) => id !== actor) ?? null;
        g.turnId = '';
        g.result = '상대 퇴장으로 기권승';
    }
}
