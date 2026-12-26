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
    exports, process, Date, Error, Buffer, structuredClone, AbortSignal, URL, URLSearchParams, setTimeout, clearTimeout,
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
  const emptyEngine = class { leave() {} view() { return {}; } };
  const { RoomsService } = load('../src/rooms/rooms.service.ts', {
    './board-lifecycle.js': load('../src/rooms/board-lifecycle.ts', {
      '../games/board/janggi.js': load('../src/games/board/janggi.ts'),
    }),
    './draw-clock.js': load('../src/rooms/draw-clock.ts', { './game-snapshot.js': load('../src/rooms/game-snapshot.ts') }),
    './room-settings.js': load('../src/rooms/room-settings.ts'),
    './room-recovery.js': load('../src/rooms/room-recovery.ts'),
    './room-members.js': load('../src/rooms/room-members.ts', {
      '../ids/snowflake.js': ids,
      '../games/gomoku/gomoku-seats.js': load('../src/games/gomoku/gomoku-seats.ts'),
    }),
    './game-snapshot.js': load('../src/rooms/game-snapshot.ts'),
    '../ids/snowflake.js': ids,
    '../games/gomoku/gomoku-seats.js': load('../src/games/gomoku/gomoku-seats.ts'),
    '../games/gomoku/gomoku.engine.js': load('../src/games/gomoku/gomoku.engine.ts', {
      './gomoku-draw.js': load('../src/games/gomoku/gomoku-draw.ts'),
      './gomoku-forbidden.js': load('../src/games/gomoku/gomoku-forbidden.ts'),
    }),
    '../games/board/board.engine.js': { BoardEngine: emptyEngine },
    '../games/catalog.js': { isGameType: value => value === 'gomoku' },
  });
  return new RoomsService();
}

test('central snapshot routes draw offers and only the opposing player can end the game as a draw', () => {
  const service = roomsService();
  const room = service.create('draw', 'a', 4, 'gomoku');
  service.join(room.roomCode, 'b');
  service.join(room.roomCode, 'watcher');
  service.start(room.roomCode, 'a');
  const request = (snapshot, actor, action, requestId) => service.executeSnapshot({ version: 1, gameType: 'gomoku', room: snapshot, operation: 'gomokuDraw', actor, data: { id: snapshot.gomoku.id, moveNumber: snapshot.gomoku.moves.length, action, requestId } });
  const offered = request(room, 'a', 'request');
  assert.equal(room.gomoku.drawRequest, null);
  assert.throws(() => request(offered, 'watcher', 'accept', offered.gomoku.drawRequest.id));
  assert.throws(() => request(offered, 'a', 'accept', offered.gomoku.drawRequest.id));
  assert.throws(() => service.executeSnapshot({ version: 1, gameType: 'gomoku', room: offered, operation: 'gomokuMove', actor: 'a', data: { id: offered.gomoku.id, moveNumber: 0, x: 0, y: 0 } }));
  const finished = request(offered, 'b', 'accept', offered.gomoku.drawRequest.id);
  assert.equal(finished.gomoku.phase, 'finished');
  assert.equal(finished.gomoku.winnerId, null);
  assert.equal(finished.gomoku.drawRequest, null);
});

test('kicked accounts cannot rejoin by room link or a new socket, even with the correct password', async () => {
  const service = roomsService();
  const ws = Object.fromEntries(['ConnectedSocket','MessageBody','SubscribeMessage','WebSocketGateway','WebSocketServer'].map(name => [name, decorator]));
  const { RoomsGateway } = load('../src/rooms/rooms.gateway.ts', {
    './socket-sessions.js': load('../src/rooms/socket-sessions.ts', {
      './guest-access.js': load('../src/rooms/guest-access.ts', {}),
    }),
    './room-deadlines.js': load('../src/rooms/room-deadlines.ts', { './game-snapshot.js': load('../src/rooms/game-snapshot.ts') }),
    '@nestjs/websockets': ws,
    '../auth/backend-token-verifier.js': { BackendTokenVerifier: class {} },
    '../logging/communication-logger.service.js': { CommunicationLogger: class {} },
    './rooms.service.js': { RoomsService: class {} },
  });
  const gateway = new RoomsGateway(service, {}, {});
  const events = [], sockets = new Map();
  gateway.server = { sockets: { sockets }, to: () => ({ emit() {} }) };
  function socket(id, userId, roomCode) {
    const value = { id, connected: true, data: { userId, roomCode },
      join: async () => {}, leave: async () => {},
      emit: (event, data) => events.push({ event, data }) };
    sockets.set(id, value);
    return value;
  }
  const room = service.create('private', 'host', 6, 'gomoku', { password: 'secret' });
  const code = room.roomCode;
  const host = socket('host', 'host-account', code);
  const target = socket('old', 'blocked-account', code);
  service.join(code, target.id, 'secret', target.data.userId);
  const watcher = socket('watcher', 'watcher-account', code);
  service.join(code, watcher.id, 'secret', watcher.data.userId);
  assert.equal((await gateway.kick(watcher, { playerId: target.id })).success, false);
  assert.equal((await gateway.kick(host, { playerId: target.id })).success, true);
  assert.equal(service.members(room).includes(target.id), false);
  assert.equal(events.at(-1).event, 'room:kicked');
  assert.equal((await gateway.join(target, { roomCode: code, password: 'secret' })).success, false);
  const fresh = socket('new', 'blocked-account');
  const denied = await gateway.join(fresh, { roomCode: code, password: 'secret' });
  assert.equal(denied.success, false);
  assert.match(denied.message, /강퇴/);
  assert.equal(service.members(room).includes(fresh.id), false);
  // A stale recovery reservation cannot bypass the account-level ban.
  room.disconnected[target.id] = Date.now()+60000;
  gateway.recoveries.set(fresh.data.userId, { roomCode: code, playerId: target.id, deadline: Date.now()+60000 });
  assert.equal((await gateway.recoverRoom(fresh)).success, false);
  gateway.recoveries.delete(fresh.data.userId);
  delete room.disconnected[target.id];
  assert.equal(JSON.stringify(service.view(room, undefined, true)).includes('blocked-account'), false);
  // Changing the password cannot remove a room ban.
  service.configureRoom(code, host.id, { name: room.name, maxPlayers: room.maxPlayer, password: "" });
  assert.throws(() => service.join(code, "new-public", "", fresh.data.userId), /강퇴/);
  // Room-scoped ban persists when the host changes, but not in another room.
  service.transferHost(code, host.id, watcher.id);
  assert.throws(() => service.join(code, 'fresh-2', 'secret', fresh.data.userId), /강퇴/);
  const other = service.create('other', 'other-host', 6, 'gomoku');
  assert.equal((await gateway.join(fresh, { roomCode: other.roomCode })).success, true);
  // A normal departure remains reversible.
  await gateway.leave(fresh);
  assert.equal((await gateway.join(fresh, { roomCode: other.roomCode })).success, true);
  // Closing the room releases the private block list.
  service.leave(code, host.id); service.leave(code, watcher.id);
  assert.doesNotThrow(() => service.assertJoinAllowed(code, fresh.data.userId));
});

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
  assert.match(room.roomCode, /^[A-Z]{6}$/);
  assert.match(other.roomCode, /^[A-Z]{6}$/);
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
