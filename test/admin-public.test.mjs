import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { test } from 'node:test';
const ts = createRequire(import.meta.url)('typescript');
const decorator = () => () => {};
function load(file, deps) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
  }).outputText, { exports, process, Date, Map, Set, setTimeout, clearTimeout, require(name) {
    if (name in deps) return deps[name]; throw new Error(`Unexpected dependency: ${name}`);
  } });
  return exports;
}
const common = { Injectable: decorator, ForbiddenException: class ForbiddenException extends Error {} };
const guards = load('../src/auth/admin.guard.ts', { '@nestjs/common': common, '@nestjs/config': { ConfigService: class {} } });
const guest = load('../src/rooms/guest-access.ts', {});

test('admin access defaults to denied and only server-configured authenticated user IDs pass', () => {
  const id = 'a'.repeat(24), other = 'b'.repeat(24);
  const context = userId => ({ switchToHttp: () => ({ getRequest: () => ({ userId }) }) });
  const guard = value => new guards.AdminGuard({ get: () => value });
  for (const value of [undefined, '', '*', 'admin', id]) assert.throws(() => guard(value).canActivate(context(undefined)));
  assert.throws(() => guard(id).canActivate(context(other)));
  assert.equal(guard(` ${id.toUpperCase()},${other} `).canActivate(context(id)), true);
  const snowflake = '253000000000000001';
  assert.equal(guard(snowflake).canActivate(context(snowflake)), true);
  assert.throws(() => guard(id).canActivate(context(snowflake)));
});

test('guests can list rooms and all other packets are rejected before any handler runs', () => {
  for (const event of ['room:list', 'room:create', 'room:join', 'room:recover', 'room:profile', 'room:chat', 'room:leave', 'board:move', 'gomoku:move', 'poker:action', 'auth:refresh', 'game:start', 'admin:overview', '__proto__']) {
    let called = 0, response;
    guest.allowGuestPacket([event, { guest: false, userId: 'admin' }, value => { response = value; }], () => { called++; });
    assert.equal(called, event === 'room:list' ? 1 : 0, event);
    if (event !== 'room:list') assert.equal(response.success, false, event);
  }
  assert.doesNotThrow(() => guest.allowGuestPacket(['room:join'], () => assert.fail('Guest reached room handler')));
});

test('guest connections have no auth timers, account replacement or recoveries and are removed on disconnect', async () => {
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
  const gateway = new RoomsGateway({}, { verify: () => assert.fail('Guest must not authenticate') }, { socket: () => assert.fail('Guest must not enter authenticated logging') });
  let middleware, joined;
  const client = { id: 'guest-1', data: { guest: true }, connected: true, use: fn => { middleware = fn; }, join: room => { joined = room; } };
  gateway.handleConnection(client);
  assert.equal(joined, 'lobby'); assert.equal(gateway.presence().guests, 1); assert.equal(gateway.presence().users.length, 0);
  let reached = false; middleware(['room:create', () => {}], () => { reached = true; }); assert.equal(reached, false);
  await gateway.handleDisconnect(client); assert.equal(gateway.presence().guests, 0);
  gateway.onModuleDestroy();
});

test('admin overview uses both guards and never returns room chat, cards, passwords or session tokens', async () => {
  let applied;
  const AccessTokenGuard = class {};
  const { AdminController } = load('../src/rooms/admin.controller.ts', {
    '@nestjs/common': { Controller: decorator, Get: decorator, Header: decorator, UseGuards: (...values) => { applied = values; return () => {}; } },
    '@nestjs/swagger': { ApiBearerAuth: decorator, ApiTags: decorator },
    '../auth/auth.guard.js': { AccessTokenGuard }, '../auth/admin.guard.js': guards,
    '../auth/auth.service.js': { AuthService: class {} }, '../messaging/game-transport.js': { GameTransport: class {} },
    './rooms.gateway.js': { RoomsGateway: class {} }, './rooms.service.js': { RoomsService: class {} },
  });
  assert.equal(applied[0], AccessTokenGuard); assert.equal(applied[1], guards.AdminGuard);
  const room = { roomCode: 'ABC123', name: '한 판', gameType: 'go', status: 'playing', players: ['p'], spectatorIds: ['s'], maxPlayer: 7, hasPassword: true, chat: ['private-chat'], password: 'private-password', boardGame: { phase: 'playing', positions: ['private-board'] } };
  const controller = new AdminController({ findAll: () => [room] }, { presence: () => ({ guests: 2, users: [{ userId: 'a', roomCode: null, connectedAt: 1 }] }) }, { adminAccounts: async () => ({ registeredUsers: 5, nicknames: { a: '관리자' } }) }, { isConnected: () => true });
  const overview = await controller.overview();
  assert.equal(overview.metrics.connections, 3); assert.equal(overview.metrics.playingRooms, 1);
  assert.equal(overview.users[0].nickname, '관리자');
  assert.equal(JSON.stringify(overview).includes('private-'), false);
});
