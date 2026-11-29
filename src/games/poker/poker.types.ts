export interface PokerPot {
    amount: number;
    eligibleIds: string[];
    winnerIds: string[];
    awards: Record<string, number>;
    refund: boolean;
}
export interface PokerState {
    id: string;
    round: number;
    phase: 'betting' | 'reveal' | 'finished';
    players: string[];
    gold: Record<string, number>;
    hands: Record<string, number[]>;
    community: number[];
    deck: number[];
    folded: string[];
    contributed: Record<string, number>;
    bets: Record<string, number>;
    pending: string[];
    turnId: string;
    street: number;
    currentBet: number;
    raises: number;
    minRaise: number;
    actedAtBet: Record<string, number>;
    pots: PokerPot[];
    endsAt: number;
    result: string;
    winners: string[];
}
