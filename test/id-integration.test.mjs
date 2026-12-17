import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { test } from 'node:test';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const decorator = () => () => {};
const common = { Injectable: decorator, Optional: decorator, BadRequestException: Error, UnauthorizedException: Error, ServiceUnavailableException: Error };
function load(file, dependencies = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
  }).outputText, {
    exports, process, Date, Buffer, structuredClone, AbortSignal, URL, URLSearchParams,
    fetch: async url => Response.json(String(url).includes('/token') ? { access_token: 'google-token' } : { sub: 'google-subject', email_verified: true }),
    require(name) {
      if (name in dependencies) return dependencies[name];
      if (name === '@nestjs/common') return common;
      if (name.startsWith('node:')) return require(name);
      throw new Error(`Unexpected dependency: ${name}`);
    },
  });
  return exports;
}
const ids = load('../src/ids/snowflake.ts');
const tokenClaims = load('../src/auth/auth-token.ts');

test('worker configuration fails closed and socket authentication accepts Snowflake account IDs', async () => {
  const { validateEnvironment } = load('../src/config/environment.ts');
  const config = { MONGODB_URI: 'mongodb://localhost/test', ACCESS_JWT_SECRET: 'a'.repeat(32), REFRESH_JWT_SECRET: 'b'.repeat(32) };
  for (const worker of ['', '-1', '1024', '0.1', 'invalid']) {
    assert.throws(() => validateEnvironment({ ...config, SNOWFLAKE_WORKER_ID: worker }), /SNOWFLAKE_WORKER_ID/);
  }
  assert.doesNotThrow(() => validateEnvironment({ ...config, SNOWFLAKE_WORKER_ID: '1023', ADMIN_USER_IDS: '253000000000000001' }));
  const { BackendTokenVerifier } = load('../src/auth/backend-token-verifier.ts');
  const identity = { authenticated: true, userId: '253000000000000001', sessionId: '12345678-1234-4123-8123-123456789abc', expiresAt: Date.now() + 60000 };
  const verifier = new BackendTokenVerifier({ introspect: async () => identity });
  assert.equal((await verifier.verify('header.payload.signature')).userId, identity.userId);
});

function roomsService() {
  const emptyEngine = class {};
  const { RoomsService } = load('../src/rooms/rooms.service.ts', {
    '../ids/snowflake.js': ids,
    '../games/gomoku/gomoku-seats.js': load('../src/games/gomoku/gomoku-seats.ts'),
    '../games/gomoku/gomoku.engine.js': { GomokuEngine: emptyEngine },
    '../games/poker/poker.engine.js': { PokerEngine: emptyEngine },
    '../games/board/board.engine.js': { BoardEngine: emptyEngine },
    '../games/catalog.js': { isGameType: value => value === 'gomoku' },
  });
  return new RoomsService();
}

test("spectator joins the selected empty seat without displacing another player", () => {
  const service = roomsService();
  const room = service.create("seats", "a", 4, "gomoku");
  const code = room.roomCode;
  service.join(code, "b");
  service.changeRole(code, "a", "spectator", "b");
  service.changeRole(code, "a", "spectator");
  assert.throws(() => service.changeRole(code, "b", "player", "a", 1));
  assert.throws(() => service.changeRole(code, "b", "player", "b", 3));
  service.changeRole(code, "b", "player", "b", 2);
  assert.deepEqual([...room.gomokuSeats], [null, "b"]);
  assert.throws(() => service.changeRole(code, "a", "player", "a", 2));
  assert.deepEqual([...room.spectatorIds], ["a"]);
  service.changeRole(code, "a", "player", "a", 1);
  assert.deepEqual([...room.players], ["a", "b"]);
});

test('new room IDs and server chat IDs share the Snowflake generator across services', () => {
  const a = roomsService(), b = roomsService();
  const room = a.create('first', 'host', 2, 'gomoku');
  const other = b.create('second', 'host', 2, 'gomoku');
  const message = a.chat(room.roomCode, 'host', 'hello', 'request-1').message;
  assert.equal(room.id, room.roomCode);
  for (const id of [room.id, other.id, message.id]) assert.equal(ids.isSnowflakeId(id), true);
  assert.equal(new Set([room.id, other.id, message.id]).size, 3);
  assert.equal(a.chat(room.roomCode, 'host', 'hello', 'request-1').message.id, message.id);
});

test('new accounts use public Snowflakes through profiles, sessions and JWT subjects while legacy accounts work', async () => {
  const queries = [], signed = [], savedSessions = [], savedAccess = [];
  let user = { _id: { toString: () => 'a'.repeat(24) }, userId: 'google_legacy', createdAt: new Date() };
  let claims = { sub: 'a'.repeat(24), sid: '12345678-1234-4123-8123-123456789abc', jti: '12345678-1234-4123-8123-123456789abc', type: 'refresh', exp: 2000000000 };
  const users = {
    findOne(query) { queries.push(query); return { exec: async () => user }; },
    exists(query) { queries.push(query); return Promise.resolve({ _id: user._id }); },
    findOneAndUpdate(query, update) {
      if (update.$setOnInsert) user = { ...user, userId: update.$setOnInsert.userId };
      return { exec: async () => user };
    },
  };
  const { AuthService } = load('../src/auth/auth.service.ts', {
    '../ids/snowflake.js': ids, './auth-token.js': tokenClaims,
    './admin.guard.js': { adminUserIds: () => [user.userId] },
    '@nestjs/mongoose': { InjectModel: decorator },
    '#src/users/user.schema.js': { User: class User {} },
    './auth-session.schema.js': { AuthSession: class AuthSession {} },
    './access-token.schema.js': { AccessToken: class AccessToken {} },
    '#src/constants.js': { REFRESH_TOKEN_TTL_SECONDS: 604800, ACCESS_TOKEN_TTL_SECONDS: 900 },
  });
  const auth = new AuthService(users, {
    findOne: () => ({ exec: async () => ({ expiresAt: new Date(Date.now() + 60000) }) }),
    create: async value => savedSessions.push(value),
  }, {
    create: async value => savedAccess.push(value),
    exists: async () => ({ _id: 'access' }),
  }, {
    verifyAsync: async () => claims,
    signAsync: async payload => { signed.push(payload); return 'signed-refresh'; },
    decode: () => ({ exp: Math.floor(Date.now() / 1000) + 60 }),
  }, {
    get: name => ({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_REDIRECT_URI: 'https://app.test/callback' })[name],
    getOrThrow: () => 'secret',
  });
  assert.equal((await auth.me(claims.sub)).id, claims.sub);
  assert.equal((await auth.session('legacy')).userId, claims.sub);
  assert.equal(queries[0]._id, claims.sub);
  const result = await auth.google('code', 'v'.repeat(43));
  assert.equal(ids.isSnowflakeId(result.user.id), true);
  assert.equal(result.user.id, result.user.userId);
  assert.equal(signed[0].sub, result.user.id);
  assert.equal(savedSessions[0].userId, result.user.id);
  claims = { ...claims, sub: result.user.id };
  assert.equal(tokenClaims.isAuthTokenPayload(claims, 'refresh'), true);
  assert.equal((await auth.me(result.user.id)).id, result.user.id);
  assert.equal(queries.at(-1).userId, result.user.id);
  assert.equal((await auth.session('new')).isAdmin, true);
  await auth.issueAccessToken('new');
  assert.equal(savedAccess[0].userId, result.user.id);
  assert.equal(signed.at(-1).sub, result.user.id);
  claims = { ...claims, type: 'access' };
  assert.equal((await auth.introspect('access')).userId, result.user.id);
  assert.equal(queries.at(-1).userId, result.user.id);
});
