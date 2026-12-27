import { LocalRoomsService as RoomsService } from '../../testing/local-rooms.service.js';
describe('duel room roles and host controls', () => {
    it('caps players at two and lets the host exchange players and spectators', () => {
        const s = new RoomsService(), r = s.create('room', 'a', 10), c = r.roomCode;
        for (const id of ['b', 'watcher'])
            s.join(c, id);
        expect(r.players).toHaveLength(2);
        expect(r.spectatorIds).toEqual(['watcher']);
        expect(() => s.changeRole(c, 'b', 'spectator', 'a')).toThrow('방장');
        expect(() => s.changeRole(c, 'a', 'player', 'watcher')).toThrow('가득');
        s.changeRole(c, 'a', 'spectator', 'b');
        s.changeRole(c, 'a', 'player', 'watcher');
        expect(r.players).toContain('watcher');
        expect(r.spectatorIds).toEqual(['b']);
        expect(() => s.changeRole(c, 'a', 'player', 'outsider')).toThrow();
        s.start(c, 'a');
        expect(r.gomoku?.players).toEqual(r.players);
        expect(() => s.changeRole(c, 'a', 'spectator', 'watcher')).toThrow('대기방');
        s.join(c, 'newcomer');
        expect(r.spectatorIds).toContain('newcomer');
        expect(r.gomoku?.players).not.toContain('newcomer');
    });
    it('keeps spectator-only rooms and transfers authority to a spectator', () => {
        const s = new RoomsService(), r = s.create('room', 'a', 3), c = r.roomCode;
        s.join(c, 'b');
        s.changeRole(c, 'a', 'spectator');
        s.changeRole(c, 'b', 'spectator');
        expect(() => s.start(c, 'a')).toThrow();
        expect(() => s.transferHost(c, 'b', 'a')).toThrow();
        expect(() => s.hostTarget(c, 'a', 'a')).toThrow();
        s.transferHost(c, 'a', 'b');
        expect(r.hostId).toBe('b');
        s.leave(c, 'b');
        expect(r.hostId).toBe('a');
        expect(s.findOne(c)).toBe(r);
        s.leave(c, 'a');
        expect(s.findOne(c)).toBeUndefined();
    });
    it('rejects observer moves and finishes on player departure', () => {
        const s = new RoomsService(), r = s.create('room', 'a', 3), c = r.roomCode;
        s.join(c, 'b');
        s.join(c, 'watcher');
        s.start(c, 'a');
        expect(() => s.gomokuMove(c, 'watcher', { id: r.gomoku!.id, x: 7, y: 7, moveNumber: 0 })).toThrow();
        s.leave(c, 'a');
        expect(r.hostId).toBe('b');
        expect(r.gomoku!.phase).toBe('finished');
        expect(r.gomoku!.winnerId).toBe('b');
    });
});
