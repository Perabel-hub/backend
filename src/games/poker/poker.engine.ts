import { randomInt, randomUUID } from 'node:crypto';
import type { GameRoom } from '../../rooms/room.types.js';
import type { PokerState, PokerPot } from './poker.types.js';
import { bestHand } from './poker-hand.js';
export class PokerEngine {
    view(room: GameRoom, viewerId?: string, summary = false) {
        const p = room.poker;
        if (!p || summary)
            return { poker: null };
        const { deck: _deck, pending: _pending, actedAtBet: _acted, hands, ...base } = p;
        return {
            poker: {
                ...base,
                canRaise: this.canRaise(p, p.turnId),
                pots: p.phase === 'betting' ? this.pots(p) : p.pots,
                hands: Object.fromEntries(Object.entries(hands).map(([id, cards]) => [
                    id,
                    cards.map((c) => id === viewerId ||
                        (p.phase !== 'betting' && !p.folded.includes(id))
                        ? c
                        : null),
                ])),
            },
        };
    }
    start(room: GameRoom) {
        room.poker = {
            id: randomUUID(),
            round: 0,
            phase: 'betting',
            players: room.players.slice(0, 7),
            gold: Object.fromEntries(room.players.slice(0, 7).map((id) => [id, 1000])),
            hands: {},
            community: [],
            deck: [],
            folded: [],
            contributed: {},
            bets: {},
            pending: [],
            turnId: '',
            street: 0,
            currentBet: 0,
            raises: 0,
            minRaise: 20,
            actedAtBet: {},
            pots: [],
            endsAt: 0,
            result: '',
            winners: [],
        };
        this.next(room);
        return room;
    }
    private alive(room: GameRoom) {
        const p = room.poker!;
        return p.players.filter((id) => room.players.includes(id) && p.gold[id] > 0);
    }
    private pay(p: PokerState, id: string, amount: number) {
        const n = Math.min(amount, p.gold[id]);
        p.gold[id] -= n;
        p.bets[id] = (p.bets[id] ?? 0) + n;
        p.contributed[id] = (p.contributed[id] ?? 0) + n;
    }
    private next(room: GameRoom) {
        const p = room.poker!;
        const alive = this.alive(room);
        if (p.round >= 10 || alive.length < 2) {
            p.phase = 'finished';
            p.endsAt = 0;
            p.winners = p.players.filter((id) => p.gold[id] === Math.max(...Object.values(p.gold)));
            p.result = '최종 골드 순위';
            return;
        }
        p.round++;
        p.id = randomUUID();
        p.phase = 'betting';
        p.deck = Array.from({ length: 52 }, (_, i) => i);
        for (let i = 51; i > 0; i--) {
            const j = randomInt(i + 1);
            [p.deck[i], p.deck[j]] = [p.deck[j], p.deck[i]];
        }
        p.hands = {};
        p.community = [];
        p.folded = [];
        p.contributed = {};
        p.bets = {};
        p.street = 0;
        p.currentBet = 0;
        p.raises = 0;
        p.minRaise = 20;
        p.actedAtBet = {};
        p.pots = [];
        p.result = '';
        p.winners = [];
        for (const id of alive) {
            p.hands[id] = [p.deck.pop()!, p.deck.pop()!];
            this.pay(p, id, 10);
            p.bets[id] = 0;
        }
        p.pending = alive.filter((id) => p.gold[id] > 0);
        this.progress(room);
    }
    private progress(room: GameRoom) {
        const p = room.poker!;
        const live = Object.keys(p.hands).filter((id) => !p.folded.includes(id));
        if (live.length <= 1) {
            this.settle(room);
            return;
        }
        p.pending = p.pending.filter((id) => !p.folded.includes(id) && p.gold[id] > 0);
        // A lone funded player only needs to act when still owing a call.
        const funded = live.filter((id) => p.gold[id] > 0);
        if (funded.length <= 1 &&
            (!funded.length || (p.bets[funded[0]] ?? 0) >= p.currentBet))
            p.pending = [];
        if (!p.pending.length) {
            if (p.street === 3) {
                this.settle(room);
                return;
            }
            p.street++;
            p.currentBet = 0;
            p.raises = 0;
            p.minRaise = p.street < 2 ? 20 : 40;
            p.actedAtBet = {};
            p.bets = {};
            p.deck.pop(); // Burn one card before each community-card deal.
            const count = p.street === 1 ? 3 : 1;
            for (let i = 0; i < count; i++)
                p.community.push(p.deck.pop()!);
            p.pending = live.filter((id) => p.gold[id] > 0);
            this.progress(room);
            return;
        }
        p.turnId = p.pending[0];
        p.endsAt = Date.now() + 30000;
    }
    private canRaise(p: PokerState, id: string) {
        if (p.phase !== 'betting' || !id || p.folded.includes(id))
            return false;
        const funded = Object.keys(p.hands).filter((who) => !p.folded.includes(who) && p.gold[who] > 0);
        return (funded.length > 1 &&
            p.gold[id] > p.currentBet - (p.bets[id] ?? 0) &&
            (p.actedAtBet[id] === undefined ||
                p.currentBet - p.actedAtBet[id] >= p.minRaise));
    }
    private pots(p: PokerState): PokerPot[] {
        const levels = [...new Set(Object.values(p.contributed))]
            .filter((n) => n > 0)
            .sort((a, b) => a - b);
        const pots: PokerPot[] = [];
        let previous = 0;
        for (const level of levels) {
            const contributors = Object.keys(p.contributed).filter((id) => p.contributed[id] >= level);
            const refund = contributors.length === 1;
            const eligibleIds = refund
                ? contributors
                : Object.keys(p.hands).filter((id) => !p.folded.includes(id) && p.contributed[id] >= level);
            const amount = (level - previous) * contributors.length;
            previous = level;
            const last = pots.at(-1);
            if (last &&
                !refund &&
                !last.refund &&
                last.eligibleIds.join(',') === eligibleIds.join(','))
                last.amount += amount;
            else
                pots.push({
                    amount,
                    eligibleIds: eligibleIds.length ? eligibleIds : contributors,
                    winnerIds: [],
                    awards: {},
                    refund,
                });
        }
        return pots;
    }
    private settle(room: GameRoom) {
        const p = room.poker!;
        p.pots = this.pots(p);
        const winners = new Set<string>();
        for (const pot of p.pots) {
            const score = (id: string) => bestHand([...(p.hands[id] ?? []), ...p.community]);
            const best = Math.max(...pot.eligibleIds.map(score));
            const won = pot.refund
                ? pot.eligibleIds
                : pot.eligibleIds.filter((id) => score(id) === best);
            pot.winnerIds = won;
            won.forEach((id, index) => {
                const amount = Math.floor(pot.amount / won.length) +
                    (index < pot.amount % won.length ? 1 : 0);
                pot.awards[id] = amount;
                p.gold[id] += amount;
                if (!pot.refund)
                    winners.add(id);
            });
        }
        p.winners = [...winners];
        p.phase = 'reveal';
        p.turnId = '';
        p.endsAt = Date.now() + 6000;
        p.result = '라운드 정산';
    }
    action(room: GameRoom, playerId: string, data: {
        id?: unknown;
        action?: unknown;
        amount?: unknown;
    }) {
        const p = room.poker;
        if (room.gameType !== 'poker' ||
            room.status !== 'playing' ||
            !p ||
            p.phase !== 'betting' ||
            p.id !== data?.id ||
            p.turnId !== playerId ||
            Date.now() >= p.endsAt)
            throw new Error('현재 내 차례가 아니에요.');
        if (!['fold', 'call', 'raise'].includes(data.action as string))
            throw new Error('잘못된 행동이에요.');
        if (data.action === 'fold')
            p.folded.push(playerId);
        else {
            const call = Math.max(0, p.currentBet - (p.bets[playerId] ?? 0));
            let amount = call;
            if (data.action === 'raise') {
                amount =
                    data.amount === undefined ? call + p.minRaise : Number(data.amount);
                if (typeof (data.amount ?? amount) !== 'number' ||
                    !Number.isSafeInteger(amount) ||
                    amount <= call ||
                    amount > p.gold[playerId] ||
                    !this.canRaise(p, playerId))
                    throw new Error('레이즈할 수 없어요.');
                const increase = amount - call;
                if (increase < p.minRaise && amount !== p.gold[playerId])
                    throw new Error('최소 레이즈 금액을 확인해 주세요.');
                if (increase >= p.minRaise)
                    p.minRaise = increase;
                p.currentBet = (p.bets[playerId] ?? 0) + amount;
                p.raises++;
                // Resume clockwise after the bettor; short all-ins do not reopen a prior action.
                const order = p.players
                    .slice(p.players.indexOf(playerId) + 1)
                    .concat(p.players.slice(0, p.players.indexOf(playerId)));
                p.pending = order.filter((id) => p.hands[id] &&
                    !p.folded.includes(id) &&
                    p.gold[id] > 0 &&
                    (p.pending.includes(id) || (p.bets[id] ?? 0) < p.currentBet));
            }
            p.actedAtBet[playerId] = p.currentBet;
            this.pay(p, playerId, amount);
        }
        p.pending = p.pending.filter((id) => id !== playerId);
        this.progress(room);
        return room;
    }
    advance(room: GameRoom) {
        const p = room.poker;
        if (!p || !p.endsAt || Date.now() < p.endsAt)
            return room;
        if (p.phase === 'reveal')
            this.next(room);
        else if (p.phase === 'betting') {
            p.folded.push(p.turnId);
            p.pending = p.pending.filter((id) => id !== p.turnId);
            this.progress(room);
        }
        return room;
    }
    leave(room: GameRoom, id: string) {
        const p = room.poker;
        if (!p || p.phase !== 'betting' || !p.hands[id] || p.folded.includes(id))
            return;
        p.folded.push(id);
        p.pending = p.pending.filter((v) => v !== id);
        this.progress(room);
    }
}
