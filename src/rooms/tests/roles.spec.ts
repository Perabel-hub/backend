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
    it('lets the host exchange any two members in one step', () => {
        const s = new RoomsService(), r = s.create('room', 'a', 10), c = r.roomCode;
        for (const id of ['b', 'watcher', 'other']) s.join(c, id);
        s.swapMembers(c, 'a', ['b', 'watcher']);
        expect(r.gomokuSeats).toEqual(['a', 'watcher']);
        expect(r.players).toEqual(['a', 'watcher']);
        expect(r.spectatorIds).toEqual(['b', 'other']);
        s.swapMembers(c, 'a', ['other', 'a']);
        expect(r.players).toEqual(['other', 'watcher']);
        expect(r.spectatorIds).toEqual(['b', 'a']);
        s.swapMembers(c, 'a', ['other', 'watcher']);
        expect(r.gomokuSeats).toEqual(['watcher', 'other']);
        expect(() => s.swapMembers(c, 'b', ['b', 'watcher'])).toThrow('방장');
        for (const ids of [['a', 'a'], ['a'], ['a', 'outsider'], 'ab', undefined])
            expect(() => s.swapMembers(c, 'a', ids)).toThrow();
        s.start(c, 'a');
        expect(() => s.swapMembers(c, 'a', ['b', 'watcher'])).toThrow('대기방');
    });
    it('starts without a spectator who is away, but never without a player', async () => {
        const s = new RoomsService(), r = s.create('room', 'a', 10), c = r.roomCode;
        for (const id of ['b', 'watcher', 'other']) s.join(c, id);
        s.suspend(c, 'watcher');
        s.suspend(c, 'b');
        await expect(s.gameCommand(c, 'a', 'start')).rejects.toThrow();
        // A start that fails sends nobody away.
        expect(r.spectatorIds).toEqual(['watcher', 'other']);
        expect(r.disconnected).toHaveProperty('watcher');
        s.resume(c, 'b', 'new-b');
        await expect(s.gameCommand(c, 'new-b', 'start')).rejects.toThrow();
        expect(r.spectatorIds).toEqual(['watcher', 'other']);
        await s.gameCommand(c, 'a', 'start', { together: true });
        expect(r.status).toBe('playing');
        expect(r.spectatorIds).toEqual(['other']);
        expect(r.disconnected).toEqual({});
        expect(r.loading!.playerIds).toEqual(['a', 'new-b']);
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
