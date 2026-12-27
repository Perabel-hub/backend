import { isBoardGame } from '../games/catalog.js';
import type { GameRequest, GameTransport } from '../messaging/game-transport.js';
import * as roster from '../rooms/room-members.js';
import type { GameRoom } from '../rooms/room.types.js';
import { RoomsService } from '../rooms/rooms.service.js';
import { BoardEngine } from './engines/board.engine.js';
import { GomokuEngine } from './engines/gomoku.engine.js';

/**
 * Test double for the NATS game workers. Production rules live in the perabel-* repositories;
 * this folder is excluded from the production build (tsconfig.build.json).
 */
export class LocalRoomsService extends RoomsService {
    private readonly boardEngine = new BoardEngine();
    private readonly gomokuEngine = new GomokuEngine();

    constructor(transport?: Pick<GameTransport, 'request'>) {
        super((transport ?? { request: async (request: GameRequest) => this.executeSnapshot(request) }) as GameTransport);
    }

    executeSnapshot(request: GameRequest): GameRoom {
        const room = structuredClone(request.room);
        const service = new LocalRoomsService();
        service.rooms.set(room.roomCode, room);
        const { operation, actor } = request;
        const data = request.data as never;
        switch (operation) {
            case 'start': return service.start(room.roomCode, actor);
            case 'gomokuMove': return service.gomokuMove(room.roomCode, actor, data);
            case 'gomokuResign': return service.gomokuResign(room.roomCode, actor, data);
            case 'gomokuUndo': return service.gomokuUndo(room.roomCode, actor, data);
            case 'gomokuDraw': return service.gomokuDraw(room.roomCode, actor, data);
            case 'boardMove': return service.boardEngine.move(room, actor, data);
            case 'boardResign': return service.boardEngine.resign(room, actor, data);
            case 'advance': return service.advance(room);
            default: throw new Error('지원하지 않는 게임 명령입니다.');
        }
    }

    start(code: string, actor: string) {
        const room = this.member(code, actor);
        if (room.hostId !== actor || room.status !== 'watting')
            throw new Error('대기방의 방장만 시작할 수 있어요.');
        if (room.players.length < 2)
            throw new Error('참가자 2명 이상이 필요해요.');
        roster.assertConnected(room);
        room.returnedIds = [];
        room.status = 'playing';
        if (isBoardGame(room.gameType)) this.boardEngine.start(room);
        else this.gomokuEngine.start(room);
        return room;
    }

    gomokuMove(code: string, actor: string, data: Parameters<GomokuEngine['move']>[2]) {
        return this.gomokuEngine.move(this.connectedRoom(code, actor), actor, data);
    }

    gomokuResign(code: string, actor: string, data: { id?: unknown }) {
        return this.gomokuEngine.resign(this.member(code, actor), actor, data);
    }

    gomokuUndo(code: string, actor: string, data: Parameters<GomokuEngine['undo']>[2]) {
        return this.gomokuEngine.undo(this.connectedRoom(code, actor), actor, data);
    }

    gomokuDraw(code: string, actor: string, data: Parameters<GomokuEngine['draw']>[2]) {
        return this.gomokuEngine.draw(this.connectedRoom(code, actor), actor, data);
    }

    private advance(room: GameRoom) {
        if (Object.keys(room.disconnected ?? {}).length) return room;
        return room.gameType === 'gomoku' ? this.gomokuEngine.advance(room) : this.boardEngine.advance(room);
    }

    private connectedRoom(code: string, actor: string) {
        const room = this.member(code, actor);
        roster.assertConnected(room);
        return room;
    }
}
