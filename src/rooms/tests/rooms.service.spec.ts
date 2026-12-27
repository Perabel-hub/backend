import { LocalRoomsService as RoomsService } from '../../testing/local-rooms.service.js';
describe('RoomsService', () => {
    it('creates unique Snowflake room IDs without overwriting existing rooms', () => {
        const service = new RoomsService();
        const first = service.create('first', 'host1', 2);
        const second = service.create('second', 'host2', 2);
        expect(first.roomCode).toMatch(/^[A-Z]{6}$/);
        expect(second.roomCode).not.toBe(first.roomCode);
        expect(first.id).toMatch(/^[1-9]\d{0,18}$/);
        expect(service.findOne(first.roomCode)).toBe(first);
        expect(service.findAll()).toHaveLength(2);
    });
    it('enforces capacity, transfers the host, and deletes an empty room', () => {
        const service = new RoomsService();
        const room = service.create('room', 'host', 2);
        service.join(room.roomCode, 'guest');
        expect(() => service.join(room.roomCode, 'third')).toThrow();
        expect(service.leave(room.roomCode, 'host')?.hostId).toBe('guest');
        expect(service.leave(room.roomCode, 'guest')).toBeNull();
        expect(service.findOne(room.roomCode)).toBeUndefined();
    });
});
