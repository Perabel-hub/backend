import assert from "node:assert/strict";
import test from "node:test";
import { validateEnvironment } from "../dist/config/environment.js";

const valid = {
  MONGODB_URI: "mongodb://127.0.0.1:27017/test",
  JWT_SECRET: "test-only-secret-at-least-32-characters",
};

test("설정이 없거나 잘못되면 시작 전에 실패한다", () => {
  assert.throws(() => validateEnvironment({}), /MONGODB_URI/);
  assert.throws(() => validateEnvironment({ ...valid, MONGODB_URI: "https://example.com" }), /MONGODB_URI/);
  assert.throws(() => validateEnvironment({ ...valid, JWT_SECRET: "short" }), /JWT_SECRET/);
  assert.throws(() => validateEnvironment({ ...valid, JWT_SECRET: " ".repeat(40) }), /JWT_SECRET/);
  for (const PORT of ["abc", "0", "65536", "1.5"]) {
    assert.throws(() => validateEnvironment({ ...valid, PORT }), /PORT/);
  }
  assert.equal(validateEnvironment(valid).PORT, 3001);
  assert.equal(validateEnvironment({ ...valid, PORT: "4000" }).PORT, 4000);
});
