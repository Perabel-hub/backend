import "reflect-metadata";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { NestFactory } from "@nestjs/core";
import { JwtService } from "@nestjs/jwt";
import { getModelToken } from "@nestjs/mongoose";
import { ThrottlerStorage } from "@nestjs/throttler";
import { MongoMemoryServer } from "mongodb-memory-server-core";

const hash = token => createHash("sha256").update(token).digest("hex");
test("Google 로그인과 MongoDB 토큰 관리 HTTP 통합 테스트", { timeout: 180000 }, async t => {
  const mongo = await MongoMemoryServer.create({ binary: { version: "8.0.17", downloadDir: ".tmp/mongodb-binaries" } });
  let app;
  t.after(async () => { try { await app?.close(); } finally { await mongo.stop(); } });
  Object.assign(process.env, {
    NODE_ENV: 'test',
    MONGODB_DB_NAME: "perabel_auth_test",
    MONGODB_URI: mongo.getUri("perabel_auth_test"), ACCESS_JWT_SECRET: randomBytes(32).toString("hex"),
    REFRESH_JWT_SECRET: randomBytes(32).toString("hex"), PORT: "3001", GOOGLE_CLIENT_ID: "test-client",
    GOOGLE_CLIENT_SECRET: "test-secret", GOOGLE_REDIRECT_URI: "http://localhost:3000/api/auth/callback",
  });
  const { AppModule } = await import("../dist/app.module.js");
  const { configureApp } = await import("../dist/app.config.js");
  const realFetch = globalThis.fetch;
  const googleRequests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "https://oauth2.googleapis.com/token") {
      googleRequests.push(options);
      const code = options.body.get("code");
      if (code === "bad") return Response.json({}, { status: 400 });
      return Response.json({ access_token: code });
    }
    if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
      const subject = options.headers.Authorization.slice(7);
      return Response.json({ sub: subject, email_verified: subject !== "unverified", email: "same-email@example.test" });
    }
    return realFetch(url, options);
  });
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  configureApp(app);
  await app.listen(0, "127.0.0.1");
  const base = await app.getUrl();
  const users = app.get(getModelToken("User")), sessions = app.get(getModelToken("AuthSession")), accesses = app.get(getModelToken("AccessToken"));
  const jwt = app.get(JwtService);
  t.beforeEach(() => app.get(ThrottlerStorage).onApplicationShutdown());
  async function request(path, { body, token } = {}) {
    const response = await fetch(`${base}${path}`, { method: body === undefined ? "GET" : "POST",
      headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, headers: response.headers,
      data: response.headers.get("content-type")?.includes("application/json") ? await response.json() : await response.text() };
  }
  const google = (code = "google-member") => request("/auth/google", { body: { code, verifier: "v".repeat(43) } });
  const refresh = refreshToken => request("/auth/accessToken", { body: { refreshToken } });
  const logout = refreshToken => request("/auth/logout", { body: { refreshToken } });
  const profile = token => request("/auth/me", { token });
  const inspect = token => request("/auth/introspect", { token });
  async function login(code) {
    const result = await google(code);
    assert.equal(result.status, 200);
    const issued = await refresh(result.data.refreshToken);
    assert.equal(issued.status, 200);
    return { ...result.data, ...issued.data };
  }
  let auth;
  await t.test("닉네임은 MongoDB 계정에 저장되고 재로그인·세션 조회에서도 유지된다", async () => {
    const member = await login("nickname-member");
    const settings = (controls, userId = member.user.id) => request("/auth/block-controls", {
      body: { refreshToken: member.refreshToken, userId, controls },
    });
    const controls = {
      keys: { left: "ArrowLeft", right: "ArrowRight", turn: "ArrowUp", counter: "KeyZ", flip: "KeyA", down: "ArrowDown", drop: "Space", hold: "KeyC" },
      das: 140, arr: 20, speed: 25, volume: 45,
    };
    assert.equal((await settings()).data.controls, null);
    assert.equal((await settings(controls, "another-account")).status, 409);
    assert.equal((await settings({ ...controls, volume: 101 })).status, 400);
    assert.equal((await settings(controls)).status, 200);
    assert.deepEqual((await users.findOne({ userId: member.user.id }).lean()).blockControls, controls);
    assert.deepEqual((await settings()).data.controls, controls);
    const save = nickname => request("/auth/profile", { body: { refreshToken: member.refreshToken, nickname } });
    const result = await save("  오목 친구  ");
    assert.equal(result.status, 200);
    assert.deepEqual(result.data, { userId: member.user.id, nickname: "오목 친구" });
    assert.equal((await users.findOne({ userId: member.user.id }).lean()).nickname, "오목 친구");
    assert.equal((await profile(member.accessToken)).data.nickname, "오목 친구");
    assert.equal((await request("/auth/session", { body: { refreshToken: member.refreshToken } })).data.nickname, "오목 친구");
    assert.equal((await google("nickname-member")).data.user.nickname, "오목 친구");

    const saveBio = bio => request("/auth/profile", { body: { refreshToken: member.refreshToken, nickname: result.data.nickname, bio } });
    assert.equal((await saveBio("  오목 한 판  ")).data.bio, "오목 한 판");
    assert.equal((await save(result.data.nickname)).data.bio, "오목 한 판");
    assert.equal((await request("/auth/session", { body: { refreshToken: member.refreshToken } })).data.bio, "오목 한 판");
    for (const invalid of ["x".repeat(61), "두\n줄", null, 123]) assert.equal((await saveBio(invalid)).status, 400);
    assert.equal((await saveBio("")).data.bio, "");
    for (const nickname of ["", "   ", "x".repeat(17), "line\nbreak", {}, null]) assert.equal((await save(nickname)).status, 400);
    assert.equal((await request("/auth/profile", { body: { refreshToken: member.refreshToken, nickname: "변경", userId: "another-account" } })).status, 400);
    await logout(member.refreshToken);
    assert.equal((await save("만료된 저장")).status, 401);
    assert.equal((await users.findOne({ userId: member.user.id }).lean()).nickname, "오목 친구");
  });
  await t.test("비밀번호 API는 제거하고 Google·토큰 API를 명세에 제공한다", async () => {
    const { data } = await request("/openapi.json");
    for (const path of ["/auth/login", "/auth/signup"]) {
      assert.equal(data.paths[path], undefined);
      assert.equal((await request(path, { body: { id: "old-user", password: "old-password" } })).status, 404);
    }
    for (const path of ["/auth/google/start", "/auth/google", "/auth/accessToken", "/auth/session", "/auth/logout", "/auth/introspect", "/auth/me"]) assert.ok(data.paths[path]);
    assert.equal((await request("/docs")).status, 200);
  });
  await t.test("Google URL은 무작위 state와 S256 PKCE, 고정 callback을 사용한다", async () => {
    const first = await request("/auth/google/start", { body: {} }), second = await request("/auth/google/start", { body: {} });
    assert.equal(first.status, 200);
    const url = new URL(first.data.url);
    assert.equal(url.searchParams.get("code_challenge"), createHash("sha256").update(first.data.verifier).digest("base64url"));
    assert.equal(url.searchParams.get("state"), first.data.state);
    assert.notEqual(first.data.state, second.data.state);
    assert.equal(url.searchParams.get("redirect_uri"), process.env.GOOGLE_REDIRECT_URI);
    assert.ok(!first.data.url.includes("test-secret"));
  });
  await t.test("Google 검증 후 회원을 만들고 원문 없이 MongoDB 세션·access 토큰을 저장한다", async () => {
    auth = await login();
    assert.ok(auth.user.id);
    const session = await sessions.findById(jwt.decode(auth.refreshToken).sid).select("+refreshTokenHash").lean();
    assert.equal(session.refreshTokenHash, hash(auth.refreshToken));
    assert.ok(!JSON.stringify(session).includes(auth.refreshToken));
    const access = await accesses.findById(jwt.decode(auth.accessToken).jti).select("+tokenHash").lean();
    assert.equal(access.tokenHash, hash(auth.accessToken));
    assert.equal(access.sessionId, session._id);
    assert.equal(auth.expiresIn, 900);
    assert.equal(jwt.decode(auth.accessToken).exp - jwt.decode(auth.accessToken).iat, 900);
    assert.equal(jwt.decode(auth.refreshToken).exp - jwt.decode(auth.refreshToken).iat, 604800);
    assert.equal((await profile(auth.accessToken)).status, 200);
    assert.equal((await inspect(auth.accessToken)).data.sessionId, session._id);
    assert.equal((await request("/auth/session", { body: { refreshToken: auth.refreshToken } })).data.userId, auth.user.id);
    assert.equal(googleRequests[0].body.get("client_secret"), "test-secret");
    assert.equal(googleRequests[0].body.get("code_verifier"), "v".repeat(43));
    assert.equal((await users.findOne({ userId: auth.user.id }).lean()).passwordHash, undefined);
    assert.equal((await accesses.findById(access._id).lean()).tokenHash, undefined);
    for (const model of [sessions, accesses]) assert.ok((await model.collection.indexes()).some(index => index.key.expiresAt === 1 && index.expireAfterSeconds === 0));
  });
  await t.test("같은 Google subject는 한 회원이며 같은 이메일의 다른 subject와 연결하지 않는다", async () => {
    const again = await google(), other = await google("other-google-member");
    assert.equal(again.data.user.id, auth.user.id);
    assert.notEqual(other.data.user.id, auth.user.id);
    await Promise.all([google("concurrent"), google("concurrent")]);
    assert.equal(await users.countDocuments({ googleSubject: "concurrent" }), 1);
  });
  await t.test("코드 교환 오류·미검증 계정·클라이언트 사용자 ID·비정상 입력은 거부한다", async () => {
    for (const code of ["bad", "unverified"]) assert.equal((await google(code)).status, 401);
    for (const body of [{ code: "", verifier: "v".repeat(43) }, { code: {}, verifier: "v".repeat(43) }, { code: "code", verifier: "invalid" }, { code: "code", verifier: "v".repeat(43), userId: auth.user.id }])
      assert.equal((await request("/auth/google", { body })).status, 400);
  });
  await t.test("access 발급은 세션 수명·refresh 해시를 변경하지 않는다", async () => {
    const sid = jwt.decode(auth.refreshToken).sid;
    const before = await sessions.findById(sid).select("+refreshTokenHash").lean();
    const first = await refresh(auth.refreshToken), second = await refresh(auth.refreshToken);
    assert.equal(first.status, 200); assert.equal(second.status, 200);
    assert.notEqual(first.data.accessToken, second.data.accessToken);
    const after = await sessions.findById(sid).select("+refreshTokenHash").lean();
    assert.equal(after.refreshTokenHash, before.refreshTokenHash);
    assert.equal(+after.expiresAt, +before.expiresAt);
  });
  await t.test("등록되지 않은 access와 해시가 다른 refresh는 올바른 서명이어도 거부한다", async () => {
    const changed = type => {
      const { iat, exp, aud, iss, ...payload } = jwt.decode(auth[`${type}Token`]);
      return jwt.signAsync({ ...payload, jti: randomUUID() }, { secret: process.env[type === "access" ? "ACCESS_JWT_SECRET" : "REFRESH_JWT_SECRET"] });
    };
    assert.equal((await profile(await changed("access"))).status, 401);
    assert.equal((await refresh(await changed("refresh"))).status, 401);
    assert.equal((await profile(auth.accessToken)).status, 200);
  });
  await t.test("동시 갱신은 각각 등록되며 로그아웃은 해당 세션의 모든 토큰을 즉시 폐기한다", async () => {
    const original = await login(), other = await login();
    const issued = await Promise.all([refresh(original.refreshToken), refresh(original.refreshToken)]);
    assert.deepEqual(issued.map(result => result.status), [200, 200]);
    assert.equal((await logout(original.refreshToken)).status, 204);
    for (const token of [original.accessToken, ...issued.map(result => result.data.accessToken)]) assert.equal((await inspect(token)).status, 401);
    assert.equal((await refresh(original.refreshToken)).status, 401);
    assert.equal((await logout(original.refreshToken)).status, 204);
    assert.equal((await profile(other.accessToken)).status, 200);
    assert.equal(await accesses.countDocuments({ sessionId: jwt.decode(original.refreshToken).sid }), 0);
  });
  await t.test("로그아웃·갱신 경합으로 세션을 되살릴 수 없다", async () => {
    const original = await login();
    const [issued, revoked] = await Promise.all([refresh(original.refreshToken), logout(original.refreshToken)]);
    assert.equal(revoked.status, 204);
    if (issued.status === 200) assert.equal((await inspect(issued.data.accessToken)).status, 401);
    assert.equal((await refresh(original.refreshToken)).status, 401);
  });
  await t.test("TTL 청소 전에도 세션·access 만료와 개별 access 폐기를 검사한다", async () => {
    const original = await login();
    await accesses.updateOne({ _id: jwt.decode(original.accessToken).jti }, { $set: { expiresAt: new Date(0) } });
    assert.equal((await inspect(original.accessToken)).status, 401);
    const issued = await refresh(original.refreshToken);
    assert.equal(issued.status, 200);
    await sessions.updateOne({ _id: jwt.decode(original.refreshToken).sid }, { $set: { expiresAt: new Date(0) } });
    assert.equal((await inspect(issued.data.accessToken)).status, 401);
    assert.equal((await refresh(original.refreshToken)).status, 401);
  });
  await t.test("삭제된 회원과 이전 비밀번호 회원 세션은 접근할 수 없다", async () => {
    const original = await login("deleted-subject");
    await users.deleteOne({ userId: original.user.id });
    assert.equal((await profile(original.accessToken)).status, 401);
    assert.equal((await refresh(original.refreshToken)).status, 401);
    const legacy = await login("legacy-subject");
    await users.updateOne({ userId: legacy.user.id }, { $unset: { googleSubject: 1 } });
    assert.equal((await profile(legacy.accessToken)).status, 401);
    assert.equal((await refresh(legacy.refreshToken)).status, 401);
  });
  await t.test("토큰 유형을 혼용하거나 인증 없이 접근할 수 없다", async () => {
    assert.equal((await profile()).status, 401);
    assert.equal((await inspect()).status, 401);
    assert.equal((await profile(auth.refreshToken)).status, 401);
    assert.equal((await refresh(auth.accessToken)).status, 401);
    assert.equal((await logout(auth.accessToken)).status, 401);
  });
  for (const [name, overrides, options] of [
    ["위조 서명", {}, { secret: randomBytes(32).toString("hex") }], ["만료", {}, { expiresIn: -1 }],
    ["다른 대상", {}, { audience: "other" }], ["다른 발급자", {}, { issuer: "other" }],
    ["다른 알고리즘", {}, { algorithm: "HS384" }], ["잘못된 사용자", { sub: "invalid" }, {}],
    ["누락된 세션", { sid: undefined }, {}], ["누락된 토큰 ID", { jti: undefined }, {}], ["잘못된 유형", { type: "other" }, {}],
  ]) await t.test(`${name}은 인증과 갱신에서 거부한다`, async () => {
    for (const type of ["access", "refresh"]) {
      const { iat, exp, aud, iss, ...payload } = jwt.decode(auth[`${type}Token`]);
      const token = await jwt.signAsync({ ...payload, ...overrides }, { secret: process.env[type === "access" ? "ACCESS_JWT_SECRET" : "REFRESH_JWT_SECRET"], ...options });
      assert.equal((type === "access" ? await inspect(token) : await refresh(token)).status, 401);
    }
  });
  await t.test("부적절한 refresh 본문과 로그인 남용을 차단한다", async () => {
    for (const body of [{}, { refreshToken: {} }, { refreshToken: "" }, { refreshToken: "a".repeat(4097) }, { refreshToken: auth.refreshToken, admin: true }]) assert.equal((await request("/auth/accessToken", { body })).status, 400);
    let result;
    for (let i = 0; i < 300; i++) result = await google("bad");
    assert.equal(result.status, 401);
    result = await google("bad");
    assert.equal(result.status, 429);
    assert.ok(Number(result.headers.get("retry-after")) > 0);
  });
  await t.test("같은 서버를 거쳐도 요청 제한은 로그인 세션별로 적용한다", async () => {
    const [first, second] = [(await google("throttle-a")).data, (await google("throttle-b")).data];
    for (let i = 0; i < 120; i++) assert.equal((await refresh(first.refreshToken)).status, 200);
    assert.equal((await refresh(first.refreshToken)).status, 429);
    assert.equal((await refresh(second.refreshToken)).status, 200);
    // Forged tokens share the sender's IP allowance and cannot use up a real session's.
    for (let i = 0; i < 121; i++) await refresh(`${i}.forged.token`);
    assert.equal((await refresh("another.forged.token")).status, 429);
    assert.equal((await refresh(second.refreshToken)).status, 200);
  });
});
