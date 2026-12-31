import { isTableGame, type GameType } from './catalog.js';

export type OptionValue = number | string | boolean;
export type GameOptions = Record<string, OptionValue>;
type Spec = { values: readonly OptionValue[]; default: OptionValue };
type Specs = Record<string, Spec>;

const flag = (value: boolean): Spec => ({ values: [true, false], default: value });
const pick = (value: OptionValue, ...values: OptionValue[]): Spec => ({ values, default: value });

/** Who takes which seat (and with it the first turn or the team) when a match starts. */
const seating = pick('seat', 'seat', 'random');
/** Spectators see the hands of all players. The lobby applies it; the workers do not know it. */
const openHands = flag(false);
const duel: Specs = { seating, undo: flag(true) };

/**
 * Settings the host may choose, by game. Workers check their own rules again at the start;
 * checking here tells the host about a mistake while the room is still being set up.
 * Gomoku and go keep their older dedicated fields next to these.
 */
const SPECS: Record<GameType, Specs> = {
    gomoku: { seating },
    go: duel,
    janggi: duel,
    chess: duel,
    othello: duel,
    yacht: { seating, rules: pick('yacht', 'yacht', 'yahtzee'), rolls: pick(3, 2, 3, 4), bonus: flag(true) },
    skullking: { seating, rounds: pick(10, 5, 7, 10), scoring: pick('classic', 'classic', 'rascal'), expansion: flag(false), openHands },
    tichu: { seating, target: pick(1000, 300, 500, 1000), grand: flag(true), openHands },
    mahjong: {
        seating, length: pick('east', 'east', 'south'), start: pick(25000, 25000, 30000, 35000),
        reds: flag(true), openTanyao: flag(true), bust: flag(true), openHands,
    },
    yutnori: { seating, pieces: pick(4, 2, 3, 4), teams: flag(false), backDo: flag(true), nak: flag(false) },
    mighty: { seating, rounds: pick(5, 3, 5, 10), minBid: pick(13, 12, 13, 14), misdeal: flag(true), openHands },
    dixit: { seating, target: pick(30, 15, 20, 30), hand: pick(6, 5, 6, 7), openHands },
    quoridor: { seating, size: pick(9, 7, 9, 11), walls: pick(20, 12, 16, 20, 24) },
};

function turnSeconds(value: unknown) {
    if (!Number.isInteger(value) || (value !== 0 && (Number(value) < 15 || Number(value) > 180)))
        throw new Error('제한 시간은 15~180초 또는 무제한으로 설정해 주세요.');
    return value as number;
}

/** Applies the host's changes on top of the current options, or of the defaults for a new room. */
export function readGameOptions(type: GameType, changes: unknown = {}, current: GameOptions = {}): GameOptions {
    if (!changes || typeof changes !== 'object' || Array.isArray(changes))
        throw new Error('게임 설정을 확인해 주세요.');
    const values = { ...current, ...changes as Record<string, unknown> };
    const options: GameOptions = {};
    for (const [key, spec] of Object.entries(SPECS[type])) {
        const value = values[key] ?? spec.default;
        if (!spec.values.includes(value as OptionValue)) throw new Error('게임 설정을 확인해 주세요.');
        options[key] = value as OptionValue;
    }
    if (isTableGame(type)) options.turnSeconds = turnSeconds(values.turnSeconds ?? 60);
    return options;
}
