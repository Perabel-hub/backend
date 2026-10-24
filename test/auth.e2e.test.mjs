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
    assert.ok(data.paths["/auth/refresh"].post);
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
    assert.equal(typeof signup.accessToken, "string");
    assert.equal(typeof signup.refreshToken, "string");
    assert.deepEqual(Object.keys(signup).sort(), ["accessToken", "refreshToken", "user"]);
    const stored = await users.findById(signup.user.id).select("+passwordHash").lean();
    assert.match(stored.passwordHash, /^\$argon2id\$/);
    assert.ok(await argon2.verify(stored.passwordHash, password));
    assert.equal(stored.password, undefined);
    assert.equal((await users.findById(signup.user.id).lean()).passwordHash, undefined);
  });

  await t.test("로그인 토큰으로 내 정보를 조회한다", async () => {
    const { status, data, headers } = await request("/auth/login", {
      body: { id: "HELLOUSER ", password },
    });
    assert.equal(status, 200);
    assert.equal(headers.get("cache-control"), "no-store");
    assert.deepEqual(data.user, signup.user);
    const payload = await jwt.verifyAsync(data.accessToken);
    assert.equal(payload.sub, signup.user.id);
    assert.equal(payload.type, "access");
    assert.equal(payload.exp - payload.iat, 900);
    assert.equal(payload.passwordHash, undefined);
    const profile = await request("/auth/me", { token: data.accessToken });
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
    return result.data;
  }

  const refresh = (refreshToken) => request("/auth/refresh", { body: { refreshToken } });
  const logout = (refreshToken) => request("/auth/logout", { body: { refreshToken } });
  const profile = (accessToken) => request("/auth/me", { token: accessToken });
  const claims = (token) => {
    const { iat, exp, aud, iss, ...payload } = jwt.decode(token);
    return payload;
  };

  await t.test("refreshToken은 별도 키로 서명되고 해시만 저장하며 TTL 인덱스로 정리한다", async () => {
    const access = await jwt.verifyAsync(signup.accessToken);
    const payload = await jwt.verifyAsync(signup.refreshToken, { secret: process.env.REFRESH_JWT_SECRET });
    assert.equal(payload.type, "refresh");
    assert.equal(payload.sub, signup.user.id);
    assert.equal(payload.sid, access.sid);
    assert.equal(payload.exp - payload.iat, 7 * 24 * 60 * 60);
    await assert.rejects(jwt.verifyAsync(signup.refreshToken));
    const session = await sessions.findById(payload.sid).select("+refreshTokenHash").lean();
    assert.equal(session.refreshTokenHash, createHash("sha256").update(signup.refreshToken).digest("hex"));
    assert.equal(session.expiresAt.getTime(), payload.exp * 1000);
    assert.equal(JSON.stringify(session).includes(signup.refreshToken), false);
    assert.equal((await sessions.findById(payload.sid).lean()).refreshTokenHash, undefined);
    assert.ok((await sessions.collection.indexes()).some((index) => index.key.expiresAt === 1 && index.expireAfterSeconds === 0));
  });

  await t.test("accessToken 만료 후에도 갱신하고 같은 초에도 매번 다른 토큰을 발급한다", async () => {
    const original = await login();
    const expired = await jwt.signAsync(claims(original.accessToken), { expiresIn: -1 });
    assert.equal((await profile(expired)).status, 401);
    const first = await refresh(original.refreshToken);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("cache-control"), "no-store");
    assert.deepEqual(first.data.user, signup.user);
    assert.notEqual(first.data.refreshToken, original.refreshToken);
    assert.notEqual(first.data.accessToken, original.accessToken);
    assert.equal((await profile(first.data.accessToken)).status, 200);
    const second = await refresh(first.data.refreshToken);
    assert.equal(second.status, 200);
    assert.notEqual(second.data.refreshToken, first.data.refreshToken);
    assert.equal(jwt.decode(second.data.refreshToken).sid, jwt.decode(original.refreshToken).sid);
  });

  await t.test("교체한 refreshToken을 재사용하면 해당 세션 전체를 폐기한다", async () => {
    const original = await login();
    const other = await login();
    const rotated = await refresh(original.refreshToken);
    assert.equal(rotated.status, 200);
    assert.equal((await refresh(original.refreshToken)).status, 401);
    assert.equal((await refresh(rotated.data.refreshToken)).status, 401);
    assert.equal((await profile(original.accessToken)).status, 401);
    assert.equal((await profile(rotated.data.accessToken)).status, 401);
    assert.equal((await profile(other.accessToken)).status, 200);
    assert.equal((await refresh(other.refreshToken)).status, 200);
  });

  await t.test("동시 갱신은 한 요청만 성공하고 재사용 감지로 세션을 폐기한다", async () => {
    const original = await login();
    const results = await Promise.all([refresh(original.refreshToken), refresh(original.refreshToken)]);
    assert.deepEqual(results.map(({ status }) => status).sort(), [200, 401]);
    const winner = results.find(({ status }) => status === 200).data;
    assert.equal((await profile(winner.accessToken)).status, 401);
    assert.equal((await refresh(winner.refreshToken)).status, 401);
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
    const [rotated, loggedOut] = await Promise.all([refresh(original.refreshToken), logout(original.refreshToken)]);
    assert.equal(loggedOut.status, 204);
    assert.ok([200, 401].includes(rotated.status));
    assert.equal((await profile(original.accessToken)).status, 401);
    if (rotated.status === 200) {
      assert.equal((await profile(rotated.data.accessToken)).status, 401);
      assert.equal((await refresh(rotated.data.refreshToken)).status, 401);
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
    await users.deleteOne({ _id: result.data.user.id });
    assert.equal((await profile(result.data.accessToken)).status, 401);
    assert.equal((await refresh(result.data.refreshToken)).status, 401);
  });

  await t.test("refreshToken을 Bearer 인증에, accessToken을 갱신·로그아웃에 사용할 수 없다", async () => {
    assert.equal((await profile(signup.refreshToken)).status, 401);
    assert.equal((await refresh(signup.accessToken)).status, 401);
    assert.equal((await logout(signup.accessToken)).status, 401);
    assert.equal((await profile(signup.accessToken)).status, 200);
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
        const token = await jwt.signAsync({ ...claims(signup[`${type}Token`]), ...payloadOverride }, {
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
      const token = await signer.signAsync(claims(signup[`${type}Token`]), {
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
    for (const path of ["/auth/refresh", "/auth/logout"]) {
      for (const body of [{}, { refreshToken: "" }, { refreshToken: null }, { refreshToken: { $ne: null } },
        { refreshToken: 123 }, { refreshToken: "a".repeat(4097) }, { refreshToken: signup.refreshToken, admin: true }]) {
        assert.equal((await request(path, { body })).status, 400);
      }
    }
  });

  await t.test("갱신·로그아웃 반복 요청에도 요청 제한을 적용한다", async () => {
    for (const path of ["/auth/refresh", "/auth/logout"]) {
      for (let attempt = 0; attempt < 10; attempt++) {
        assert.equal((await request(path, { body: { refreshToken: "invalid-token" } })).status, 401);
      }
      const result = await request(path, { body: { refreshToken: "invalid-token" } });
      assert.equal(result.status, 429);
      assert.ok(Number(result.headers.get("retry-after")) > 0);
    }
  });

  await t.test("반복 로그인 시도는 429로 제한된다", async () => {
    let result;
    for (let attempt = 0; attempt < 11; attempt++) {
      result = await request("/auth/login", {
        body: { id: "hellouser", password: "wrong" },
      });
      if (result.status === 429) break;
      assert.equal(result.status, 401);
    }
    assert.equal(result.status, 429);
    assert.ok(Number(result.headers.get("retry-after")) > 0);
  });
});
