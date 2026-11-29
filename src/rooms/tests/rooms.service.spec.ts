import { randomInt } from 'node:crypto';
import { RoomsService } from '../rooms.service.js';
vi.mock('node:crypto', async (importOriginal) => ({
    ...(await importOriginal<typeof import('node:crypto')>()),
    randomInt: vi.fn(),
}));
describe('RoomsService', () => {
    beforeEach(() => {
        vi.mocked(randomInt as (max: number) => number)
            .mockReset()
            .mockReturnValue(0);
    });
    it('retries a colliding code without overwriting the existing room', () => {
        const service = new RoomsService();
        const first = service.create('first', 'host1', 2);
        const random = vi.mocked(randomInt as (max: number) => number);
        random.mockReset();
        for (let i = 0; i < 6; i++)
            random.mockReturnValueOnce(0);
        random.mockReturnValue(1);
        const second = service.create('second', 'host2', 2);
        expect(first.roomCode).toBe('AAAAAA');
        expect(second.roomCode).toBe('BBBBBB');
        expect(service.findOne(first.roomCode)).toBe(first);
        expect(service.findAll()).toHaveLength(2);
    });
    it('stops repeated collisions without changing existing rooms', () => {
        const service = new RoomsService();
        const first = service.create('first', 'host1', 2);
        expect(() => service.create('second', 'host2', 2)).toThrow('unique room code');
        expect(service.findAll()).toEqual([first]);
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
