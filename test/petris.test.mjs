import "reflect-metadata";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { NestFactory } from "@nestjs/core";
import { getModelToken } from "@nestjs/mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { advanceClock, newGame, play } from "../dist/petris/block-engine.js";

/** Stacks blocks up until the game ends, one every half second. */
function stack(seed, mode) {
  let state = newGame(seed, mode), record = "", at = 0;
  while (!state.over) { at += 50; state = play(advanceClock(state, at / 100), "drop"); record += `X${(50).toString(36)}`; }
  return { score: state.score, seconds: at / 100, record: gzipSync(`${record}E0`).toString("base64") };
}
test("페트리스 랭킹은 서버가 다시 계산한 기록만 MongoDB에 남긴다", { timeout: 180000 }, async t => {
  const mongo = await MongoMemoryServer.create({ binary: { version: "8.0.17", downloadDir: ".tmp/mongodb-binaries" } });
  let app;
  t.after(async () => { try { await app?.close(); } finally { await mongo.stop(); } });
  Object.assign(process.env, {
    NODE_ENV: "test", MONGODB_DB_NAME: "perabel_petris_test", MONGODB_URI: mongo.getUri("perabel_petris_test"), PORT: "3001",
    ACCESS_JWT_SECRET: randomBytes(32).toString("hex"), REFRESH_JWT_SECRET: randomBytes(32).toString("hex"),
    GOOGLE_CLIENT_ID: "test-client", GOOGLE_CLIENT_SECRET: "test-secret", GOOGLE_REDIRECT_URI: "http://localhost:3000/api/auth/callback",
  });
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: options.body.get("code") });
    if (url === "https://openidconnect.googleapis.com/v1/userinfo") return Response.json({ sub: options.headers.Authorization.slice(7), email_verified: true });
    return realFetch(url, options);
  });
  const { AppModule } = await import("../dist/app.module.js");
  const { configureApp } = await import("../dist/app.config.js");
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  configureApp(app);
  await app.listen(0, "127.0.0.1");
  const base = await app.getUrl(), runs = app.get(getModelToken("PetrisRun")), ranks = app.get(getModelToken("PetrisRank"));
  const ask = async (path, body) => { const response = await fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: response.status, data: await response.json() }; };
  const member = async name => {
    const { data } = await ask("/auth/google", { code: name, verifier: "v".repeat(43) });
    await ask("/auth/profile", { refreshToken: data.refreshToken, nickname: name });
    return { token: data.refreshToken, id: data.user.id };
  };
  const [a, b] = [await member("first"), await member("second")];
  const begin = async (who, mode = "marathon", minutes = 10) => {
    const { status, data } = await ask("/petris/start", { refreshToken: who.token, mode, rules: 1 });
    assert.equal(status, 200);
    await runs.updateOne({ _id: data.game }, { startedAt: new Date(Date.now() - minutes * 60000) });
    return data;
  };
  const end = (who, game, record) => ask("/petris/finish", { refreshToken: who.token, game, record });

  const first = await begin(a), played = stack(first.seed, "marathon");
  assert.equal((await end(b, first.game, played.record)).status, 410, "a game belongs to one member");
  assert.deepEqual((await end(a, first.game, played.record)).data, { value: played.score, best: true, rank: 1 });
  assert.equal((await end(a, first.game, played.record)).status, 410, "every game counts once");

  const other = await begin(b);
  assert.equal((await end(b, other.game, gzipSync("X1eX1eE0").toString("base64"))).status, 400, "a game that has not ended is worth nothing");
  const quick = await begin(b, "marathon", 0);
  assert.equal((await end(b, quick.game, stack(quick.seed, "marathon").record)).status, 400, "nobody plays longer than the time that passed");
  const blown = await begin(b);
  assert.equal((await end(b, blown.game, gzipSync("X1".repeat(1_000_000)).toString("base64"))).status, 400);

  // Two first games that end at the same moment: the better one stays.
  for (let round = 0; round < 4; round++) {
    await ranks.deleteMany({ userId: b.id, mode: "blitz1" });
    const both = await Promise.all([begin(b, "blitz1"), begin(b, "blitz1")]), made = both.map(({ seed }) => stack(seed, "blitz1"));
    await Promise.all(both.map(({ game }, at) => end(b, game, made[at].record)));
    assert.equal((await ranks.findOne({ userId: b.id, mode: "blitz1" })).value, Math.max(...made.map(({ score }) => score)));
  }

  // A worse result never takes the place of a better one.
  await ranks.updateOne({ userId: a.id, mode: "marathon" }, { value: 1e6 });
  const again = await begin(a), worse = await end(a, again.game, stack(again.seed, "marathon").record);
  assert.deepEqual([worse.data.best, worse.data.rank], [false, 2]);
  await ranks.create([{ userId: a.id, mode: "sprint20", value: 31.5, at: new Date() }, { userId: b.id, mode: "sprint20", value: 28.25, at: new Date() }]);
  const seen = (await ask("/petris/ranks", { refreshToken: a.token })).data;
  assert.deepEqual(seen.top.marathon, [{ name: "first", value: 1e6, me: true }]);
  assert.deepEqual(seen.top.sprint20, [{ name: "second", value: 28.25 }, { name: "first", value: 31.5, me: true }], "the shorter race is better");
  assert.deepEqual(seen.mine, { marathon: { value: 1e6, rank: 1 }, sprint20: { value: 31.5, rank: 2 } });
  const visitor = await ask("/petris/ranks", {});
  assert.deepEqual([visitor.status, visitor.data.mine, visitor.data.top.sprint20[1]], [200, {}, { name: "first", value: 31.5 }]);

  assert.equal((await ask("/petris/start", { refreshToken: "x", mode: "marathon", rules: 1 })).status, 401);
  assert.equal((await ask("/petris/start", { refreshToken: a.token, mode: "constructor", rules: 1 })).status, 400);
  assert.equal((await ask("/petris/start", { refreshToken: a.token, mode: "marathon", rules: 0 })).status, 409);
});
