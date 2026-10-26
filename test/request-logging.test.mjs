import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { Logger, Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import { configureApp } from "../dist/app.config.js";

async function startApp(t, proxyHops) {
  class TestModule {}
  Module({
    providers: [{ provide: ConfigService, useValue: new ConfigService({ TRUST_PROXY_HOPS: proxyHops }) }],
  })(TestModule);
  const app = await NestFactory.create(TestModule, { logger: false });
  t.after(() => app.close());
  const entries = [];
  t.mock.method(Logger.prototype, "log", function (message) {
    if (this.context === "HTTP") entries.push(JSON.parse(message));
  });
  configureApp(app);
  await app.listen(0, "127.0.0.1");
  return { base: await app.getUrl(), entries };
}

test("직접 요청은 전달 헤더를 무시하고 메서드·경로·접속 IP만 기록한다", async (t) => {
  const { base, entries } = await startApp(t, 0);
  const response = await fetch(`${base}/missing?token=query-secret`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer header-secret",
      "X-Forwarded-For": "198.51.100.99",
      "X-Real-IP": "198.51.100.98",
    },
    body: JSON.stringify({ password: "body-secret" }),
  });
  assert.equal(response.status, 404);
  assert.deepEqual(entries, [{ method: "POST", path: "/missing", ip: "127.0.0.1" }]);
});

test("프록시 한 대 구성에서는 Nginx가 마지막에 추가한 IP를 사용한다", async (t) => {
  const { base, entries } = await startApp(t, 1);
  const response = await fetch(`${base}/openapi.json`, {
    headers: { "X-Forwarded-For": "198.51.100.99, ::ffff:203.0.113.10" },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(entries, [{ method: "GET", path: "/openapi.json", ip: "203.0.113.10" }]);
});

test("잘못된 JSON으로 거부되는 요청도 기록한다", async (t) => {
  const { base, entries } = await startApp(t, 0);
  const response = await fetch(`${base}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{",
  });
  assert.equal(response.status, 400);
  assert.deepEqual(entries, [{ method: "POST", path: "/auth/login", ip: "127.0.0.1" }]);
});
