import { RoomsService } from '../../rooms/rooms.service.js';
describe('gomoku waiting-room seats', () => {
    function setup() {
        const service = new RoomsService(), room = service.create('seats', 'a', 4, 'gomoku');
        service.join(room.roomCode, 'b');
        service.join(room.roomCode, 'watcher');
        return { service, room, code: room.roomCode };
    }
    it('swaps both ways and starts with seat 1 playing black', () => {
        const { service, room, code } = setup();
        service.changeSeat(code, 'a', 2);
        expect(room.players).toEqual(['b', 'a']);
        expect(() => service.changeSeat(code, 'b', 2)).toThrow('방장');
        service.changeSeat(code, 'a', 1);
        expect(room.players).toEqual(['a', 'b']);
        service.changeSeat(code, 'a', 2);
        service.start(code, 'a');
        expect(room.gomoku!.turnId).toBe('b');
        service.gomokuMove(code, 'b', {
            id: room.gomoku!.id,
            moveNumber: 0,
            x: 7,
            y: 7,
        });
        expect(room.gomoku!.moves[0].stone).toBe(1);
        service.gomokuMove(code, 'a', {
            id: room.gomoku!.id,
            moveNumber: 1,
            x: 8,
            y: 7,
        });
        expect(room.gomoku!.moves[1].stone).toBe(2);
        expect(() => service.changeSeat(code, 'a', 1)).toThrow('대기방');
    });
    it('allows the host to move players, rejects spectators, outsiders and invalid seats', () => {
        const { service, room, code } = setup();
        expect(() => service.changeSeat(code, 'watcher', 1, 'b')).toThrow();
        expect(() => service.changeSeat(code, 'watcher', 1)).toThrow();
        expect(() => service.changeSeat(code, 'b', 2, 'a')).toThrow();
        expect(() => service.changeSeat(code, 'outsider', 1)).toThrow();
        for (const seat of [0, 3, '1', null])
            expect(() => service.changeSeat(code, 'a', seat)).toThrow();
        service.changeSeat(code, 'a', 1, 'b');
        expect(room.players).toEqual(['b', 'a']);
        expect(room.spectatorIds).toEqual(['watcher']);
        service.changeSeat(code, 'a', 1, 'b');
        expect(room.players).toEqual(['b', 'a']);
    });
    it('blocks swaps during reconnects and in other games', () => {
        const { service, room, code } = setup();
        service.suspend(code, 'b');
        expect(() => service.changeSeat(code, 'a', 2)).toThrow('재접속');
        service.resume(code, 'b', 'new-b');
        service.changeRole(code, 'new-b', 'spectator');
        service.changeSeat(code, 'a', 2);
        expect(room.gomokuSeats).toEqual([null, 'a']);
        const poker = service.create('poker', 'p', 4, 'poker');
        expect(() => service.changeSeat(poker.roomCode, 'p', 1)).toThrow('오목');
        expect(room.players).toEqual(['a']);
    });
    it('keeps a lone white seat through joins, departures, role changes and reconnects', () => {
        const service = new RoomsService(), room = service.create('solo', 'a', 4, 'gomoku'), code = room.roomCode;
        service.changeSeat(code, 'a', 2);
        expect(room.gomokuSeats).toEqual([null, 'a']);
        expect(room.players).toEqual(['a']);
        service.suspend(code, 'a');
        service.resume(code, 'a', 'new-a');
        expect(room.gomokuSeats).toEqual([null, 'new-a']);
        service.join(code, 'b');
        expect(room.gomokuSeats).toEqual(['b', 'new-a']);
        expect(room.players).toEqual(['b', 'new-a']);
        service.changeRole(code, 'b', 'spectator');
        expect(room.gomokuSeats).toEqual([null, 'new-a']);
        service.changeSeat(code, 'new-a', 1);
        expect(room.gomokuSeats).toEqual(['new-a', null]);
        service.changeRole(code, 'b', 'player');
        service.leave(code, 'new-a');
        expect(room.gomokuSeats).toEqual([null, 'b']);
        service.changeSeat(code, 'b', 1);
        expect(room.gomokuSeats).toEqual(['b', null]);
    });
});
