import type { Server, Socket } from 'socket.io';
import { LocalRoomsService as RoomsService } from '../../testing/local-rooms.service.js';
import { RoomsGateway } from '../rooms.gateway.js';

const MINUTE = 60_000;

describe('rooms without input', () => {
    let service: RoomsService, gateway: RoomsGateway;
    const sockets = new Map<string, Socket>();

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        sockets.clear();
        service = new RoomsService();
        gateway = new RoomsGateway(service, { verify: async () => ({ expiresAt: Infinity }) } as never, { socket() {} } as never);
        const server = { use() {}, emit() {}, to: () => ({ emit() {} }), sockets: { sockets } } as unknown as Server;
        gateway.server = server;
        gateway.afterInit(server);
    });
    afterEach(() => {
        gateway.onModuleDestroy();
        vi.useRealTimers();
    });

    /** Connects a member and returns how their page sends an event, through the same checks as a real packet. */
    function connect(id: string, roomCode: string) {
        const checks: ((packet: unknown[], next: () => void) => void)[] = [], emitted: unknown[][] = [];
        const client = {
            id, connected: true, data: { userId: `account-${id}`, roomCode, expiresAt: Infinity }, handshake: { auth: { token: id }, query: {} },
            use: (check: typeof checks[number]) => checks.push(check), join: vi.fn(), leave: vi.fn(),
            emit: (...event: unknown[]) => emitted.push(event), disconnect() {},
        } as unknown as Socket;
        sockets.set(id, client);
        gateway.handleConnection(client);
        const send = async (event: string) => { for (const check of checks) await new Promise<void>(next => { check([event], next); }); };
        return { client, emitted, send };
    }

    it('closes a waiting room after 30 minutes and tells its members', async () => {
        const { roomCode } = service.create('waiting', 'a', 4, 'gomoku');
        const a = connect('a', roomCode);
        await vi.advanceTimersByTimeAsync(30 * MINUTE - 1);
        expect(service.findOne(roomCode)).toBeDefined();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(service.findOne(roomCode)).toBeUndefined();
        expect(a.emitted).toContainEqual(['room:idle-closed', { roomCode }]);
        expect(a.client.data.roomCode).toBeUndefined();
        expect(a.client.join).toHaveBeenCalledWith('lobby');
    });

    it('closes a running match too, and input of any member keeps a room open', async () => {
        const room = service.create('match', 'a', 4, 'gomoku'), { roomCode } = room;
        service.join(roomCode, 'b');
        service.join(roomCode, 'watcher');
        service.start(roomCode, 'a');
        const watcher = connect('watcher', roomCode);
        await vi.advanceTimersByTimeAsync(20 * MINUTE);
        await watcher.send('room:chat');
        await vi.advanceTimersByTimeAsync(29 * MINUTE);
        expect(service.findOne(roomCode)).toBe(room);
        expect(room.status).toBe('playing');
        await vi.advanceTimersByTimeAsync(MINUTE + 10_000);
        expect(service.findOne(roomCode)).toBeUndefined();
    });

    it('does not count what pages send by themselves', async () => {
        const { roomCode } = service.create('waiting', 'a', 4, 'gomoku');
        const a = connect('a', roomCode);
        await vi.advanceTimersByTimeAsync(20 * MINUTE);
        for (const event of ['auth:refresh', 'room:recover', 'room:list', 'room:profile', 'game:loaded']) await a.send(event);
        await vi.advanceTimersByTimeAsync(10 * MINUTE + 10_000);
        expect(service.findOne(roomCode)).toBeUndefined();
    });

    it('counts somebody who enters, and does not count the moves of bots', async () => {
        const room = service.create('bots', 'a', 4, 'gomoku'), { roomCode } = room;
        await vi.advanceTimersByTimeAsync(20 * MINUTE);
        service.join(roomCode, 'b');
        await vi.advanceTimersByTimeAsync(20 * MINUTE);
        expect(service.findOne(roomCode)).toBe(room);
        service.leave(roomCode, 'b');
        service.addBots(roomCode, 'a', true);
        await service.gameCommand(roomCode, 'a', 'start');
        const bot = room.players.find(id => id !== 'a')!;
        const mover = room.gomoku!.turnId;
        await service.gameCommand(roomCode, mover, 'gomokuMove', { id: room.gomoku!.id, moveNumber: 0, x: 7, y: 7 });
        if (mover !== bot) await service.gameCommand(roomCode, bot, 'gomokuMove', { id: room.gomoku!.id, moveNumber: 1, x: 8, y: 8 });
        await vi.advanceTimersByTimeAsync(10 * MINUTE + 10_000);
        expect(service.findOne(roomCode)).toBeUndefined();
    });
});
