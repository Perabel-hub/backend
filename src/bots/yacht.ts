import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gauss, type Level } from './level.js';
import { categories, score, UPPER, type Category, type Ruleset } from './rules/yacht.js';

/** What everybody sees of the match. The rules belong to the perabel-yacht worker. */
export interface YachtView {
    dice: number[];
    rollsLeft: number;
    cards: Partial<Record<Category, number>>[];
}
export interface YachtOptions { rules: Ruleset; rolls: number; bonus: boolean }

/** Every way to hold up to five dice, as sorted lists, in the order of their number. */
const KEEPS: number[][] = [[]];
for (let i = 0; i < KEEPS.length; i++) if (KEEPS[i].length < 5) for (let face = KEEPS[i].at(-1) ?? 1; face <= 6; face++) KEEPS.push([...KEEPS[i], face]);
const INDEX = new Map(KEEPS.map((keep, i) => [keep.join(''), i]));
const indexOf = (dice: number[]) => INDEX.get([...dice].sort().join(''))!;
const FULL = KEEPS.findIndex(keep => keep.length === 5), COUNT = KEEPS.length;
/** With one more die of each face, and with one die less. */
const MORE = Int16Array.from(KEEPS.slice(0, FULL).flatMap(keep => [1, 2, 3, 4, 5, 6].map(face => indexOf([...keep, face]))));
const LESS = KEEPS.map(keep => [...new Set(keep)].map(face => { const rest = [...keep]; rest.splice(rest.indexOf(face), 1); return indexOf(rest); }));
const BONUS_FROM = 63, BONUS = 35, WIDE = BONUS_FROM + 1;

/** The expected points from every card until its end, for somebody who always chooses best. */
class Plan {
    private readonly list: readonly Category[];
    private readonly points: Float64Array[];
    /** How much each category adds towards the bonus. */
    private readonly adds: Uint8Array[];
    private readonly value: Float32Array;
    private readonly uppers: number;
    private readonly file: string;
    private saved = false;
    private readonly held = new Float64Array(COUNT);
    private readonly top = new Float64Array(COUNT);

    constructor(private readonly options: YachtOptions) {
        this.list = categories(options.rules);
        this.points = this.list.map(category => Float64Array.from(KEEPS, (dice, i) => i < FULL ? 0 : score(category, dice, options.rules)));
        this.adds = this.list.map((category, c) => Uint8Array.from(KEEPS, (_, i) => i >= FULL && (UPPER as readonly string[]).includes(category) ? this.points[c][i] : 0));
        // Without the bonus the sum of the upper half does not matter.
        this.uppers = options.bonus ? WIDE : 1;
        this.value = new Float32Array((1 << this.list.length) * this.uppers);
        this.file = join(tmpdir(), `perabel-yacht-${options.rules}-${options.rolls}-${Number(options.bonus)}.bin`);
        // The large plans are kept on the disk of this server, so that they are worked out once.
        try {
            const saved = readFileSync(this.file);
            if (saved.length === this.value.byteLength) { new Uint8Array(this.value.buffer).set(saved); this.saved = true; }
        } catch { /* Not there yet. */ }
    }
    /** Works the plan out. Stops after every card so that something else can be done in between. */
    *build() {
        if (this.saved) return;
        const { options, file } = this;
        // A card with more filled categories always has the larger number.
        for (let card = (1 << this.list.length) - 2; card >= 0; card--) {
            let reach = 0;
            for (let c = 0; c < 6; c++) if (card & 1 << c) reach += 5 * (c + 1);
            for (let upper = 0; upper < this.uppers; upper++) {
                if (upper > reach) break;
                this.ends(card, upper, this.held);
                for (let roll = 1; roll < options.rolls; roll++) { this.mean(this.held); this.best(this.held, this.held); }
                this.mean(this.held);
                this.value[card * this.uppers + upper] = this.held[0];
            }
            yield;
        }
        if (this.uppers > 1) try {
            writeFileSync(`${file}.${process.pid}`, new Uint8Array(this.value.buffer));
            renameSync(`${file}.${process.pid}`, file);
        } catch { /* Only a saving of time. */ }
    }
    private after(card: number, upper: number, c: number, dice: number) {
        const add = this.adds[c][dice];
        if (this.uppers === 1) return this.points[c][dice] + this.value[card | 1 << c];
        const sum = Math.min(BONUS_FROM, upper + add);
        return this.points[c][dice] + (sum === BONUS_FROM && upper < BONUS_FROM ? BONUS : 0) + this.value[(card | 1 << c) * WIDE + sum];
    }
    private ends(card: number, upper: number, out: Float64Array) {
        out.fill(-1, FULL);
        for (let c = 0; c < this.list.length; c++) if (!(card & 1 << c))
            for (let dice = FULL; dice < COUNT; dice++) { const worth = this.after(card, upper, c, dice); if (worth > out[dice]) out[dice] = worth; }
    }
    /** From the worth of five dice to the worth of holding fewer and throwing the rest. */
    private mean(held: Float64Array) {
        for (let i = FULL - 1; i >= 0; i--) {
            const at = i * 6;
            held[i] = (held[MORE[at]] + held[MORE[at + 1]] + held[MORE[at + 2]] + held[MORE[at + 3]] + held[MORE[at + 4]] + held[MORE[at + 5]]) / 6;
        }
    }
    /** What each set of dice is worth when any part of it may be held. */
    private best(held: Float64Array, out: Float64Array) {
        const { top } = this;
        for (let i = 0; i < COUNT; i++) {
            let most = held[i];
            const less = LESS[i];
            for (let j = 0; j < less.length; j++) if (top[less[j]] > most) most = top[less[j]];
            top[i] = most;
        }
        for (let i = FULL; i < COUNT; i++) out[i] = top[i];
    }

    /** Each choice of this turn with its worth. */
    choices(filled: Partial<Record<Category, number>>, dice: number[], rollsLeft: number) {
        let card = 0, upper = 0;
        this.list.forEach((category, c) => {
            if (filled[category] === undefined) return;
            card |= 1 << c;
            if (c < 6) upper += filled[category]!;
        });
        upper = this.uppers === 1 ? 0 : Math.min(BONUS_FROM, upper);
        const now = indexOf(dice);
        const scores = this.list.flatMap((category, c) => card & 1 << c ? [] : [{ category, worth: this.after(card, upper, c, now) }]);
        const holds: { hold: number[]; worth: number }[] = [];
        if (rollsLeft) {
            const held = new Float64Array(COUNT);
            this.ends(card, upper, held);
            for (let roll = 1; roll < rollsLeft; roll++) { this.mean(held); this.best(held, held); }
            this.mean(held);
            const seen = new Set<number>();
            for (let mask = 0; mask < 31; mask++) {
                const hold = [0, 1, 2, 3, 4].filter(i => mask & 1 << i), keep = indexOf(hold.map(i => dice[i]));
                if (!seen.has(keep)) { seen.add(keep); holds.push({ hold, worth: held[keep] }); }
            }
        }
        return { scores, holds };
    }
}
/** Working a plan out takes seconds for the full card, so the last ones are kept. */
const plans = new Map<string, Plan>();
const pending = new Map<string, Promise<void>>();
// People know the bonus is there, but only the best bot counts on it exactly.
const wanted = (options: YachtOptions, level: Level) => level === 'hard' ? options : { ...options, bonus: false };
const keyOf = ({ rules, rolls, bonus }: YachtOptions) => JSON.stringify([rules, rolls, bonus]);
function keep(key: string, plan: Plan) {
    plans.delete(key);
    plans.set(key, plan);
    if (plans.size > 3) plans.delete(plans.keys().next().value!);
    return plan;
}
function planFor(options: YachtOptions) {
    const key = keyOf(options), known = plans.get(key);
    if (known) return keep(key, known);
    const plan = new Plan(options);
    for (const _ of plan.build());
    return keep(key, plan);
}
/** Works out the plan that a bot will need in short steps, so that the bots of other rooms can think in between. */
export function prepareYacht(options: YachtOptions, level: Level): Promise<void> {
    const plain = wanted(options, level), key = keyOf(plain);
    if (plans.has(key)) return Promise.resolve();
    const running = pending.get(key);
    if (running) return running;
    const work = (async () => {
        const plan = new Plan(plain), steps = plan.build();
        for (let done = false; !done;) {
            for (const until = Date.now() + 15; !done && Date.now() < until;) done = !!steps.next().done;
            await new Promise(resolve => setImmediate(resolve));
        }
        keep(key, plan);
    })().finally(() => pending.delete(key));
    pending.set(key, work);
    return work;
}

export function playYacht(view: YachtView, seat: number, options: YachtOptions, level: Level) {
    if (!view.dice.length) return { type: 'roll' };
    const plan = planFor(wanted(options, level));
    const { scores, holds } = plan.choices(view.cards[seat], view.dice, view.rollsLeft);
    const blur = level === 'easy' ? 2.8 : level === 'medium' ? 1.5 : 0;
    const seen = <T extends { worth: number }>(list: T[]) =>
        list.map(item => ({ ...item, worth: item.worth + (blur && gauss() * blur) })).sort((a, b) => b.worth - a.worth)[0];
    const write = seen(scores), throwAgain = holds.length ? seen(holds) : undefined;
    return throwAgain && throwAgain.worth > write.worth + 1e-6 ? { type: 'roll', hold: throwAgain.hold } : { type: 'score', category: write.category };
}
