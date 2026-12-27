import { LocalRoomsService as RoomsService } from '../../testing/local-rooms.service.js';
describe('gomoku play duration', () => {
    afterEach(() => vi.useRealTimers());
    it('publishes pause timestamps and accumulates pauses independently of reconnect grace', () => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        const service = new RoomsService();
        const room = service.create('duration', 'a', 2, 'gomoku');
        service.join(room.roomCode, 'b');
        service.start(room.roomCode, 'a');
        expect(room.gomoku!.startedAt).toBe(1000);
        vi.setSystemTime(11000);
        service.suspend(room.roomCode, 'b', 31000);
        expect(room.gomoku!.pausedAt).toBe(11000);
        vi.setSystemTime(21000);
        service.resume(room.roomCode, 'b', 'new-b');
        expect(room.gomoku!.pausedAt).toBeNull();
        expect(room.gomoku!.pausedDurationMs).toBe(10000);
        expect(room.gomoku!.endsAt).toBe(71000);
        vi.setSystemTime(26000);
        service.gomokuResign(room.roomCode, 'a', { id: room.gomoku!.id });
        expect(room.gomoku!.finishedAt).toBe(26000);
        expect(room.gomoku!.finishedAt! - room.gomoku!.startedAt! - room.gomoku!.pausedDurationMs!).toBe(15000);
    });
});
