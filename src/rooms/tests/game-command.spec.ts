import { RoomsService } from '../rooms.service.js';
import type { GameTransport, GameRequest } from '../../messaging/game-transport.js';
describe('NATS snapshot transactions', () => {
    afterEach(() => vi.unstubAllEnvs());
    function setup() {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('GAME_TRANSPORT', 'nats');
        let resolve!: (value: ReturnType<RoomsService['create']>) => void;
        const transport = { request: vi.fn((request: GameRequest) => new Promise<ReturnType<RoomsService['create']>>(done => { resolve = done; })) };
        const service = new RoomsService(transport as unknown as GameTransport), room = service.create('room', 'a', 8, 'othello');
        service.join(room.roomCode, 'b');
        return { service, room, transport, complete: () => resolve(new RoomsService().executeSnapshot(transport.request.mock.calls[0][0])) };
    }
    it('commits a worker response without overwriting concurrent chat or profile changes', async () => {
        const { service, room, transport, complete } = setup();
        const operation = service.gameCommand(room.roomCode, 'a', 'start');
        service.chat(room.roomCode, 'a', 'hello');
        service.updateMemberProfile(room.roomCode, 'a', { name: 'Alice', photo: '' });
        expect(transport.request.mock.calls[0][0].room.chat).toEqual([]);
        await expect(service.gameCommand(room.roomCode, 'a', 'start')).rejects.toThrow();
        complete();
        await operation;
        expect(room.boardGame!.phase).toBe('playing');
        expect(room.chat[0].text).toBe('hello');
        expect(room.memberProfiles!.a.name).toBe('Alice');
    });
    it('rejects replies after a player leaves and does not resurrect a removed member', async () => {
        const { service, room, complete } = setup();
        const operation = service.gameCommand(room.roomCode, 'a', 'start');
        service.leave(room.roomCode, 'b');
        complete();
        await expect(operation).rejects.toThrow();
        expect(room.status).toBe('watting');
        expect(room.players).toEqual(['a']);
        expect(room.boardGame).toBeUndefined();
    });
    it('keeps the authoritative state unchanged when the worker is unavailable', async () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('GAME_TRANSPORT', 'nats');
        const service = new RoomsService({ request: async () => { throw new Error('Unavailable'); } } as unknown as GameTransport), room = service.create('room', 'a', 4, 'othello');
        service.join(room.roomCode, 'b');
        await expect(service.gameCommand(room.roomCode, 'a', 'start')).rejects.toThrow('Unavailable');
        expect(room.status).toBe('watting');
        expect(room.boardGame).toBeUndefined();
    });
});
