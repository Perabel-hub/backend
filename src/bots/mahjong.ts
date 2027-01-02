import { wholeRound, type LogEvent } from './deal.js';
import { chance, gauss, type Level } from './level.js';
import { basePoints, countKinds, doraOf, EDGES, isEdge, isHonor, KINDS, kindOf, RED, scoreWin, type Group } from './rules/mahjong.js';

/** What everybody sees of the table. The rules belong to the perabel-mahjong worker. */
interface Meld { type: 'chi' | 'pon' | 'kan' | 'ankan' | 'kakan'; tiles: number[] }
export interface MahjongView {
    wind: number; dealer: number; honba: number; sticks: number; left: number; indicators: number[];
    seats: { discards: { tile: number; called?: boolean }[]; melds: Meld[]; riichi: boolean }[];
    last: { seat: number; tile: number } | null;
}
export interface MahjongHand {
    tiles: number[]; drawn: number | null;
    can: {
        tsumo?: boolean; ron?: boolean; nine?: boolean; discard?: number[]; riichi?: number[];
        kan?: number[]; pon?: number[][]; openKan?: boolean; chi?: number[][];
    };
}

const FAR = 99, STATES = 10;
const suits = new Map<number, Uint8Array>();
/** How many tiles a suit misses for each number of sets, without and with a pair. Index: sets * 2 + pair. */
function missing(counts: number[], from: number, size: number): Uint8Array {
    let key = size === 7 ? 1 : 0;
    for (let i = 0; i < size; i++) key = key * 5 + counts[from + i];
    key = key * 2 + Number(size === 7);
    const known = suits.get(key);
    if (known) return known;
    // For the runs that began one and two places earlier, the best way to get so far.
    let states = new Map<number, Uint8Array>([[0, new Uint8Array(STATES).fill(FAR)]]);
    states.get(0)![0] = 0;
    for (let i = 0; i < size; i++) {
        const next = new Map<number, Uint8Array>(), held = counts[from + i];
        for (const [runs, costs] of states) {
            const before = Math.floor(runs / 5), last = runs % 5;
            for (let begin = 0; begin <= (size === 9 && i <= 6 ? 4 - before - last : 0); begin++) for (let block = 0; block <= 3; block++) {
                // 1 is a triple, 2 a pair and 3 would need five tiles.
                if (block === 3) continue;
                const used = before + last + begin + (block === 1 ? 3 : block === 2 ? 2 : 0);
                if (used > 4) continue;
                const cost = Math.max(0, used - held), sets = begin + Number(block === 1), to = last * 5 + begin;
                let target = next.get(to);
                if (!target) next.set(to, target = new Uint8Array(STATES).fill(FAR));
                for (let state = 0; state < STATES; state++) {
                    if (costs[state] === FAR || (block === 2 && state % 2)) continue;
                    const reached = state + sets * 2 + Number(block === 2);
                    if (reached < STATES && costs[state] + cost < target[reached]) target[reached] = costs[state] + cost;
                }
            }
        }
        states = next;
    }
    const result = states.get(0)!;
    if (suits.size > 300_000) suits.clear();
    suits.set(key, result);
    return result;
}
const joined = new Uint8Array(STATES), spare = new Uint8Array(STATES);
/** Tiles that are missing before the hand waits for its last one: 0 is ready, -1 complete. */
export function shanten(counts: number[], melds: number): number {
    joined.set(missing(counts, 0, 9));
    for (const part of [missing(counts, 9, 9), missing(counts, 18, 9), missing(counts, 27, 7)]) {
        spare.fill(FAR);
        for (let a = 0; a < STATES; a++) for (let b = 0; a + b < STATES; b++)
            if (!(a & b & 1) && joined[a] + part[b] < spare[a + b]) spare[a + b] = joined[a] + part[b];
        joined.set(spare);
    }
    let best = joined[(4 - melds) * 2 + 1] - 1;
    if (melds) return best;
    let pairs = 0, kinds = 0, edges = 0, twin = 0;
    for (let k = 0; k < KINDS; k++) {
        if (!counts[k]) continue;
        kinds++;
        if (counts[k] >= 2) pairs++;
        if (isEdge(k)) { edges++; if (counts[k] >= 2) twin = 1; }
    }
    best = Math.min(best, 6 - pairs + Math.max(0, 7 - kinds), 13 - edges - twin);
    return best;
}

const sameSuit = (a: number, b: number) => a < 27 && b < 27 && Math.floor(a / 9) === Math.floor(b / 9);
/** What a hand that is still far away is worth, by the tiles it misses. */
const DISTANT = [3200, 1900, 1050, 560, 300, 160, 90];

interface Threat { seat: number; safe: Set<number>; ready: number; cost: number }
interface Scene {
    seat: number; level: Level; unseen: number[]; total: number; draws: number; dora: number[]; melds: Meld[]; groups: Group[];
    river: Set<number>; seatWind: number; roundWind: number; threats: Threat[]; reds: boolean; openTanyao: boolean; bonus: number; until: number;
    /** In the last round only the first place counts: points needed to get there, or 0. */
    need: number; memo: Map<string, Float64Array>;
}
const groupsOf = (melds: Meld[]): Group[] => melds.map(m => ({
    type: m.type === 'chi' ? 'run' : m.type === 'pon' ? 'triple' : 'quad', kind: Math.min(...m.tiles.map(kindOf)), open: m.type !== 'ankan',
}));
const isOpen = (scene: Scene) => scene.groups.some(group => group.open);
const without = (tiles: number[], tile: number) => { const i = tiles.indexOf(tile); return [...tiles.slice(0, i), ...tiles.slice(i + 1)]; };
/** One tile of each kind, a plain five before a red one. */
function kindsIn(tiles: number[], reds: boolean) {
    const found = new Map<number, number>();
    for (const tile of tiles) if (!found.has(kindOf(tile)) || (reds && RED.includes(found.get(kindOf(tile))!))) found.set(kindOf(tile), tile);
    return [...found.values()];
}
/** The kinds that bring the hand closer. */
function useful(counts: number[], melds: number, now: number) {
    const out: number[] = [];
    for (let k = 0; k < KINDS; k++) {
        if (counts[k] >= 4) continue;
        let near = counts[k] > 0 || (!melds && isEdge(k));
        for (let d = -2; d <= 2 && !near; d++) near = sameSuit(k, k + d) && counts[k + d] > 0;
        if (!near && now > 0) near = counts.some(n => n >= 3);
        if (!near) continue;
        counts[k]++;
        if (shanten(counts, melds) < now) out.push(k);
        counts[k]--;
    }
    return out;
}

function pointsFor(scene: Scene, tiles: number[], tile: number, tsumo: boolean, riichi: boolean) {
    const score = scoreWin({
        tiles: [...tiles, tile], melds: scene.groups, meldTiles: scene.melds.flatMap(m => m.tiles), win: tile, tsumo,
        seatWind: scene.seatWind, roundWind: scene.roundWind, riichi: riichi ? 1 : 0, ippatsu: false, rinshan: false, chankan: false,
        lastTile: false, blessed: false, dora: scene.dora, ura: [], reds: scene.reds, openTanyao: scene.openTanyao,
    });
    if (!score) return 0;
    // Hidden dora and a quick win add about half a han to a riichi.
    const base = riichi && !score.yakuman ? (score.base + basePoints(score.han + 1, score.fu, 0)) / 2 : score.base;
    const points = base * (scene.seatWind === 0 ? 6 : 4) + scene.bonus;
    return scene.need ? points >= scene.need ? points + 6000 : points * 0.35 : points;
}

/** Expected points of a ready hand for every number of draws that are left. */
function ready(scene: Scene, tiles: number[], riichi: boolean): Float64Array {
    const counts = countKinds(tiles), waits = useful(counts, scene.melds.length, 0), out = new Float64Array(scene.draws + 1);
    const furiten = waits.some(k => scene.river.has(k)), pace = scene.threats.length ? 0.9 : 0.965;
    let hit = 0, gain = 0;
    for (const k of waits) {
        const share = scene.unseen[k] / scene.total;
        if (!share) continue;
        const ron = furiten ? 0 : pointsFor(scene, tiles, k * 4 + 3, false, riichi), tsumo = pointsFor(scene, tiles, k * 4 + 3, true, riichi);
        // Others keep middle tiles against a riichi and throw the rest.
        const loose = isHonor(k) ? 2.2 : isEdge(k) ? 1.8 : k % 9 === 1 || k % 9 === 7 ? 1.5 : 1.1;
        const thrown = ron ? share * loose * (riichi ? 0.9 : 1.25) : 0, own = tsumo ? share : 0;
        hit += thrown + own;
        gain += thrown * ron + own * tsumo;
    }
    hit = Math.min(0.9, hit);
    out[0] = scene.need ? 0 : 900;
    for (let n = 1; n <= scene.draws; n++) out[n] = (gain + (1 - hit) * out[n - 1]) * pace;
    if (riichi) for (let n = 0; n <= scene.draws; n++) out[n] -= 1000 * (1 - hit) ** n;
    return out;
}

/** Expected points of thirteen tiles (or fewer with melds), looking ahead until the hand is ready. */
function outlook(scene: Scene, tiles: number[], depth: number): Float64Array {
    const key = [...tiles].sort((a, b) => a - b).map(tile => RED.includes(tile) ? tile : kindOf(tile) * 4 + 3).join();
    const known = scene.memo.get(key);
    if (known) return known;
    const counts = countKinds(tiles), melds = scene.melds.length, now = shanten(counts, melds), out = new Float64Array(scene.draws + 1);
    if (now <= 0) {
        const quiet = ready(scene, tiles, false);
        const loud = !isOpen(scene) && scene.draws > 1 ? ready(scene, tiles, true) : quiet;
        for (let n = 0; n <= scene.draws; n++) out[n] = Math.max(quiet[n], loud[n]);
    } else {
        const kinds = useful(counts, melds, now);
        if (now > depth || Date.now() > scene.until) {
            const live = kinds.reduce((sum, k) => sum + scene.unseen[k], 0);
            for (let n = 1; n <= scene.draws; n++)
                out[n] = (DISTANT[now] ?? 50) * (0.5 + Math.min(1.5, live / (now === 1 ? 22 : now === 2 ? 36 : 60))) * (n / 16) ** (0.7 + now * 0.3) * handValue(scene, tiles);
            return out;
        }
        const pace = scene.threats.length ? 0.92 : 0.975, calls = isOpen(scene) ? 2 : 1.12;
        const steps: { share: number; after: Float64Array }[] = [];
        for (const k of kinds) {
            if (!scene.unseen[k]) continue;
            const drawn = [...tiles, k * 4 + 3], full = countKinds(drawn), after = new Float64Array(scene.draws + 1);
            let choices = kindsIn(drawn, scene.reds).filter(tile => {
                full[kindOf(tile)]--;
                const keeps = shanten(full, melds) < now;
                full[kindOf(tile)]++;
                return keeps;
            });
            if (now > 1 && choices.length > 3) {
                const width = (tile: number) => {
                    full[kindOf(tile)]--;
                    const live = useful(full, melds, now - 1).reduce((sum, kind) => sum + scene.unseen[kind], 0);
                    full[kindOf(tile)]++;
                    return live - (scene.dora.includes(kindOf(tile)) ? 6 : 0);
                };
                choices = choices.map(tile => ({ tile, live: width(tile) })).sort((a, b) => b.live - a.live).slice(0, 3).map(one => one.tile);
            }
            for (const tile of choices) {
                const value = outlook(scene, without(drawn, tile), depth);
                for (let n = 0; n <= scene.draws; n++) if (value[n] > after[n]) after[n] = value[n];
            }
            steps.push({ share: Math.min(0.5, scene.unseen[k] / scene.total * calls), after });
        }
        const any = steps.reduce((sum, step) => sum + step.share, 0), scale = any > 0.95 ? 0.95 / any : 1;
        for (let n = 1; n <= scene.draws; n++) {
            let value = (1 - any * scale) * out[n - 1];
            for (const step of steps) value += step.share * scale * step.after[n - 1];
            out[n] = value * pace;
        }
    }
    scene.memo.set(key, out);
    return out;
}

/** About 1; higher for dora and other things that make a hand dear, and low for an open hand that may never win. */
function handValue(scene: Scene, tiles: number[]) {
    const all = [...tiles, ...scene.melds.flatMap(m => m.tiles)], counts = countKinds(all);
    const extra = all.reduce((sum, tile) => sum + scene.dora.filter(k => k === kindOf(tile)).length + Number(scene.reds && RED.includes(tile)), 0);
    const valued = (k: number) => k >= 31 || k === 27 + scene.seatWind || k === 27 + scene.roundWind;
    let value = (isOpen(scene) ? 0.5 : 1) * (1 + Math.min(4, extra) * 0.35);
    if (isOpen(scene) && !hasYaku(scene, tiles)) value *= 0.15;
    for (let k = 27; k < KINDS; k++) if (valued(k) && counts[k] >= 2) value *= counts[k] >= 3 ? 1.3 : 1.1;
    return value;
}
/** Whether an open hand can plainly win: a triple that counts, only simple tiles, one suit, or triples only. */
function hasYaku(scene: Scene, tiles: number[]) {
    const all = [...tiles, ...scene.melds.flatMap(m => m.tiles)], counts = countKinds(all), melded = scene.melds.flatMap(m => m.tiles.map(kindOf));
    const valued = [27 + scene.seatWind, 27 + scene.roundWind, 31, 32, 33];
    if (valued.some(k => counts[k] >= 3 || (counts[k] === 2 && scene.unseen[k] === 2))) return true;
    if (scene.openTanyao && !melded.some(isEdge) && tiles.filter(tile => isEdge(kindOf(tile))).length <= 2) return true;
    const suited = [0, 1, 2].map(suit => all.filter(tile => kindOf(tile) < 27 && Math.floor(kindOf(tile) / 9) !== suit).length);
    if (suited.some((others, suit) => others <= 2 && melded.every(k => k >= 27 || Math.floor(k / 9) === suit))) return true;
    return scene.melds.every(m => m.type !== 'chi') && counts.filter(n => n >= 2).length >= 5;
}

/** How likely a tile is the one a ready opponent waits for. */
function danger(scene: Scene, threat: Threat, k: number): number {
    if (threat.safe.has(k)) return 0;
    const live = scene.unseen[k];
    if (isHonor(k)) return [0.002, 0.008, 0.03, 0.045][Math.min(3, live)];
    const place = k % 9, low = place >= 3 ? threat.safe.has(k - 3) : true, high = place <= 5 ? threat.safe.has(k + 3) : true;
    // A run needs the two neighbours on one side; when all four of one are seen there is none.
    const blocked = (a: number, b: number) => scene.unseen[a] === 0 || scene.unseen[b] === 0;
    const below = place >= 3 && !low && !blocked(k - 1, k - 2), above = place <= 5 && !high && !blocked(k + 1, k + 2);
    return 0.012 + 0.004 * live + (Number(below) + Number(above)) * 0.05 + (place >= 2 && place <= 6 ? 0.012 : 0);
}

function sceneOf(view: MahjongView, hand: MahjongHand, seat: number, scores: number[], options: Record<string, unknown>, log: LogEvent[], level: Level, ms: number): Scene {
    const own = view.seats[seat], seen = [...hand.tiles, ...(hand.drawn === null ? [] : [hand.drawn]), ...view.indicators,
        ...view.seats.flatMap(s => [...s.discards.filter(d => !d.called).map(d => d.tile), ...s.melds.flatMap(m => m.tiles)])];
    const unseen = countKinds(seen).map(n => Math.max(0, 4 - n)), dora = view.indicators.map(doraOf);
    const threats = view.seats.flatMap((other, i): Threat[] => {
        if (i === seat) return [];
        const open = other.melds.filter(m => m.type !== 'ankan'), safe = new Set(other.discards.map(d => kindOf(d.tile)));
        const rich = other.melds.flatMap(m => m.tiles).filter(tile => dora.includes(kindOf(tile)) || RED.includes(tile)).length;
        const declared = log.findIndex(event => event.kind === 'riichi' && event.seat === i);
        if (other.riichi || declared >= 0) {
            // Nothing that was thrown after a riichi can win any more.
            if (declared >= 0) for (const event of log.slice(declared)) if (event.kind === 'discard') safe.add(kindOf(event.tile as number));
            return [{ seat: i, safe, ready: 1, cost: (i === view.dealer ? 8200 : 5600) + rich * 1500 }];
        }
        const turns = other.discards.length;
        if (open.length < 2 || (open.length === 2 && turns < 8)) return [];
        return [{ seat: i, safe, ready: open.length >= 3 ? Math.min(0.85, 0.35 + turns * 0.04) : 0.1 + turns * 0.025, cost: (i === view.dealer ? 3600 : 2400) + rich * 2000 }];
    });
    const last = view.wind === (options.length === 'south' ? 1 : 0) && view.dealer === 3, ahead = Math.max(...scores.filter((_, i) => i !== seat));
    return {
        seat, level, unseen, dora, melds: own.melds, groups: groupsOf(own.melds), threats, memo: new Map(), until: Date.now() + ms,
        total: Math.max(1, unseen.reduce((sum, n) => sum + n, 0)), draws: Math.max(0, Math.min(18, Math.ceil(view.left / 4))),
        river: new Set(own.discards.map(d => kindOf(d.tile))), seatWind: (seat - view.dealer + 4) % 4, roundWind: view.wind,
        reds: options.reds !== false, openTanyao: options.openTanyao !== false, bonus: view.honba * 300 + view.sticks * 1000,
        need: level === 'hard' && last && ahead >= scores[seat] ? ahead - scores[seat] : 0,
    };
}

interface Choice { tile: number; value: number; far: number }
/** Rates every tile that may be thrown, best first. */
function throws(scene: Scene, all: number[], allowed: number[]): Choice[] {
    const counts = countKinds(all), melds = scene.melds.length, { level } = scene;
    const options = kindsIn(allowed, scene.reds).map(tile => {
        counts[kindOf(tile)]--;
        const far = shanten(counts, melds), live = useful(counts, melds, far).reduce((sum, k) => sum + scene.unseen[k], 0);
        counts[kindOf(tile)]++;
        return { tile, far, live };
    }).sort((a, b) => a.far - b.far || b.live - a.live);
    const closest = options[0].far;
    return options.map(({ tile, far, live }): Choice => {
        const k = kindOf(tile), rest = without(all, tile);
        // Only the strongest level reckons its chances exactly.
        const look = level === 'hard' && far <= closest + Number(closest <= 1) ? 2 : level === 'medium' && far === 0 ? 0 : -1;
        let value = look >= 0 ? outlook(scene, rest, look)[scene.draws]
            : (DISTANT[Math.max(0, far)] ?? 50) * (0.5 + Math.min(1.5, live / (far <= 0 ? 7 : far === 1 ? 22 : far === 2 ? 36 : 60))) * (scene.draws / 16) ** 0.8 * (level === 'easy' ? 1 : handValue(scene, rest));
        if (far >= 2) {
            // Loose tiles go first: honours that do not count, then the ends of a suit.
            const ties = all.reduce((sum, other) => sum + (sameSuit(k, kindOf(other)) && Math.abs(kindOf(other) - k) <= 2 && kindOf(other) !== k ? 1 : 0), 0);
            const counting = k >= 31 || k === 27 + scene.seatWind || k === 27 + scene.roundWind;
            value *= 1 + (isHonor(k) ? counting ? 0.02 : 0.06 : isEdge(k) ? 0.03 : 0) - ties * 0.012 - scene.dora.filter(d => d === k).length * 0.12;
        }
        const risk = scene.threats.reduce((sum, threat) => sum + danger(scene, threat, k) * threat.ready * threat.cost, 0);
        if (level === 'easy') value = value * (1 + gauss() * 0.22) - (scene.threats.some(t => t.ready === 1) && far >= 2 ? risk * 0.7 : 0);
        // An average player either pushes or folds.
        else if (level === 'medium') value = value * (1 + gauss() * 0.06) - risk * (closest <= 0 ? 0.4 : closest === 1 ? 1 : 2);
        // Whoever keeps pushing has to throw more such tiles later.
        else value -= risk * (scene.need ? 0.8 : far <= 0 ? 1.3 : 2);
        return { tile, value, far };
    }).sort((a, b) => b.value - a.value);
}

export function playMahjong(view: MahjongView, hand: MahjongHand, seat: number, stage: string, scores: number[], options: Record<string, unknown>, id: string, log: LogEvent[], level: Level, ms: number) {
    const { can } = hand;
    if (stage === 'roundEnd') return { type: 'ready' };
    const scene = sceneOf(view, hand, seat, scores, options, wholeRound(id, log), level, ms);
    const all = hand.drawn === null ? hand.tiles : [...hand.tiles, hand.drawn], melds = scene.melds.length;
    const pressed = scene.threats.some(threat => threat.ready > 0.5);
    if (stage === 'call') {
        const pass = { type: 'call', call: 'none' };
        if (can.ron) return { type: 'call', call: 'ron' };
        const tile = view.last!.tile, kind = kindOf(tile), now = shanten(countKinds(hand.tiles), melds);
        if (level === 'easy' && chance(0.3)) return pass;
        let best = level === 'hard' ? outlook(scene, hand.tiles, 2)[scene.draws] * (isOpen(scene) ? 1 : 1.03) + 20 : 0, answer: object = pass;
        for (const [call, sets] of [['pon', can.pon ?? []], ['chi', can.chi ?? []]] as const) for (const used of sets) {
            const meld: Meld = { type: call, tiles: [...used, tile] }, after = [...scene.melds, meld], rest = hand.tiles.filter(other => !used.includes(other));
            const start = Math.min(...meld.tiles.map(kindOf)), other = call === 'chi' ? kind === start ? start + 3 : kind === start + 2 ? start - 1 : -1 : -1;
            const allowed = rest.filter(one => kindOf(one) !== kind && !(kindOf(one) === other && sameSuit(other, kind)));
            if (!allowed.length) continue;
            const next: Scene = { ...scene, melds: after, groups: groupsOf(after), memo: new Map(), until: Date.now() + ms / 2 };
            const top = throws(next, rest, allowed)[0];
            if (top.far >= now || !hasYaku(next, rest)) continue;
            if (level === 'hard') {
                if (top.value > best) { best = top.value; answer = { type: 'call', call, tiles: used }; }
            // A closed hand that is nearly ready is worth keeping; a far one is not worth opening under pressure.
            } else if (!(pressed && top.far > 0) && (isOpen(scene) || now >= 2 || kind >= 27 || view.left < 24) && top.far <= 3 && top.value > best) {
                best = top.value;
                answer = { type: 'call', call, tiles: used };
            }
        }
        return answer;
    }
    if (can.tsumo) return { type: 'tsumo' };
    const now = shanten(countKinds(all), melds);
    if (can.nine) {
        const kinds = EDGES.filter(k => all.some(tile => kindOf(tile) === k)).length;
        if (now >= 3 && (level !== 'hard' || kinds < 11)) return { type: 'nine' };
    }
    if (can.kan?.length && view.left > 4) for (const tile of can.kan) {
        const locked = view.seats[seat].riichi, four = all.filter(other => kindOf(other) === kindOf(tile)), rest = all.filter(other => kindOf(other) !== kindOf(tile));
        if (locked) return { type: 'kan', tile };
        if (level === 'easy' ? chance(0.4) : pressed && now > 0) continue;
        const after = four.length === 4 ? shanten(countKinds(rest), melds + 1) : shanten(countKinds(without(all, tile)), melds);
        const best = Math.min(...kindsIn(all, false).map(one => shanten(countKinds(without(all, one)), melds)));
        if (after <= best && (four.length === 4 || level !== 'hard' || !scene.threats.length)) return { type: 'kan', tile };
    }
    const rated = throws(scene, all, can.discard!);
    const top = rated[0];
    if (can.riichi?.includes(top.tile) && top.far === 0) {
        const rest = without(all, top.tile), n = scene.draws;
        const go = level === 'hard' ? ready(scene, rest, true)[n] - (pressed ? Math.min(n, 8) * 130 : 0) > ready(scene, rest, false)[n]
            : view.left >= 8 && (level === 'easy' || n > 2);
        if (go) return { type: 'riichi', tile: top.tile };
    }
    return { type: 'discard', tile: top.tile };
}
