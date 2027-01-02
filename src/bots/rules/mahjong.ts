// Copied from the perabel-mahjong worker. Change it there first.
/** Kinds 0-8 characters, 9-17 circles, 18-26 bamboo, 27-30 winds from east, 31-33 white, green, red. */
export const KINDS = 34;
export const kindOf = (tile: number) => Math.floor(tile / 4);
export const isHonor = (kind: number) => kind >= 27;
export const isEdge = (kind: number) => isHonor(kind) || kind % 9 === 0 || kind % 9 === 8;
export const EDGES = Array.from({ length: KINDS }, (_, k) => k).filter(isEdge);
const GREENS = [19, 20, 21, 23, 25, 32];
/** The first copy of each five is red when red fives are in play. */
export const RED = [16, 52, 88];
export function countKinds(tiles: number[]) {
  const counts = Array<number>(KINDS).fill(0);
  for (const tile of tiles) counts[kindOf(tile)]++;
  return counts;
}

export interface Group { type: 'run' | 'triple' | 'quad'; kind: number; open: boolean }

/** Every way to split the counts into runs and triples. */
function split(counts: number[], from = 0): Group[][] {
  let k = from;
  while (k < KINDS && !counts[k]) k++;
  if (k === KINDS) return [[]];
  const out: Group[][] = [];
  if (counts[k] >= 3) {
    counts[k] -= 3;
    for (const rest of split(counts, k)) out.push([{ type: 'triple', kind: k, open: false }, ...rest]);
    counts[k] += 3;
  }
  if (!isHonor(k) && k % 9 <= 6 && counts[k + 1] && counts[k + 2]) {
    for (const i of [0, 1, 2]) counts[k + i]--;
    for (const rest of split(counts, k)) out.push([{ type: 'run', kind: k, open: false }, ...rest]);
    for (const i of [0, 1, 2]) counts[k + i]++;
  }
  return out;
}
function standard(counts: number[]) {
  const out: { pair: number; groups: Group[] }[] = [];
  for (let pair = 0; pair < KINDS; pair++) if (counts[pair] >= 2) {
    counts[pair] -= 2;
    for (const groups of split(counts)) out.push({ pair, groups });
    counts[pair] += 2;
  }
  return out;
}
const sevenPairs = (counts: number[]) => counts.filter(n => n === 2).length === 7;
const thirteen = (counts: number[]) => EDGES.every(k => counts[k]) && counts.every((n, k) => !n || isEdge(k));
const complete = (counts: number[]) => standard(counts).length > 0 || sevenPairs(counts) || thirteen(counts);

/** Kinds that finish a hand one tile short. A kind of which the hand and its melds hold all four is no wait. */
export function waits(tiles: number[], melded: number[] = []): number[] {
  const counts = countKinds(tiles), held = countKinds(melded), out: number[] = [];
  for (let k = 0; k < KINDS; k++) {
    if (counts[k] + held[k] >= 4) continue;
    const near = isHonor(k) ? counts[k] > 0 : [-2, -1, 0, 1, 2].some(d => k + d >= 0 && Math.floor((k + d) / 9) === Math.floor(k / 9) && counts[k + d] > 0);
    if (!near && !isEdge(k)) continue;
    counts[k]++;
    if (complete(counts)) out.push(k);
    counts[k]--;
  }
  return out;
}

export interface WinInput {
  /** Concealed tiles including the winning one. */
  tiles: number[];
  melds: Group[];
  /** All tiles in melds, for dora. */
  meldTiles: number[];
  win: number;
  tsumo: boolean;
  seatWind: number;
  roundWind: number;
  riichi: 0 | 1 | 2;
  ippatsu: boolean;
  /** Won on a replacement tile, on a robbed kan, or on the very last tile. */
  rinshan: boolean;
  chankan: boolean;
  lastTile: boolean;
  /** Won before anyone could interfere: heaven for the dealer, earth for others. */
  blessed: boolean;
  dora: number[];
  ura: number[];
  reds: boolean;
  openTanyao: boolean;
}
export interface WinScore { yaku: { name: string; han: number }[]; han: number; fu: number; yakuman: number; base: number }

export function basePoints(han: number, fu: number, yakuman: number) {
  if (yakuman) return 8000 * yakuman;
  if (han >= 13) return 8000;
  if (han >= 11) return 6000;
  if (han >= 8) return 4000;
  if (han >= 6) return 3000;
  return han >= 5 ? 2000 : Math.min(2000, fu * 2 ** (han + 2));
}

/** The best reading of a winning hand, or null when it has no yaku. */
export function scoreWin(input: WinInput): WinScore | null {
  const { tiles, melds, tsumo, seatWind, roundWind } = input;
  const counts = countKinds(tiles), closed = melds.every(m => !m.open), win = kindOf(input.win);
  const kinds = [...new Set([...tiles, ...input.meldTiles].map(kindOf))];
  const suits = new Set(kinds.filter(k => !isHonor(k)).map(k => Math.floor(k / 9))), honors = kinds.some(isHonor);
  let best: WinScore | null = null;

  const consider = (yaku: [string, number][], limits: string[], fu: number) => {
    let result: WinScore;
    if (limits.length) {
      result = { yaku: limits.map(name => ({ name, han: 13 })), han: 13 * limits.length, fu, yakuman: limits.length, base: basePoints(13, fu, limits.length) };
    } else {
      if (!yaku.length) return;
      const all = [...tiles, ...input.meldTiles];
      const dora = all.reduce((sum, tile) => sum + input.dora.filter(k => k === kindOf(tile)).length, 0);
      const ura = input.riichi ? all.reduce((sum, tile) => sum + input.ura.filter(k => k === kindOf(tile)).length, 0) : 0;
      const red = input.reds ? all.filter(tile => RED.includes(tile)).length : 0;
      const list = [...yaku];
      if (dora) list.push(['dora', dora]);
      if (red) list.push(['red', red]);
      if (ura) list.push(['ura', ura]);
      const han = list.reduce((sum, [, n]) => sum + n, 0);
      result = { yaku: list.map(([name, n]) => ({ name, han: n })), han, fu, yakuman: 0, base: basePoints(han, fu, 0) };
    }
    if (!best || result.base > best.base || (result.base === best.base && (result.han > best.han || (result.han === best.han && result.fu > best.fu)))) best = result;
  };

  const common: [string, number][] = [];
  if (input.riichi) common.push(input.riichi === 2 ? ['doubleRiichi', 2] : ['riichi', 1]);
  if (input.riichi && input.ippatsu) common.push(['ippatsu', 1]);
  if (closed && tsumo) common.push(['tsumo', 1]);
  if (input.rinshan) common.push(['rinshan', 1]);
  if (input.chankan) common.push(['chankan', 1]);
  if (input.lastTile && !input.rinshan) common.push([tsumo ? 'haitei' : 'houtei', 1]);
  if (!kinds.some(isEdge) && (closed || input.openTanyao)) common.push(['tanyao', 1]);
  if (suits.size === 1) common.push(honors ? ['honitsu', closed ? 3 : 2] : ['chinitsu', closed ? 6 : 5]);
  const limitCommon: string[] = [];
  if (input.blessed) limitCommon.push(seatWind === 0 ? 'tenhou' : 'chiihou');
  if (!suits.size) limitCommon.push('tsuuiisou');

  if (!melds.length && thirteen(counts)) consider([], [...limitCommon, 'kokushi'], 30);
  if (!melds.length && sevenPairs(counts)) {
    const yaku: [string, number][] = [...common, ['chiitoitsu', 2]];
    if (kinds.every(isEdge)) yaku.push(['honroutou', 2]);
    consider(yaku, limitCommon, 25);
  }

  const valued = (kind: number) => Number(kind >= 31) + Number(kind === 27 + seatWind) + Number(kind === 27 + roundWind);
  for (const { pair, groups } of standard(counts)) {
    if (groups.length + melds.length !== 4) continue;
    const places = [...(pair === win ? [-1] : []), ...groups.flatMap((g, i) =>
      (g.type === 'run' ? win >= g.kind && win <= g.kind + 2 : g.kind === win) ? [i] : [])];
    for (const place of places) {
      // A triple finished by somebody's discard is not concealed.
      const sets = [...groups.map((g, i) => i === place && g.type === 'triple' && !tsumo ? { ...g, open: true } : g), ...melds];
      const runs = sets.filter(g => g.type === 'run'), blocks = sets.filter(g => g.type !== 'run');
      const hidden = blocks.filter(g => !g.open).length, quads = blocks.filter(g => g.type === 'quad').length;
      const waited = place >= 0 ? groups[place] : null;
      const narrow = !waited || (waited.type === 'run' && (win === waited.kind + 1 ||
        (win === waited.kind + 2 && waited.kind % 9 === 0) || (win === waited.kind && waited.kind % 9 === 6)));
      const pinfu = closed && runs.length === 4 && !valued(pair) && !narrow;

      let fu = 20 + (closed && !tsumo ? 10 : 0) + (tsumo && !pinfu ? 2 : 0) + (narrow ? 2 : 0) + valued(pair) * 2;
      for (const g of blocks) fu += 2 * (g.open ? 1 : 2) * (isEdge(g.kind) ? 2 : 1) * (g.type === 'quad' ? 4 : 1);
      if (fu === 20 && !closed) fu = 30;
      fu = Math.ceil(fu / 10) * 10;

      const has = (type: 'run' | 'block', kind: number) => (type === 'run' ? runs : blocks).some(g => g.kind === kind);
      const yaku = [...common], limits = [...limitCommon];
      if (pinfu) yaku.push(['pinfu', 1]);
      for (const g of blocks) {
        if (g.kind >= 31) yaku.push([['haku', 'hatsu', 'chun'][g.kind - 31], 1]);
        if (g.kind === 27 + seatWind) yaku.push(['seatWind', 1]);
        if (g.kind === 27 + roundWind) yaku.push(['roundWind', 1]);
      }
      if (closed) {
        const twins = runs.filter((g, i) => runs.findIndex(o => o.kind === g.kind) !== i).length;
        const four = runs.length === 4 && runs.every(g => runs.filter(o => o.kind === g.kind).length === 4);
        if (four || (twins === 2 && new Set(runs.map(g => g.kind)).size === 2 && runs.length === 4 && runs.every(g => runs.filter(o => o.kind === g.kind).length === 2))) yaku.push(['ryanpeikou', 3]);
        else if (twins) yaku.push(['iipeikou', 1]);
      }
      if (runs.some(g => g.kind < 9 && has('run', g.kind + 9) && has('run', g.kind + 18))) yaku.push(['sanshoku', closed ? 2 : 1]);
      if (blocks.some(g => g.kind < 9 && has('block', g.kind + 9) && has('block', g.kind + 18))) yaku.push(['sanshokuDoukou', 2]);
      if ([0, 9, 18].some(s => has('run', s) && has('run', s + 3) && has('run', s + 6))) yaku.push(['ittsu', closed ? 2 : 1]);
      const outside = isEdge(pair) && sets.every(g => g.type === 'run' ? g.kind % 9 === 0 || g.kind % 9 === 6 : isEdge(g.kind));
      if (outside && runs.length) yaku.push(honors ? ['chanta', closed ? 2 : 1] : ['junchan', closed ? 3 : 2]);
      if (outside && !runs.length) {
        if (honors) yaku.push(['honroutou', 2]);
        else limits.push('chinroutou');
      }
      if (blocks.length === 4) yaku.push(['toitoi', 2]);
      if (hidden === 3) yaku.push(['sanankou', 2]);
      if (quads === 3) yaku.push(['sankantsu', 2]);
      const dragons = blocks.filter(g => g.kind >= 31).length, winds = blocks.filter(g => g.kind >= 27 && g.kind < 31).length;
      if (dragons === 2 && pair >= 31) yaku.push(['shousangen', 2]);
      if (hidden === 4) limits.push('suuankou');
      if (quads === 4) limits.push('suukantsu');
      if (dragons === 3) limits.push('daisangen');
      if (winds === 4) limits.push('daisuushii');
      if (winds === 3 && pair >= 27 && pair < 31) limits.push('shousuushii');
      if (kinds.every(k => GREENS.includes(k))) limits.push('ryuuiisou');
      if (!melds.length && suits.size === 1 && !honors) {
        const start = [...suits][0] * 9;
        if ([3, 1, 1, 1, 1, 1, 1, 1, 3].every((n, i) => counts[start + i] >= n)) limits.push('chuuren');
      }
      consider(yaku, limits, fu);
    }
  }
  return best;
}

/** The dora shown by an indicator. */
export function doraOf(tile: number) {
  const k = kindOf(tile);
  if (k < 27) return Math.floor(k / 9) * 9 + (k % 9 + 1) % 9;
  return k < 31 ? 27 + (k - 26) % 4 : 31 + (k - 30) % 3;
}
