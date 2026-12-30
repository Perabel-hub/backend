import { LocalRoomsService as RoomsService } from '../../testing/local-rooms.service.js';
describe('private rooms and board sizes', () => {
    it('validates passwords without exposing the credential or its hash in views', () => {
        const s = new RoomsService(), room = s.create('locked', 'host', 8, 'gomoku', {
            password: 'private-pass',
            boardSize: 19,
        });
        const code = room.roomCode;
        expect(room.hasPassword).toBe(true);
        expect(() => s.join(code, 'guest')).toThrow('비밀번호');
        expect(() => s.join(code, 'guest', 'wrong')).toThrow('비밀번호');
        s.join(code, 'guest', 'private-pass');
        for (const view of [s.view(room), s.view(room, undefined, true)]) {
            expect(JSON.stringify(view)).not.toContain('private-pass');
            expect(view).not.toHaveProperty('hash');
            expect(view).not.toHaveProperty('password');
        }
        expect(() => s.configureRoom(code, 'guest', {
            name: 'change',
            maxPlayers: 8,
            password: '',
        })).toThrow('방장');
        s.configureRoom(code, 'host', {
            name: 'renamed',
            maxPlayers: 8,
            password: 'new-pass',
            boardSize: 13,
        });
        expect(room.name).toBe('renamed');
        expect(() => s.join(code, 'third', 'private-pass')).toThrow('비밀번호');
        s.configureRoom(code, 'host', {
            name: 'public',
            maxPlayers: 8,
            password: '',
        });
        s.join(code, 'third');
        expect(room.hasPassword).toBe(false);
        s.start(code, 'host');
        expect(room.gomoku!.size).toBe(13);
        expect(room.gomoku!.board).toHaveLength(169);
        s.join(code, 'late');
        expect(room.spectatorIds).toContain('late');
        expect(() => s.configureRoom(code, 'host', {
            name: 'x',
            maxPlayers: 8,
            boardSize: 19,
        })).toThrow();
    });
    it.each([9, 13, 15, 19])('places and wins at the far edge of a %i board', (size) => {
        const s = new RoomsService(), r = s.create('size', 'a', 2, 'gomoku', { boardSize: size });
        s.join(r.roomCode, 'b');
        s.start(r.roomCode, 'a');
        const move = (x: number, y: number) => s.gomokuMove(r.roomCode, r.gomoku!.turnId, {
            id: r.gomoku!.id,
            x,
            y,
            moveNumber: r.gomoku!.moves.length,
        });
        expect(() => move(size, 0)).toThrow();
        for (let i = 0; i < 5; i++) {
            move(size - 5 + i, size - 1);
            if (i < 4)
                move(i * 2, 0);
        }
        expect(r.gomoku!.winnerId).toBe('a');
        expect(r.gomoku!.winningCells).toContain(size * size - 1);
    });
    it('starts gomoku on 15 lines after the room has played go', () => {
        const s = new RoomsService(), room = s.create('switch', 'a', 2, 'go');
        expect(room.boardSize).toBe(19);
        s.selectGame(room.roomCode, 'a', 'gomoku');
        expect(room.boardSize).toBe(15);
        s.join(room.roomCode, 'b');
        s.start(room.roomCode, 'a');
        expect(room.gomoku!.size).toBe(15);
        expect(room.gomoku!.board).toHaveLength(225);
    });
    it('keeps the chosen size when the same game is selected again', () => {
        const s = new RoomsService(), room = s.create('same', 'a', 2, 'gomoku', { boardSize: 19 });
        s.selectGame(room.roomCode, 'a', 'gomoku');
        expect(room.boardSize).toBe(19);
        s.selectGame(room.roomCode, 'a', 'go');
        expect(room.boardSize).toBe(19);
    });
    it('rejects invalid settings without partially changing existing settings', () => {
        const s = new RoomsService(), r = s.create('original', 'host', 4);
        expect(() => s.configureRoom(r.roomCode, 'host', {
            name: 'changed',
            maxPlayers: 4,
            password: 'p',
            boardSize: 14,
        })).toThrow();
        expect(r.name).toBe('original');
        expect(r.hasPassword).toBe(false);
        expect(() => s.create('bad', 'host', 4, 'gomoku', { password: 'x'.repeat(33) })).toThrow();
    });
});
describe('one-minute match recovery', () => {
    afterEach(() => vi.useRealTimers());
    it('pauses moves, preserves stones and host, and remaps the reconnecting identity', () => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        const s = new RoomsService(), r = s.create('recover', 'old', 4, 'gomoku');
        s.join(r.roomCode, 'white');
        s.start(r.roomCode, 'old');
        s.gomokuMove(r.roomCode, 'old', {
            id: r.gomoku!.id,
            x: 7,
            y: 7,
            moveNumber: 0,
        });
        s.suspend(r.roomCode, 'old');
        expect(r.disconnected!.old).toBe(61000);
        expect(() => s.gomokuMove(r.roomCode, 'white', {
            id: r.gomoku!.id,
            x: 8,
            y: 7,
            moveNumber: 1,
        })).toThrow('재접속');
        vi.advanceTimersByTime(59000);
        s.resume(r.roomCode, 'old', 'new');
        expect(r.hostId).toBe('new');
        expect(r.players).toEqual(['new', 'white']);
        expect(r.gomoku!.players).toEqual(['new', 'white']);
        expect(r.gomoku!.board[112]).toBe(1);
        expect(r.gomoku!.turnId).toBe('white');
        expect(r.disconnected).toEqual({});
        s.gomokuMove(r.roomCode, 'white', {
            id: r.gomoku!.id,
            x: 8,
            y: 7,
            moveNumber: 1,
        });
        expect(r.gomoku!.turnId).toBe('new');
    });
    it('rejects recovery after 60 seconds, then forfeits only when the reservation expires', () => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        const s = new RoomsService(), r = s.create('recover', 'a', 2, 'gomoku');
        s.join(r.roomCode, 'b');
        s.start(r.roomCode, 'a');
        s.suspend(r.roomCode, 'a');
        vi.advanceTimersByTime(60000);
        expect(() => s.resume(r.roomCode, 'a', 'new')).toThrow('시간');
        expect(r.gomoku!.phase).toBe('playing');
        s.leave(r.roomCode, 'a');
        expect(r.gomoku!.winnerId).toBe('b');
        expect(r.gomoku!.phase).toBe('finished');
    });
});
