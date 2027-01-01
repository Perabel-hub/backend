import { BadRequestException, ConflictException, GoneException, Injectable, type OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { randomInt, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import type { Model } from "mongoose";
import { AuthService } from "#src/auth/auth.service.js";
import { isWon, modes, type Mode } from "./block-engine.js";
import { PetrisRank, PetrisRun } from "./petris.schema.js";
import { replay } from "./replay.js";

/** The rules by which games are played again. A page with older rules plays on without a rank. */
export const RULES = 1;
const PLACES = 10, KEPT_MS = 12 * 3_600_000, RECORD_BYTES = 1_000_000;
/** The clock of the page may run a little ahead. */
const AHEAD_S = 2;
const all = Object.keys(modes) as Mode[];
const unzip = promisify(gunzip);
export type Place = { name: string; value: number; me?: true };
export type Ranks = { top: Record<Mode, Place[]>; mine: Partial<Record<Mode, { rank: number; value: number }>> };

@Injectable()
export class RanksService implements OnModuleInit {
  constructor(
    @InjectModel(PetrisRun.name) private readonly runs: Model<PetrisRun>,
    @InjectModel(PetrisRank.name) private readonly ranks: Model<PetrisRank>,
    private readonly auth: AuthService,
  ) {}
  async onModuleInit() { await Promise.all([this.runs.init(), this.ranks.init()]); }

  /** Deals a game. Only the server chooses its seed, so nobody can pick easy blocks. */
  async start(refreshToken: string, mode: string, rules: number) {
    const userId = await this.auth.memberId(refreshToken);
    if (!Object.hasOwn(modes, mode)) throw new BadRequestException("Unknown mode");
    if (rules !== RULES) throw new ConflictException("Other rules");
    const now = Date.now(), run = { _id: randomUUID(), userId, mode: mode as Mode, seed: randomInt(2 ** 32), startedAt: new Date(now), expiresAt: new Date(now + KEPT_MS) };
    await this.runs.create(run);
    return { game: run._id, seed: run.seed };
  }

  /** Plays the record of a game again and keeps what it was worth. Every game counts once. */
  async finish(refreshToken: string, game: string, packed: string) {
    const userId = await this.auth.memberId(refreshToken);
    const run = await this.runs.findOneAndDelete({ _id: game, userId, expiresAt: { $gt: new Date() } }).lean().exec();
    if (!run) throw new GoneException("Unknown game");
    let record: string;
    try { record = (await unzip(Buffer.from(packed, "base64"), { maxOutputLength: RECORD_BYTES })).toString("latin1"); } catch { throw new BadRequestException("Invalid record"); }
    const { mode } = run, end = replay(run.seed, mode, record);
    if (!end || end.elapsed > (Date.now() - run.startedAt.getTime()) / 1000 + AHEAD_S) throw new BadRequestException("Invalid record");
    const race = modes[mode].target > 0, value = race ? end.elapsed : end.score;
    if (race && !isWon(end) || value <= 0) return { value: 0, rank: 0, best: false };
    const best = await this.keep(userId, mode, value, race);
    return { value, best, rank: await this.rankOf(mode, value) };
  }
  private async keep(userId: string, mode: Mode, value: number, race: boolean) {
    const made = { value, at: new Date() };
    const improve = async () => (await this.ranks.updateOne({ userId, mode, value: race ? { $gt: value } : { $lt: value } }, { $set: made }).exec()).matchedCount > 0;
    if (await improve()) return true;
    try { await this.ranks.create({ userId, mode, ...made }); return true; }
    catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      // The member has a result already. Another game may have brought it just now, so it is compared once more.
      return improve();
    }
  }
  private async rankOf(mode: Mode, value: number) {
    return 1 + await this.ranks.countDocuments({ mode, value: modes[mode].target ? { $lt: value } : { $gt: value } }).exec();
  }

  /** The best of every mode, and where the member stands. Anybody may look. */
  async list(refreshToken?: string): Promise<Ranks> {
    const userId = refreshToken ? await this.auth.memberId(refreshToken).catch(() => null) : null;
    const [tops, own] = await Promise.all([
      Promise.all(all.map(mode => this.ranks.find({ mode }).sort({ value: modes[mode].target ? 1 : -1, at: 1 }).limit(PLACES).lean().exec())),
      userId ? this.ranks.find({ userId }).lean().exec() : [],
    ]);
    const names = await this.auth.nicknames([...new Set(tops.flat().map(({ userId }) => userId))]);
    const mine = await Promise.all(own.map(async ({ mode, value }) => [mode, { value, rank: await this.rankOf(mode, value) }] as const));
    return {
      top: Object.fromEntries(all.map((mode, at) => [mode, tops[at].map(({ userId: of, value }) => ({ name: names.get(of) ?? "", value, ...(of === userId ? { me: true as const } : {}) }))])) as Ranks["top"],
      mine: Object.fromEntries(mine.filter(([mode]) => Object.hasOwn(modes, mode))),
    };
  }
}
