import "reflect-metadata";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { NestFactory } from "@nestjs/core";
import { JwtService } from "@nestjs/jwt";
import { getModelToken } from "@nestjs/mongoose";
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
  process.env.JWT_SECRET = randomBytes(32).toString("hex");
  process.env.PORT = "3000";

  const { AppModule } = await import("../dist/app.module.js");
  const { configureApp } = await import("../dist/app.config.js");
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  configureApp(app);
  await app.listen(0, "127.0.0.1");
  const base = await app.getUrl();
  const users = app.get(getModelToken("User"));
  const jwt = app.get(JwtService);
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

  await t.test("ping과 Scalar 명세에 인증 API가 노출된다", async () => {
    assert.equal((await request("/ping")).data, "pong");
    const { status, data } = await request("/openapi.json");
    assert.equal(status, 200);
    assert.ok(data.paths["/auth/signup"].post);
    assert.ok(data.paths["/auth/login"].post);
    assert.deepEqual(data.paths["/auth/me"].get.security, [{ bearer: [] }]);
    assert.equal(data.components.schemas.SignupDto.properties.password.minLength, 15);
    assert.equal(data.components.securitySchemes.bearer.scheme, "bearer");
    assert.equal((await request("/docs")).status, 200);
  });

  await t.test("이메일 정규화, Argon2id 저장, 비밀번호 응답 제외", async () => {
    const result = await request("/auth/signup", {
      body: { email: "  Hello@Example.com  ", password },
    });
    assert.equal(result.status, 201);
    assert.equal(result.headers.get("cache-control"), "no-store");
    signup = result.data;
    assert.equal(signup.user.email, "hello@example.com");
    assert.deepEqual(Object.keys(signup.user).sort(), ["createdAt", "email", "id"]);
    assert.equal(signup.tokenType, "Bearer");
    assert.equal(signup.expiresIn, 900);
    const stored = await users.findById(signup.user.id).select("+passwordHash").lean();
    assert.match(stored.passwordHash, /^\$argon2id\$/);
    assert.ok(await argon2.verify(stored.passwordHash, password));
    assert.equal(stored.password, undefined);
    assert.equal((await users.findById(signup.user.id).lean()).passwordHash, undefined);
  });

  await t.test("로그인 토큰으로 내 정보를 조회한다", async () => {
    const { status, data, headers } = await request("/auth/login", {
      body: { email: "HELLO@example.com ", password },
    });
    assert.equal(status, 200);
    assert.equal(headers.get("cache-control"), "no-store");
    assert.deepEqual(data.user, signup.user);
    const payload = await jwt.verifyAsync(data.accessToken);
    assert.equal(payload.sub, signup.user.id);
    assert.equal(payload.exp - payload.iat, 900);
    assert.equal(payload.passwordHash, undefined);
    const profile = await request("/auth/me", { token: data.accessToken });
    assert.equal(profile.status, 200);
    assert.equal(profile.headers.get("cache-control"), "no-store");
    assert.deepEqual(profile.data, signup.user);
  });

  await t.test("비밀번호 오류와 존재하지 않는 계정은 같은 오류를 반환한다", async () => {
    const wrongPassword = await request("/auth/login", {
      body: { email: "hello@example.com", password: "wrong-password" },
    });
    const unknownUser = await request("/auth/login", {
      body: { email: "unknown@example.com", password },
    });
    assert.equal(wrongPassword.status, 401);
    assert.equal(unknownUser.status, 401);
    assert.deepEqual(wrongPassword.data, unknownUser.data);
  });

  await t.test("잘못된 입력, 약한 비밀번호, 쿼리 객체와 추가 필드를 거부한다", async () => {
    const invalidBodies = [
      { email: "not-an-email", password },
      { email: "weak@example.com", password: "short" },
      { email: { $ne: null }, password },
      { email: "object@example.com", password: { $ne: null } },
      { email: "role@example.com", password, role: "admin" },
    ];
    for (const body of invalidBodies) {
      assert.equal((await request("/auth/signup", { body })).status, 400);
    }
    assert.equal(await users.countDocuments(), 1);
  });

  await t.test("이메일 중복 및 동시 가입에서도 계정은 하나만 생성된다", async () => {
    const duplicate = await request("/auth/signup", {
      body: { email: "HELLO@example.com", password },
    });
    assert.equal(duplicate.status, 409);
    const race = await Promise.all([
      request("/auth/signup", { body: { email: "race@example.com", password } }),
      request("/auth/signup", { body: { email: "RACE@example.com", password } }),
    ]);
    assert.deepEqual(race.map((result) => result.status).sort(), [201, 409]);
    assert.equal(await users.countDocuments({ email: "race@example.com" }), 1);
  });

  await t.test("누락·위조·만료 토큰과 잘못된 클레임을 거부한다", async () => {
    assert.equal((await request("/auth/me")).status, 401);
    const tokens = [
      "invalid-token",
      await jwt.signAsync({ sub: signup.user.id }, { secret: randomBytes(32).toString("hex") }),
      await jwt.signAsync({ sub: signup.user.id }, { expiresIn: -1 }),
      await jwt.signAsync({ sub: signup.user.id }, { audience: "another-client" }),
      await jwt.signAsync({ sub: signup.user.id }, { issuer: "another-api" }),
      await jwt.signAsync({ sub: "not-an-object-id" }),
      await jwt.signAsync({}),
    ];
    for (const token of tokens) {
      assert.equal((await request("/auth/me", { token })).status, 401);
    }
  });

  await t.test("삭제된 회원은 기존 토큰으로 정보를 조회할 수 없다", async () => {
    const user = await users.findOneAndDelete({ email: "race@example.com" });
    const token = await jwt.signAsync({ sub: user._id.toString() });
    assert.equal((await request("/auth/me", { token })).status, 401);
  });

  await t.test("반복 로그인 시도는 429로 제한된다", async () => {
    let result;
    for (let attempt = 0; attempt < 11; attempt++) {
      result = await request("/auth/login", {
        body: { email: "hello@example.com", password: "wrong" },
      });
      if (result.status === 429) break;
      assert.equal(result.status, 401);
    }
    assert.equal(result.status, 429);
    assert.ok(Number(result.headers.get("retry-after")) > 0);
  });
});
