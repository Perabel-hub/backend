import "reflect-metadata";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { NestFactory } from "@nestjs/core";
import { JwtService } from "@nestjs/jwt";
import { getModelToken } from "@nestjs/mongoose";
import { ThrottlerStorage } from "@nestjs/throttler";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import * as argon2 from "argon2";

test("MongoDB 회원가입·로그인 HTTP 통합 테스트", { timeout: 180000 }, async (t) => {
  const mongo = await MongoMemoryServer.create({
    binary: { version: "8.0.17", downloadDir: ".tmp/mongodb-binaries" },
  });
  let app;
  t.after(async () => {
    try {
      await app?.close();
    } finally {
      await mongo.stop();
    }
  });
  process.env.MONGODB_URI = mongo.getUri("perabel_auth_test");
  process.env.ACCESS_JWT_SECRET = randomBytes(32).toString("hex");
  process.env.REFRESH_JWT_SECRET = randomBytes(32).toString("hex");
  process.env.PORT = "3000";

  const { AppModule } = await import("../dist/app.module.js");
  const { configureApp } = await import("../dist/app.config.js");
  const { TossService } = await import("../dist/toss/toss.service.js");
  // Auth tests must not request real third-party tokens during app initialization.
  t.mock.method(TossService.prototype, "onModuleInit", async () => {});
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  configureApp(app);
  await app.listen(0, "127.0.0.1");
  const base = await app.getUrl();
  const users = app.get(getModelToken("User"));
  const jwt = app.get(JwtService);
  const sessions = app.get(getModelToken("AuthSession"));
  t.beforeEach(() => app.get(ThrottlerStorage).onApplicationShutdown());
  const password = "CorrectHorseBatteryStaple1!";
  let signup;
  let auth;

  async function request(path, { body, token } = {}) {
    const response = await fetch(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = response.headers.get("content-type")?.includes("application/json")
      ? await response.json()
      : await response.text();
    return { status: response.status, data, headers: response.headers };
  }

  await t.test("Scalar 명세에 인증 API가 노출된다", async () => {
    const { status, data } = await request("/openapi.json");
    assert.equal(status, 200);
    assert.ok(data.paths["/auth/signup"].post);
    assert.ok(data.paths["/auth/login"].post);
    assert.ok(data.paths["/auth/accessToken"].post);
    assert.equal(data.paths["/auth/token"], undefined);
    assert.equal(data.paths["/auth/refresh"], undefined);
    assert.equal(data.paths["/auth/login"].post.responses["200"].content["application/json"].schema.$ref,
      "#/components/schemas/SessionResponseDto");
    assert.equal(data.paths["/auth/signup"].post.responses["201"].content["application/json"].schema.$ref,
      "#/components/schemas/SignupResponseDto");
    assert.equal(data.components.schemas.SessionResponseDto.properties.accessToken, undefined);
    assert.deepEqual(data.components.schemas.SessionResponseDto.required.sort(), ["refreshToken", "user"]);
    assert.equal(data.paths["/auth/accessToken"].post.responses["200"].content["application/json"].schema.$ref,
      "#/components/schemas/AccessTokenResponseDto");
    assert.deepEqual(data.components.schemas.AccessTokenResponseDto.required, ["accessToken"]);
    assert.ok(data.paths["/auth/logout"].post.responses["204"]);
    assert.deepEqual(data.paths["/auth/me"].get.security, [{ bearer: [] }]);
    assert.equal(data.components.schemas.SignupDto.properties.password.minLength, 8);
    assert.equal(data.components.securitySchemes.bearer.scheme, "bearer");
    assert.equal((await request("/docs")).status, 200);
  });

  await t.test("아이디 정규화, Argon2id 저장, 비밀번호 응답 제외", async () => {
    const result = await request("/auth/signup", {
      body: { id: "  HelloUser  ", password },
    });
    assert.equal(result.status, 201);
    assert.equal(result.headers.get("cache-control"), "no-store");
    signup = result.data;
    assert.equal(signup.user.userId, "hellouser");
    assert.deepEqual(Object.keys(signup.user).sort(), ["createdAt", "id", "userId"]);
    assert.equal(signup.accessToken, undefined);
    assert.equal(signup.refreshToken, undefined);
    assert.deepEqual(Object.keys(signup), ["user"]);
    assert.equal(await sessions.countDocuments(), 0);
    const stored = await users.findById(signup.user.id).select("+passwordHash").lean();
    assert.match(stored.passwordHash, /^\$argon2id\$/);
    assert.ok(await argon2.verify(stored.passwordHash, password));
    assert.equal(stored.password, undefined);
    assert.equal((await users.findById(signup.user.id).lean()).passwordHash, undefined);
  });

  await t.test("로그인은 refreshToken만 발급하고 별도 API에서 accessToken을 받아 내 정보를 조회한다", async () => {
    const { status, data, headers } = await request("/auth/login", {
      body: { id: "HELLOUSER ", password },
    });
    assert.equal(status, 200);
    assert.equal(headers.get("cache-control"), "no-store");
    assert.deepEqual(data.user, signup.user);
    assert.deepEqual(Object.keys(data).sort(), ["refreshToken", "user"]);
    assert.equal((await request("/auth/me", { token: data.refreshToken })).status, 401);
    const issued = await request("/auth/accessToken", { body: { refreshToken: data.refreshToken } });
    assert.equal(issued.status, 200);
    assert.equal(issued.headers.get("cache-control"), "no-store");
    assert.deepEqual(Object.keys(issued.data), ["accessToken"]);
    auth = { ...data, ...issued.data };
    const payload = await jwt.verifyAsync(issued.data.accessToken);
    assert.equal(payload.sub, signup.user.id);
    assert.equal(payload.sid, jwt.decode(data.refreshToken).sid);
    assert.equal(payload.type, "access");
    assert.equal(payload.exp - payload.iat, 900);
    assert.equal(payload.passwordHash, undefined);
    const profile = await request("/auth/me", { token: issued.data.accessToken });
    assert.equal(profile.status, 200);
    assert.equal(profile.headers.get("cache-control"), "no-store");
    assert.deepEqual(profile.data, signup.user);
  });

  await t.test("비밀번호 오류와 존재하지 않는 계정은 같은 오류를 반환한다", async () => {
    const wrongPassword = await request("/auth/login", {
      body: { id: "hellouser", password: "wrong-password" },
    });
    const unknownUser = await request("/auth/login", {
      body: { id: "unknown@example.com", password },
    });
    assert.equal(wrongPassword.status, 401);
    assert.equal(unknownUser.status, 401);
    assert.deepEqual(wrongPassword.data, unknownUser.data);
  });

  await t.test("잘못된 입력, 약한 비밀번호, 쿼리 객체와 추가 필드를 거부한다", async () => {
    const invalidBodies = [
      { id: "short", password },
      { id: "weak@example.com", password: "short" },
      { id: { $ne: null }, password },
      { id: "object@example.com", password: { $ne: null } },
      { id: "role@example.com", password, role: "admin" },
    ];
    for (const body of invalidBodies) {
      assert.equal((await request("/auth/signup", { body })).status, 400);
    }
    assert.equal(await users.countDocuments(), 1);
  });

  await t.test("아이디 중복 및 동시 가입에서도 계정은 하나만 생성된다", async () => {
    const duplicate = await request("/auth/signup", {
      body: { id: "HELLOUSER", password },
    });
    assert.equal(duplicate.status, 409);
    const race = await Promise.all([
      request("/auth/signup", { body: { id: "race@example.com", password } }),
      request("/auth/signup", { body: { id: "RACE@example.com", password } }),
    ]);
    assert.deepEqual(race.map((result) => result.status).sort(), [201, 409]);
    assert.equal(await users.countDocuments({ userId: "race@example.com" }), 1);
  });

  async function login() {
    const result = await request("/auth/login", { body: { id: "hellouser", password } });
    assert.equal(result.status, 200);
    assert.deepEqual(Object.keys(result.data).sort(), ["refreshToken", "user"]);
    const issued = await refresh(result.data.refreshToken);
    assert.equal(issued.status, 200);
    return { ...result.data, ...issued.data };
  }

  const refresh = (refreshToken) => request("/auth/accessToken", { body: { refreshToken } });
  const logout = (refreshToken) => request("/auth/logout", { body: { refreshToken } });
  const profile = (accessToken) => request("/auth/me", { token: accessToken });
  const claims = (token) => {
    const { iat, exp, aud, iss, ...payload } = jwt.decode(token);
    return payload;
  };

  await t.test("refreshToken은 별도 키로 서명되고 해시만 저장하며 TTL 인덱스로 정리한다", async () => {
    const payload = await jwt.verifyAsync(auth.refreshToken, { secret: process.env.REFRESH_JWT_SECRET });
    assert.equal(payload.type, "refresh");
    assert.equal(payload.sub, signup.user.id);
    assert.equal(payload.exp - payload.iat, 7 * 24 * 60 * 60);
    await assert.rejects(jwt.verifyAsync(auth.refreshToken));
    const session = await sessions.findById(payload.sid).select("+refreshTokenHash").lean();
    assert.equal(session.refreshTokenHash, createHash("sha256").update(auth.refreshToken).digest("hex"));
    assert.equal(session.expiresAt.getTime(), payload.exp * 1000);
    assert.equal(JSON.stringify(session).includes(auth.refreshToken), false);
    assert.equal((await sessions.findById(payload.sid).lean()).refreshTokenHash, undefined);
    assert.ok((await sessions.collection.indexes()).some((index) => index.key.expiresAt === 1 && index.expireAfterSeconds === 0));
  });

  await t.test("access 발급은 refresh 해시와 로그인 시 정해진 만료 시각을 변경하지 않는다", async () => {
    const sid = jwt.decode(auth.refreshToken).sid;
    const before = await sessions.findById(sid).select("+refreshTokenHash").lean();
    // Give the stored expiry an earlier value to detect accidental lifetime extension.
    const expiresAt = new Date(before.expiresAt.getTime() - 60000);
    await sessions.updateOne({ _id: sid }, { $set: { expiresAt } });
    for (let i = 0; i < 3; i++) {
      const issued = await refresh(auth.refreshToken);
      assert.equal(issued.status, 200);
      assert.deepEqual(Object.keys(issued.data), ["accessToken"]);
      assert.equal((await profile(issued.data.accessToken)).status, 200);
    }
    const after = await sessions.findById(sid).select("+refreshTokenHash").lean();
    assert.equal(after.refreshTokenHash, before.refreshTokenHash);
    assert.equal(after.expiresAt.getTime(), expiresAt.getTime());
  });

  await t.test("최초 access 발급 전에도 로그아웃하면 발급할 수 없다", async () => {
    const result = await request("/auth/login", { body: { id: "hellouser", password } });
    assert.equal(result.status, 200);
    assert.equal((await logout(result.data.refreshToken)).status, 204);
    assert.equal((await refresh(result.data.refreshToken)).status, 401);
  });

  await t.test("저장된 해시와 다른 refresh는 거부하고 원래 세션은 유지한다", async () => {
    const original = await login();
    const wrong = await jwt.signAsync({ ...claims(original.refreshToken), jti: randomUUID() }, {
      secret: process.env.REFRESH_JWT_SECRET,
    });
    assert.equal((await refresh(wrong)).status, 401);
    assert.equal((await profile(original.accessToken)).status, 200);
    assert.equal((await refresh(original.refreshToken)).status, 200);
  });

  await t.test("기존 token과 refresh 경로는 제거되어 404를 반환한다", async () => {
    for (const path of ["/auth/token", "/auth/refresh"]) {
      assert.equal((await request(path, { body: { refreshToken: auth.refreshToken } })).status, 404);
    }
  });

  await t.test("accessToken 만료 후 같은 refresh로 갱신하고 매번 다른 access를 발급한다", async () => {
    const original = await login();
    const expired = await jwt.signAsync(claims(original.accessToken), { expiresIn: -1 });
    assert.equal((await profile(expired)).status, 401);
    const first = await refresh(original.refreshToken);
    const second = await refresh(original.refreshToken);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(first.headers.get("cache-control"), "no-store");
    assert.deepEqual(Object.keys(first.data), ["accessToken"]);
    assert.notEqual(first.data.accessToken, original.accessToken);
    assert.notEqual(second.data.accessToken, first.data.accessToken);
    for (const token of [original.accessToken, first.data.accessToken, second.data.accessToken]) {
      assert.equal((await profile(token)).status, 200);
      const payload = jwt.decode(token);
      assert.equal(payload.sid, jwt.decode(original.refreshToken).sid);
      assert.equal(payload.exp - payload.iat, 900);
    }
  });

  await t.test("같은 refresh로 발급한 모든 access는 로그아웃 후 사용할 수 없다", async () => {
    const original = await login();
    const first = await refresh(original.refreshToken);
    const second = await refresh(original.refreshToken);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal((await logout(original.refreshToken)).status, 204);
    for (const token of [original.accessToken, first.data.accessToken, second.data.accessToken]) {
      assert.equal((await profile(token)).status, 401);
    }
    assert.equal((await refresh(original.refreshToken)).status, 401);
  });

  await t.test("같은 refresh로 동시에 발급해도 모두 성공하며 세션을 유지한다", async () => {
    const original = await login();
    const results = await Promise.all([refresh(original.refreshToken), refresh(original.refreshToken)]);
    assert.deepEqual(results.map(({ status }) => status), [200, 200]);
    assert.notEqual(results[0].data.accessToken, results[1].data.accessToken);
    for (const result of results) assert.equal((await profile(result.data.accessToken)).status, 200);
    assert.equal((await refresh(original.refreshToken)).status, 200);
  });

  await t.test("로그아웃은 해당 세션만 즉시 폐기하고 반복 요청에도 204를 반환한다", async () => {
    const original = await login();
    const other = await login();
    const result = await logout(original.refreshToken);
    assert.equal(result.status, 204);
    assert.equal(result.data, "");
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert.equal((await logout(original.refreshToken)).status, 204);
    assert.equal((await profile(original.accessToken)).status, 401);
    assert.equal((await refresh(original.refreshToken)).status, 401);
    assert.equal((await profile(other.accessToken)).status, 200);
  });

  await t.test("로그아웃과 갱신이 동시에 실행되어도 세션이 되살아나지 않는다", async () => {
    const original = await login();
    const [issued, loggedOut] = await Promise.all([refresh(original.refreshToken), logout(original.refreshToken)]);
    assert.equal(loggedOut.status, 204);
    assert.ok([200, 401].includes(issued.status));
    assert.equal((await profile(original.accessToken)).status, 401);
    if (issued.status === 200) {
      assert.equal((await profile(issued.data.accessToken)).status, 401);
      assert.equal((await refresh(original.refreshToken)).status, 401);
    }
    assert.equal(await sessions.findById(jwt.decode(original.refreshToken).sid), null);
  });

  await t.test("DB 세션이 만료되면 TTL 삭제 전에도 두 토큰을 거부한다", async () => {
    const original = await login();
    await sessions.updateOne({ _id: jwt.decode(original.refreshToken).sid }, { $set: { expiresAt: new Date(0) } });
    assert.equal((await profile(original.accessToken)).status, 401);
    assert.equal((await refresh(original.refreshToken)).status, 401);
  });

  await t.test("삭제된 회원은 기존 accessToken과 refreshToken을 사용할 수 없다", async () => {
    const result = await request("/auth/login", { body: { id: "race@example.com", password } });
    assert.equal(result.status, 200);
    const issued = await refresh(result.data.refreshToken);
    assert.equal(issued.status, 200);
    await users.deleteOne({ _id: result.data.user.id });
    assert.equal((await profile(issued.data.accessToken)).status, 401);
    assert.equal((await refresh(result.data.refreshToken)).status, 401);
  });

  await t.test("refreshToken을 Bearer 인증에, accessToken을 갱신·로그아웃에 사용할 수 없다", async () => {
    assert.equal((await profile(auth.refreshToken)).status, 401);
    assert.equal((await refresh(auth.accessToken)).status, 401);
    assert.equal((await logout(auth.accessToken)).status, 401);
    assert.equal((await profile(auth.accessToken)).status, 200);
  });

  for (const [name, payloadOverride, options] of [
    ["위조 서명", {}, { secret: randomBytes(32).toString("hex") }],
    ["만료", {}, { expiresIn: -1 }],
    ["다른 대상", {}, { audience: "another-client" }],
    ["다른 발급자", {}, { issuer: "another-api" }],
    ["다른 알고리즘", {}, { algorithm: "HS384" }],
    ["잘못된 사용자 ID", { sub: "not-an-object-id" }, {}],
    ["없는 세션", { sid: randomUUID() }, {}],
    ["누락된 세션", { sid: undefined }, {}],
    ["누락된 토큰 ID", { jti: undefined }, {}],
    ["누락된 토큰 유형", { type: undefined }, {}],
    ["서명키와 다른 토큰 유형", { type: "other" }, {}],
  ]) {
    await t.test(`${name} 토큰을 인증·갱신·로그아웃에서 거부한다`, async () => {
      for (const type of ["access", "refresh"]) {
        const token = await jwt.signAsync({ ...claims(auth[`${type}Token`]), ...payloadOverride }, {
          secret: type === "access" ? process.env.ACCESS_JWT_SECRET : process.env.REFRESH_JWT_SECRET,
          ...options,
        });
        assert.equal((type === "access" ? await profile(token) : await refresh(token)).status, 401);
        // Logout is intentionally idempotent for correctly signed, already removed sessions.
        if (type === "refresh" && name !== "없는 세션") assert.equal((await logout(token)).status, 401);
      }
    });
  }

  await t.test("만료 클레임이 없는 토큰과 손상된 문자열은 거부한다", async () => {
    const signer = new JwtService();
    assert.equal((await request("/auth/me")).status, 401);
    for (const type of ["access", "refresh"]) {
      const token = await signer.signAsync(claims(auth[`${type}Token`]), {
        secret: type === "access" ? process.env.ACCESS_JWT_SECRET : process.env.REFRESH_JWT_SECRET,
        algorithm: "HS256", issuer: "perabel-api", audience: "perabel-client",
      });
      assert.equal((type === "access" ? await profile(token) : await refresh(token)).status, 401);
    }
    assert.equal((await profile("invalid-token")).status, 401);
    assert.equal((await refresh("invalid-token")).status, 401);
    assert.equal((await logout("invalid-token")).status, 401);
  });

  await t.test("갱신·로그아웃 본문의 누락·객체·추가 필드·과도한 길이를 거부한다", async () => {
    for (const path of ["/auth/accessToken", "/auth/logout"]) {
      app.get(ThrottlerStorage).onApplicationShutdown();
      for (const body of [{}, { refreshToken: "" }, { refreshToken: null }, { refreshToken: { $ne: null } },
        { refreshToken: 123 }, { refreshToken: "a".repeat(4097) }, { refreshToken: auth.refreshToken, admin: true }]) {
        assert.equal((await request(path, { body })).status, 400);
      }
    }
  });

  await t.test("갱신·로그아웃 반복 요청에도 요청 제한을 적용한다", async () => {
    for (const path of ["/auth/accessToken", "/auth/logout"]) {
      app.get(ThrottlerStorage).onApplicationShutdown();
      for (let attempt = 0; attempt < 10; attempt++) {
        assert.equal((await request(path, { body: { refreshToken: "invalid-token" } })).status, 401);
      }
      const result = await request(path, { body: { refreshToken: "invalid-token" } });
      assert.equal(result.status, 429);
      assert.ok(Number(result.headers.get("retry-after")) > 0);
    }
  });

  await t.test("refresh JWT 만료는 세션이 남아 있어도 거부하고 세션을 변경하지 않는다", async () => {
    const original = await login();
    const expired = await jwt.signAsync(claims(original.refreshToken), {
      secret: process.env.REFRESH_JWT_SECRET, expiresIn: -1,
    });
    const sid = jwt.decode(original.refreshToken).sid;
    await sessions.updateOne({ _id: sid }, {
      $set: { refreshTokenHash: createHash("sha256").update(expired).digest("hex") },
    });
    assert.equal((await refresh(expired)).status, 401);
    assert.ok(await sessions.exists({ _id: sid }));
  });

  await t.test("반복 로그인 시도는 429로 제한된다", async () => {
    let result;
    for (let attempt = 0; attempt < 11; attempt++) {
      result = await request("/auth/login", {
        body: { id: "hellouser", password: "wrong-password" },
      });
      if (result.status === 429) break;
      assert.equal(result.status, 401);
    }
    assert.equal(result.status, 429);
    assert.ok(Number(result.headers.get("retry-after")) > 0);
  });
});
