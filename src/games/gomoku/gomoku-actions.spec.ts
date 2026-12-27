import { LocalRoomsService as RoomsService } from '../../testing/local-rooms.service.js';
function setup(allowUndo = true) {
    const service = new RoomsService(), room = service.create('match', 'a', 4, 'gomoku', {
        gomokuAllowUndo: allowUndo,
    });
    service.join(room.roomCode, 'b');
    service.join(room.roomCode, 'watcher');
    service.start(room.roomCode, 'a');
    const move = (x: number, y: number) => service.gomokuMove(room.roomCode, room.gomoku!.turnId, {
        id: room.gomoku!.id,
        moveNumber: room.gomoku!.moves.length,
        x,
        y,
    });
    const undo = (actor: string, action: 'request' | 'accept' | 'reject') => service.gomokuUndo(room.roomCode, actor, {
        id: room.gomoku!.id,
        moveNumber: room.gomoku!.moves.length,
        action,
    });
    return { service, room, move, undo };
}
describe('gomoku resignation and consensual takebacks', () => {
    afterEach(() => vi.useRealTimers());
    it('ends the game on resignation without removing the player from the room', () => {
        const { service, room } = setup();
        expect(() => service.gomokuResign(room.roomCode, 'watcher', { id: room.gomoku!.id })).toThrow();
        service.gomokuResign(room.roomCode, 'b', { id: room.gomoku!.id });
        expect(room.players).toEqual(['a', 'b']);
        expect(room.gomoku!.winnerId).toBe('a');
        expect(room.gomoku!.phase).toBe('finished');
        expect(room.gomoku!.endsAt).toBe(0);
    });
    it('requires opponent approval and rewinds the requester’s last turn and any response', () => {
        const { room, move, undo, service } = setup();
        move(7, 7);
        move(8, 7);
        const oldId = room.gomoku!.id;
        undo('a', 'request');
        expect(room.gomoku!.moves).toHaveLength(2);
        expect(() => undo('a', 'accept')).toThrow();
        expect(() => undo('watcher', 'accept')).toThrow();
        undo('b', 'accept');
        expect(room.gomoku!.moves).toEqual([]);
        expect(room.gomoku!.board.every((v) => v === 0)).toBe(true);
        expect(room.gomoku!.turnId).toBe('a');
        expect(room.gomoku!.undoRequest).toBeNull();
        expect(room.gomoku!.id).not.toBe(oldId);
        expect(() => service.gomokuMove(room.roomCode, 'a', {
            id: oldId,
            moveNumber: 0,
            x: 7,
            y: 7,
        })).toThrow();
    });
    it('restores one stone when requested before the opponent responds', () => {
        const { room, move, undo } = setup();
        move(7, 7);
        undo('a', 'request');
        undo('b', 'accept');
        expect(room.gomoku!.moves).toHaveLength(0);
        expect(room.gomoku!.turnId).toBe('a');
    });
    it('a rejection leaves the clock and board intact, and a new move invalidates requests', () => {
        const { room, move, undo } = setup();
        move(7, 7);
        const endsAt = room.gomoku!.endsAt;
        undo('a', 'request');
        undo('b', 'reject');
        expect(room.gomoku!.moves).toHaveLength(1);
        expect(room.gomoku!.endsAt).toBe(endsAt);
        undo('a', 'request');
        move(8, 7);
        expect(room.gomoku!.undoRequest).toBeNull();
        expect(() => undo('b', 'accept')).toThrow();
    });
    it('rejects disabled, premature, stale, disconnected and completed takebacks', () => {
        const disabled = setup(false);
        disabled.move(7, 7);
        expect(() => disabled.undo('a', 'request')).toThrow('허용');
        const { service, room, move, undo } = setup();
        expect(() => undo('a', 'request')).toThrow('아직');
        move(7, 7);
        expect(() => service.gomokuUndo(room.roomCode, 'a', {
            id: room.gomoku!.id,
            moveNumber: 0,
            action: 'request',
        })).toThrow('최신');
        service.suspend(room.roomCode, 'b');
        expect(() => undo('a', 'request')).toThrow('재접속');
        service.resume(room.roomCode, 'b', 'b2');
        service.gomokuResign(room.roomCode, 'a', { id: room.gomoku!.id });
        expect(() => undo('b2', 'request')).toThrow();
    });
    it('does not pause a ticking clock while waiting for takeback approval', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        const { room, move, undo, service } = setup();
        move(7, 7);
        undo('a', 'request');
        vi.setSystemTime(room.gomoku!.endsAt!);
        await service.gameCommand(room.roomCode, '', 'advance');
        expect(room.gomoku!.phase).toBe('finished');
        expect(room.gomoku!.winnerId).toBe('a');
        expect(room.gomoku!.undoRequest).toBeNull();
    });
});
