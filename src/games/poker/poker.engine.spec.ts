import { RoomsService } from '../../rooms/rooms.service.js';
import { bestHand, scoreFive } from './poker-hand.js';
function setup(count = 2) {
    const service = new RoomsService();
    const room = service.create('holdem', 'a', Math.max(count, 4));
    for (let i = 1; i < count; i++)
        service.join(room.roomCode, String.fromCharCode(97 + i));
    service.start(room.roomCode, 'a');
    const act = (action = 'call') => service.pokerAction(room.roomCode, room.poker!.turnId, {
        id: room.poker!.id,
        action,
    });
    return { service, room, act };
}
describe('7 hold’em', () => {
    afterEach(() => vi.useRealTimers());
    it('ranks ace-low straights and the best five of seven', () => {
        const royal = [8, 9, 10, 11, 12];
        expect(scoreFive(royal)).toBeGreaterThan(scoreFive([0, 13, 26, 39, 12]));
        expect(bestHand([...royal, 1, 2])).toBe(scoreFive(royal));
        expect(scoreFive([12, 0, 1, 2, 3])).toBeGreaterThan(scoreFive([0, 1, 2, 3, 4].map((v, i) => v + (i % 2) * 13)));
    });
    it('deals two private cards and exposes no deck, action queue or lobby hands', () => {
        const { service, room } = setup(7);
        const p = room.poker!;
        expect(p.community).toEqual([]);
        expect(p.players).toHaveLength(7);
        const cards = Object.values(p.hands).flat();
        expect(cards).toHaveLength(14);
        expect(new Set(cards).size).toBe(14);
        const view = service.view(room, 'b').poker!;
        expect(view.hands.a).toEqual([null, null]);
        expect(view.hands.b).toEqual(p.hands.b);
        expect(service.view(room, 'watcher').poker!.hands.b).toEqual([null, null]);
        expect(view).not.toHaveProperty('deck');
        expect(view).not.toHaveProperty('pending');
        expect(service.view(room, undefined, true).poker).toBeNull();
        expect(room.gameType).toBe('poker');
        for (const game of ['drawing', 'unknown']) {
            service.reset(room.roomCode, 'a', true);
            expect(() => service.selectGame(room.roomCode, 'a', game)).toThrow('지원');
        }
    });
    it('bets preflop, flop, turn and river with a shared 0/3/4/5-card board', () => {
        const { service, room, act } = setup();
        for (const [street, size] of [0, 3, 4, 5].entries()) {
            const p = room.poker!;
            expect(p.street).toBe(street);
            expect(p.community).toHaveLength(size);
            expect(p.hands.a).toHaveLength(2);
            expect(service.view(room, 'a').poker!.hands.b).toEqual([null, null]);
            act();
            act();
        }
        const p = room.poker!;
        expect(p.phase).toBe('reveal');
        expect(service.view(room, 'watcher').poker!.hands.a).toEqual(p.hands.a);
        const dealt = [...Object.values(p.hands).flat(), ...p.community, ...p.deck];
        expect(new Set(dealt).size).toBe(49); // Three burned cards.
        expect(Object.values(p.gold).reduce((a, b) => a + b, 0)).toBe(2000);
    });
    it('settles main and side pots using each pair of hole cards plus the same board', () => {
        const { room, act } = setup(3);
        const p = room.poker!;
        p.community = [8, 9, 10, 24, 40];
        p.hands = { a: [12, 0], b: [21, 34], c: [1, 15] };
        p.gold = { a: 0, b: 0, c: 0 };
        p.contributed = { a: 100, b: 200, c: 200 };
        p.bets = {};
        p.street = 3;
        p.currentBet = 0;
        p.pending = ['c'];
        p.turnId = 'c';
        act();
        expect(p.gold).toEqual({ a: 300, b: 200, c: 0 });
        expect(p.winners).toEqual(['a', 'b']);
    });
    it('allows playing the board and splits a tied pot', () => {
        const { room, act } = setup();
        const p = room.poker!;
        p.community = [8, 9, 10, 11, 12];
        p.hands = { a: [13, 14], b: [26, 27] };
        p.gold = { a: 0, b: 0 };
        p.contributed = { a: 100, b: 100 };
        p.bets = {};
        p.street = 3;
        p.currentBet = 0;
        p.pending = ['a'];
        p.turnId = 'a';
        act();
        expect(p.gold).toEqual({ a: 100, b: 100 });
        expect(p.winners).toEqual(['a', 'b']);
    });
    it('runs out the board after all-in calls without adding hole cards or extra turns', () => {
        const { room, act } = setup();
        const p = room.poker!;
        p.gold = { a: 20, b: 0 };
        p.contributed = { a: 10, b: 30 };
        p.bets = { a: 0, b: 20 };
        p.currentBet = 20;
        p.pending = ['a'];
        act();
        expect(p.phase).toBe('reveal');
        expect(p.community).toHaveLength(5);
        expect(p.hands.a).toHaveLength(2);
        expect(Object.values(p.gold).reduce((a, b) => a + b, 0)).toBe(60);
    });
    it('rejects wrong turns, stale hands, expired actions and malformed raise amounts', () => {
        vi.useFakeTimers();
        const { service, room } = setup();
        const p = room.poker!, code = room.roomCode;
        const action = (who: string, id = p.id, a = 'call') => service.pokerAction(code, who, { id, action: a });
        expect(() => action('b')).toThrow();
        expect(() => action('a', 'old')).toThrow();
        expect(() => action('outsider')).toThrow();
        for (const amount of [-1, 0, 1.5, 2000, '100', null])
            expect(() => service.pokerAction(code, 'a', { id: p.id, action: 'raise', amount })).toThrow();
        vi.advanceTimersByTime(30000);
        expect(() => action('a')).toThrow();
        service.advance(code);
        expect(p.phase).toBe('reveal');
        expect(p.winners).toEqual(['b']);
        expect(p.community).toHaveLength(0);
        expect(service.view(room, 'watcher').poker!.hands.a).toEqual([null, null]);
        expect(Object.values(p.gold).reduce((a, b) => a + b, 0)).toBe(2000);
    });
    it('accepts chosen amounts without a four-raise cap and preserves clockwise action order', () => {
        const { service, room } = setup(3);
        const p = room.poker!;
        const raise = (amount: number) => service.pokerAction(room.roomCode, p.turnId, {
            id: p.id,
            action: 'raise',
            amount,
        });
        raise(30);
        raise(60);
        raise(90);
        raise(90);
        raise(90);
        expect(p.raises).toBe(5);
        expect(p.turnId).toBe('c');
        expect(p.currentBet).toBe(150);
        expect(p.minRaise).toBe(30);
        expect(service.view(room, 'a').poker).not.toHaveProperty('actedAtBet');
    });
    it('does not reopen raising after a short all-in, but still requires the outstanding call', () => {
        const { service, room } = setup(3);
        const p = room.poker!;
        p.gold.b = 150;
        const act = (action: string, amount?: number) => service.pokerAction(room.roomCode, p.turnId, {
            id: p.id,
            action,
            amount,
        });
        act('raise', 100);
        act('raise', 150);
        act('call');
        expect(p.turnId).toBe('a');
        expect(service.view(room, 'a').poker!.canRaise).toBe(false);
        expect(() => act('raise', 150)).toThrow('레이즈');
        act('call');
        expect(p.street).toBe(1);
        expect(p.contributed.a).toBe(160);
    });
    it('reopens action when cumulative short all-ins reach the minimum full raise', () => {
        const { service, room } = setup(4);
        const p = room.poker!;
        p.gold.b = 150;
        p.gold.c = 200;
        const act = (action: string, amount?: number) => service.pokerAction(room.roomCode, p.turnId, {
            id: p.id,
            action,
            amount,
        });
        act('raise', 100);
        act('raise', 150);
        act('raise', 200);
        act('call');
        expect(p.turnId).toBe('a');
        expect(service.view(room, 'a').poker!.canRaise).toBe(true);
        act('raise', 200);
        expect(p.currentBet).toBe(300);
        expect(p.turnId).toBe('d');
    });
    it('runs unequal all-ins into separate contested pots and refunds the unmatched excess', () => {
        const { service, room } = setup(3);
        const p = room.poker!;
        p.gold = { a: 300, b: 200, c: 100 };
        service.pokerAction(room.roomCode, 'a', {
            id: p.id,
            action: 'raise',
            amount: 300,
        });
        for (const id of ['b', 'c'])
            service.pokerAction(room.roomCode, id, { id: p.id, action: 'call' });
        expect(p.phase).toBe('reveal');
        expect(p.community).toHaveLength(5);
        expect(p.pots.map((pot) => pot.amount)).toEqual([330, 200, 100]);
        expect(p.pots[0].eligibleIds).toEqual(['a', 'b', 'c']);
        expect(p.pots[1].eligibleIds).toEqual(['a', 'b']);
        expect(p.pots[2].refund).toBe(true);
        expect(p.pots[2].awards).toEqual({ a: 100 });
        for (const pot of p.pots)
            expect(Object.values(pot.awards).reduce((a, b) => a + b, 0)).toBe(pot.amount);
        expect(Object.values(p.gold).reduce((a, b) => a + b, 0)).toBe(630);
    });
    it('allows only the host to stop a live hand immediately and rejects later actions', () => {
        const { service, room } = setup();
        const id = room.poker!.id;
        expect(() => service.reset(room.roomCode, 'b', true)).toThrow('방장');
        service.reset(room.roomCode, 'a', true);
        expect(room.status).toBe('watting');
        expect(room.poker).toBeNull();
        expect(() => service.pokerAction(room.roomCode, 'a', {
            id,
            action: 'raise',
            amount: 100,
        })).toThrow();
    });
    it('rotates through ten rounds, resets the board and conserves gold', () => {
        vi.useFakeTimers();
        const { service, room, act } = setup();
        let turns = 0;
        while (room.poker!.phase !== 'finished' && turns++ < 150) {
            if (room.poker!.phase === 'reveal') {
                vi.advanceTimersByTime(6000);
                service.advance(room.roomCode);
                if (room.poker!.phase === 'betting')
                    expect(room.poker!.community).toEqual([]);
            }
            else
                act();
        }
        expect(room.poker!.round).toBe(10);
        expect(room.poker!.phase).toBe('finished');
        expect(Object.values(room.poker!.gold).reduce((a, b) => a + b, 0)).toBe(2000);
        expect(() => service.reset(room.roomCode, 'b')).toThrow('방장');
        service.reset(room.roomCode, 'a');
        expect(room.poker).toBeNull();
    });
    it('retains over-capacity members and blocks arrivals until below the new limit', () => {
        const s = new RoomsService(), r = s.create('room', 'a', 4), c = r.roomCode;
        s.join(c, 'b');
        s.join(c, 'c');
        s.configureRoom(c, 'a', { name: 'new', maxPlayers: 2 });
        expect(r.players).toHaveLength(3);
        expect(() => s.join(c, 'd')).toThrow();
        expect(() => s.configureRoom(c, 'b', { name: 'bad', maxPlayers: 4 })).toThrow();
        s.leave(c, 'c');
        expect(() => s.join(c, 'd')).toThrow();
        s.leave(c, 'b');
        expect(s.join(c, 'd').players).toContain('d');
    });
});
