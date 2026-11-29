import { RoomsService } from '../rooms.service.js';
function match(gameType: 'gomoku' | 'poker' = 'gomoku', password = '') {
    const service = new RoomsService();
    const room = service.create('match', 'black', 4, gameType, { password });
    service.join(room.roomCode, 'white', password);
    service.start(room.roomCode, 'black');
    return { service, room, code: room.roomCode };
}
describe('spectators joining an ongoing match', () => {
    it('preserves the board, turn, clock and player seats and rejects spectator moves', () => {
        const { service: s, room: r, code } = match();
        s.gomokuMove(code, 'black', {
            id: r.gomoku!.id,
            moveNumber: 0,
            x: 7,
            y: 7,
        });
        const game = structuredClone(r.gomoku);
        s.join(code, 'watcher');
        s.join(code, 'watcher');
        expect(r.players).toEqual(['black', 'white']);
        expect(r.spectatorIds).toEqual(['watcher']);
        expect(r.gomoku).toEqual(game);
        expect(() => s.gomokuMove(code, 'watcher', {
            id: game!.id,
            moveNumber: 1,
            x: 8,
            y: 8,
        })).toThrow();
        expect(() => s.changeRole(code, 'watcher', 'player')).toThrow('대기방');
        expect(s.suspend(code, 'watcher')).toBeNull();
        s.leave(code, 'watcher');
        expect(r.gomoku).toEqual(game);
    });
    it('continues enforcing passwords and total room capacity during a game', () => {
        const { service: s, room: r, code } = match('gomoku', 'secret');
        expect(() => s.join(code, 'watcher')).toThrow('비밀번호');
        expect(() => s.join(code, 'watcher', 'wrong')).toThrow('비밀번호');
        s.join(code, 'watcher', 'secret');
        s.join(code, 'other', 'secret');
        expect(() => s.join(code, 'overflow', 'secret')).toThrow('가득');
        expect(r.players).toHaveLength(2);
    });
    it('never exposes private poker hands or changes active poker players', () => {
        const { service: s, room: r, code } = match('poker');
        const game = structuredClone(r.poker);
        s.join(code, 'watcher');
        expect(r.poker).toEqual(game);
        const view = s.view(r, 'watcher');
        expect(Object.values(view.poker!.hands)
            .flat()
            .every((card) => card === null)).toBe(true);
        expect(view.poker).not.toHaveProperty('deck');
    });
});
describe('room member profiles', () => {
    const photo = 'data:image/png;base64,iVBORw0KGgo=';
    it('shares configured names and photos with members, excluding lobby summaries', () => {
        const { service: s, room: r, code } = match();
        s.join(code, 'watcher');
        s.updateMemberProfile(code, 'watcher', { name: ' 관전자 ', photo });
        expect(s.view(r, 'black').memberProfiles?.watcher).toEqual({
            name: '관전자',
            photo,
        });
        expect(s.view(r, undefined, true)).not.toHaveProperty('memberProfiles');
        expect(() => s.updateMemberProfile(code, 'outsider', { name: 'x', photo: '' })).toThrow('입장');
    });
    it('rejects invalid images and names without altering the previous profile', () => {
        const { service: s, room: r, code } = match();
        s.updateMemberProfile(code, 'black', { name: '대국자', photo });
        for (const value of [
            null,
            { name: '', photo: '' },
            { name: 'x'.repeat(17), photo: '' },
            { name: 'a\nb', photo: '' },
            { name: 'x', photo: 'javascript:alert(1)' },
            { name: 'x', photo: 'https://example.com/photo.png' },
            { name: 'x', photo: 'data:image/svg+xml;base64,PHN2Zz4=' },
            { name: 'x', photo: 'a'.repeat(120001) },
        ]) {
            expect(() => s.updateMemberProfile(code, 'black', value)).toThrow();
            expect(r.memberProfiles?.black).toEqual({ name: '대국자', photo });
        }
    });
    it('moves profiles on reconnect and removes them on departure', () => {
        const { service: s, room: r, code } = match();
        s.updateMemberProfile(code, 'black', { name: '대국자', photo });
        s.suspend(code, 'black');
        s.resume(code, 'black', 'new-black');
        expect(r.memberProfiles?.['new-black']).toEqual({ name: '대국자', photo });
        expect(r.memberProfiles).not.toHaveProperty('black');
        s.join(code, 'watcher');
        s.updateMemberProfile(code, 'watcher', { name: '관전자', photo });
        s.leave(code, 'watcher');
        expect(r.memberProfiles).not.toHaveProperty('watcher');
    });
});
