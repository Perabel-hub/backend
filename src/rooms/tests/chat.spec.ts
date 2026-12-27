import { LocalRoomsService as RoomsService } from '../../testing/local-rooms.service.js';
import { RoomsGateway } from '../rooms.gateway.js';
import type { Socket, Server } from 'socket.io';
describe('waiting room chat', () => {
    it('allows gomoku participants to chat during a game without changing its turn', () => {
        const service = new RoomsService();
        const room = service.create('match', 'host', 2, 'gomoku');
        service.join(room.roomCode, 'guest');
        service.start(room.roomCode, 'host');
        const turn = room.gomoku!.turnId;
        service.chat(room.roomCode, 'host', 'hello', 'during-game-1');
        service.chat(room.roomCode, 'guest', 'hello', 'during-game-2');
        expect(room.chat).toHaveLength(2);
        expect(room.gomoku!.turnId).toBe(turn);
    });
    it('echoes client message IDs and deduplicates repeated sends per player', () => {
        const service = new RoomsService();
        const room = service.create('chat', 'host', 3);
        service.join(room.roomCode, 'guest');
        const first = service.chat(room.roomCode, 'host', ' hello ', 'message-1');
        const duplicate = service.chat(room.roomCode, 'host', 'hello', 'message-1');
        expect(first.message.clientMessageId).toBe('message-1');
        expect(duplicate.message.id).toBe(first.message.id);
        expect(room.chat).toHaveLength(1);
        expect(() => service.chat(room.roomCode, 'host', 'different', 'message-1')).toThrow();
        service.chat(room.roomCode, 'guest', 'hello', 'message-1');
        expect(room.chat).toHaveLength(2);
        for (const id of ['', 'x'.repeat(81), 123, 'invalid id'])
            expect(() => service.chat(room.roomCode, 'host', 'hello', id)).toThrow();
    });
    it('acknowledges the same canonical message and server time that it broadcasts', () => {
        const service = new RoomsService();
        const room = service.create('chat', 'host', 3);
        const gateway = new RoomsGateway(service, null!, null!);
        const emit = vi.fn();
        gateway.server = { to: () => ({ emit }) } as unknown as Server;
        const client = { id: 'host', data: { roomCode: room.roomCode } } as unknown as Socket;
        const result = gateway.chat(client, { text: 'hello', clientMessageId: 'message-1' });
        expect(result).toMatchObject({ success: true, roomCode: room.roomCode, message: { clientMessageId: 'message-1', sentAt: expect.any(Number) } });
        expect(emit).toHaveBeenCalledWith('room:chat', { roomCode: room.roomCode, message: room.chat[0] });
    });
    it('validates membership, and message length without exposing chat in the lobby', () => {
        const s = new RoomsService(), r = s.create("chat", "host", 3), c = r.roomCode;
        s.join(c, "guest");
        s.join(c, "watcher");
        expect(() => s.chat(c, "outsider", "hello")).toThrow();
        for (const text of ["", " ".repeat(3), "x".repeat(201), null, "a\nb"])
            expect(() => s.chat(c, "host", text)).toThrow();
        const result = s.chat(c, "watcher", " hello ");
        expect(result.message.text).toBe("hello");
        expect(s.view(r, "guest").chat).toHaveLength(1);
        expect(s.view(r, undefined, true).chat).toBeUndefined();
        for (let i = 0; i < 105; i++)
            s.chat(c, "host", String(i));
        expect(r.chat).toHaveLength(100);
        expect(r.chat[0].text).toBe("5");
        s.start(c, "host");
        expect(s.chat(c, "guest", "hello").message.text).toBe("hello");
    });
});
describe("gomoku game chat", () => {
    it("allows players and spectators to chat during a match without changing game state", () => {
        const s = new RoomsService();
        const room = s.create("gomoku", "black", 4, "gomoku");
        const code = room.roomCode;
        s.join(code, "white");
        s.start(code, "black");
        s.join(code, "watcher");
        const game = structuredClone(room.gomoku);
        expect(s.chat(code, "black", "잘 부탁해요").message.text).toBe("잘 부탁해요");
        expect(s.chat(code, "white", "네!").message.playerId).toBe("white");
        expect(s.chat(code, "watcher", "좋은 대국이네요").message.playerId).toBe("watcher");
        expect(s.view(room, "watcher").chat).toHaveLength(3);
        expect(s.view(room, undefined, true)).not.toHaveProperty("chat");
        expect(room.gomoku).toEqual(game);
        expect(() => s.chat(code, "outsider", "hello")).toThrow("입장");
        for (const text of ["", "x".repeat(201), "a\nb", null])
            expect(() => s.chat(code, "watcher", text)).toThrow();
        s.gomokuResign(code, "white", { id: room.gomoku!.id });
        expect(s.chat(code, "watcher", "수고하셨습니다").message.text).toBe("수고하셨습니다");
    });
});
