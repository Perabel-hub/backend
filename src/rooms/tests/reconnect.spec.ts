import { RoomsGateway } from '../rooms.gateway.js';
import { LocalRoomsService as RoomsService } from '../../testing/local-rooms.service.js';
import type { Socket, Server } from 'socket.io';
describe('gateway disconnect grace period', () => {
    afterEach(() => vi.useRealTimers());
    it('keeps an unfinished match for 59 seconds and forfeits exactly at one minute', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        const service = new RoomsService(), room = service.create('match', 'a', 4, 'gomoku');
        service.join(room.roomCode, 'b');
        service.start(room.roomCode, 'a');
        const gateway = new RoomsGateway(service, null!, null!);
        gateway.server = { to: () => ({ emit: vi.fn() }) } as unknown as Server;
        const socket = {
            id: 'a',
            data: { userId: 'account-a', roomCode: room.roomCode },
            connected: false,
            leave: async () => { },
            join: async () => { },
        } as unknown as Socket;
        await gateway.handleDisconnect(socket);
        expect(room.gomoku!.phase).toBe('playing');
        expect(room.disconnected!.a).toBe(61000);
        vi.advanceTimersByTime(59999);
        expect(room.gomoku!.phase).toBe('playing');
        vi.advanceTimersByTime(1);
        expect(room.gomoku!.phase).toBe('finished');
        expect(room.gomoku!.winnerId).toBe('b');
        expect(room.hostId).toBe('b');
        expect(room.players).toEqual(['b']);
        gateway.onModuleDestroy();
    });
    it('reserves a waiting-room host for one minute and releases expired membership', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        const service = new RoomsService(), room = service.create('waiting', 'a', 4, 'gomoku');
        service.join(room.roomCode, 'b');
        const gateway = new RoomsGateway(service, null!, null!);
        gateway.server = { to: () => ({ emit: vi.fn() }) } as unknown as Server;
        await gateway.handleDisconnect({ id: 'a', data: { userId: 'account-a', roomCode: room.roomCode }, connected: false, leave: async () => { } } as unknown as Socket);
        expect(room.players).toEqual(['a', 'b']);
        expect(room.hostId).toBe('a');
        vi.advanceTimersByTime(59999);
        expect(room.players).toEqual(['a', 'b']);
        vi.advanceTimersByTime(1);
        expect(room.players).toEqual(['b']);
        expect(room.hostId).toBe('b');
        gateway.onModuleDestroy();
    });
    it('restores waiting-room spectators without changing their role', () => {
        const service = new RoomsService(), room = service.create('waiting', 'a', 4, 'gomoku');
        service.join(room.roomCode, 'b');
        service.join(room.roomCode, 'watcher');
        expect(service.suspend(room.roomCode, 'watcher')).toBe(room);
        service.resume(room.roomCode, 'watcher', 'new-watcher');
        expect(room.spectatorIds).toEqual(['new-watcher']);
        expect(room.players).toEqual(['a', 'b']);
        expect(room.disconnected).toEqual({});
    });
    it('removes an offline spectator immediately without pausing the match', async () => {
        const service = new RoomsService(), room = service.create('match', 'a', 4, 'gomoku');
        service.join(room.roomCode, 'b');
        service.join(room.roomCode, 'watcher');
        service.start(room.roomCode, 'a');
        const gateway = new RoomsGateway(service, null!, null!);
        gateway.server = { to: () => ({ emit: vi.fn() }) } as unknown as Server;
        await gateway.handleDisconnect({
            id: 'watcher',
            data: { userId: 'watcher-account', roomCode: room.roomCode },
            connected: false,
            leave: async () => { },
            join: async () => { },
        } as unknown as Socket);
        expect(room.spectatorIds).toEqual([]);
        expect(room.disconnected).toEqual({});
        expect(room.gomoku!.phase).toBe('playing');
        gateway.onModuleDestroy();
    });
});
