import assert from "node:assert/strict";
import test from "node:test";
import { validateEnvironment } from "../dist/config/environment.js";

const valid = {
  MONGODB_URI: "mongodb://127.0.0.1:27017/test",
  ACCESS_JWT_SECRET: "test-access-secret-at-least-32-characters",
  REFRESH_JWT_SECRET: "test-refresh-secret-at-least-32-characters",
};

test("MongoDB selects perabel by default, independently of the connection URI", () => {
  for (const MONGODB_URI of ["mongodb://127.0.0.1:27017/", "mongodb://127.0.0.1:27017/test", "mongodb+srv://example.invalid/?retryWrites=true"]) {
    assert.equal(validateEnvironment({ ...valid, MONGODB_URI }).MONGODB_DB_NAME, "perabel");
  }
  assert.equal(validateEnvironment({ ...valid, MONGODB_DB_NAME: "perabel_auth_test" }).MONGODB_DB_NAME, "perabel_auth_test");
  for (const name of ["", "invalid db", "invalid/db"]) {
    assert.throws(() => validateEnvironment({ ...valid, MONGODB_DB_NAME: name }), /MONGODB_DB_NAME/);
  }
});

test('Snowflake workers and administrator IDs are validated before startup', () => {
  for (const SNOWFLAKE_WORKER_ID of ['-1', '1024', '0.5', 'abc', '']) {
    assert.throws(() => validateEnvironment({ ...valid, SNOWFLAKE_WORKER_ID }), /SNOWFLAKE_WORKER_ID/);
  }
  for (const SNOWFLAKE_WORKER_ID of ['0', '1023']) {
    assert.doesNotThrow(() => validateEnvironment({ ...valid, SNOWFLAKE_WORKER_ID, ADMIN_USER_IDS: '253000000000000001' }));
  }
});

test("설정이 없거나 잘못되면 시작 전에 실패한다", () => {
  assert.throws(() => validateEnvironment({}), /MONGODB_URI/);
  assert.throws(() => validateEnvironment({ ...valid, MONGODB_URI: "https://example.com" }), /MONGODB_URI/);
  for (const name of ["ACCESS_JWT_SECRET", "REFRESH_JWT_SECRET"]) {
    for (const value of [undefined, "short", " ".repeat(40), 123]) {
      assert.throws(() => validateEnvironment({ ...valid, [name]: value }), new RegExp(name));
    }
  }
  assert.throws(() => validateEnvironment({ ...valid, REFRESH_JWT_SECRET: valid.ACCESS_JWT_SECRET }), /서로 다른/);
  assert.throws(() => validateEnvironment({ MONGODB_URI: valid.MONGODB_URI, JWT_SECRET: valid.ACCESS_JWT_SECRET }), /ACCESS_JWT_SECRET/);
  for (const PORT of ["abc", "0", "65536", "1.5"]) {
    assert.throws(() => validateEnvironment({ ...valid, PORT }), /PORT/);
  }
  assert.equal(validateEnvironment(valid).PORT, 3000);
  assert.equal(validateEnvironment({ ...valid, PORT: "4000" }).PORT, 4000);
  assert.equal(validateEnvironment(valid).TRUST_PROXY_HOPS, 0);
  assert.equal(validateEnvironment({ ...valid, TRUST_PROXY_HOPS: "1" }).TRUST_PROXY_HOPS, 1);
  for (const TRUST_PROXY_HOPS of ["abc", "-1", "1.5", "Infinity"]) {
    assert.throws(() => validateEnvironment({ ...valid, TRUST_PROXY_HOPS }), /TRUST_PROXY_HOPS/);
  }
});
