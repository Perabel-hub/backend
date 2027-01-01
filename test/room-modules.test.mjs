import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { UnauthorizedException } from '@nestjs/common';
import { LocalRoomsService as RoomsService } from '../dist/testing/local-rooms.service.js';
import { RoomDeadlines } from '../dist/rooms/room-deadlines.js';
import { SocketSessions } from '../dist/rooms/socket-sessions.js';

test('settings and credentials belong to one room and survive invalid updates', () => {
  const service = new RoomsService();
  const room = service.create('first', 'host', 4, 'gomoku', { password: 'first' });
  const second = service.create('second', 'other', 4, 'go');
  const settings = { name: 'renamed', maxPlayers: 4, password: 'second' };
  assert.throws(() => service.configureRoom(room.roomCode, 'host', { ...settings, boardSize: 12 }));
  assert.throws(() => service.join(room.roomCode, 'guest', 'second'));
  service.join(room.roomCode, 'guest', 'first');
  assert.equal(service.revealRoomPassword(room.roomCode, 'host'), 'first');
  assert.throws(() => service.revealRoomPassword(room.roomCode, 'guest'));
  assert.equal('password' in service.view(room, 'host'), false);
  service.configureRoom(room.roomCode, 'host', settings);
  assert.equal(service.revealRoomPassword(room.roomCode, 'host'), 'second');
  assert.throws(() => service.join(room.roomCode, 'next', 'first'));
  service.join(room.roomCode, 'next', 'second');
  service.join(second.roomCode, 'next');
  assert.equal(second.hasPassword, false);
  assert.equal(room.name, 'renamed');
});

test('only the last returning player restarts the clock and restores seats and chat', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const service = new RoomsService();
  const room = service.create('room', 'a', 4, 'gomoku');
  const code = room.roomCode;
  service.join(code, 'b');
  service.chat(code, 'a', 'hello');
  service.start(code, 'a');
  const deadline = room.gomoku.endsAt;
  service.suspend(code, 'a');
  t.mock.timers.tick(500);
  service.suspend(code, 'b');
  service.resume(code, 'a', 'new-a');
  assert.equal(room.gomoku.endsAt, deadline);
  t.mock.timers.tick(700);
  service.resume(code, 'b', 'new-b');
  assert.equal(room.gomoku.endsAt, deadline + 1200);
  assert.deepEqual(room.gomokuSeats, ['new-a', 'new-b']);
  assert.equal(room.chat[0].playerId, 'new-a');
  assert.equal(room.hostId, 'new-a');
});

test('an old worker failure cannot replace the next turn timer', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const room = { roomCode: 'one', gameType: 'gomoku', status: 'playing', gomoku: { phase: 'playing', endsAt: 1010 } };
  const calls = [];
  let fail;
  const service = {
    findOne: () => room,
    gameCommand: () => new Promise((_, reject) => { calls.push('advance'); fail = reject; }),
  };
  const deadlines = new RoomDeadlines(service, () => calls.push('retry'), () => {});
  deadlines.schedule(room);
  t.mock.timers.tick(10);
  room.gomoku.endsAt = 4000;
  deadlines.schedule(room);
  fail(new Error('timeout'));
  await Promise.resolve();
  t.mock.timers.tick(1200);
  assert.deepEqual(calls, ['advance']);
  deadlines.destroy();
  t.mock.timers.tick(4000);
  assert.deepEqual(calls, ['advance']);
});

test('disconnecting the replaced socket preserves the new session', () => {
  const sessions = new SocketSessions({}, { socket() {} });
  const events = [];
  const socket = id => ({
    id, data: { userId: 'user', expiresAt: Date.now() + 60000, roomCode: id },
    connected: true, use() {}, emit: event => events.push(event), disconnect() {},
  });
  const first = socket('first'), next = socket('next');
  sessions.handleConnection(first);
  sessions.handleConnection(next);
  sessions.disconnect(first);
  assert.deepEqual(events, ['auth:replaced']);
  assert.deepEqual(sessions.presence().users.map(user => user.roomCode), ['next']);
  sessions.destroy();
  assert.deepEqual(sessions.presence().users, []);
});

test('go settings are host-only, validated atomically and affect the actual game', () => {
  const service = new RoomsService();
  const room = service.create('go', 'a', 4, 'go');
  service.join(room.roomCode, 'b');
  const settings = {name:'go',maxPlayers:4,boardSize:13,goHandicap:5,goKomi:0,goTurnSeconds:30};
  assert.throws(()=>service.configureRoom(room.roomCode,'b',settings));
  assert.throws(()=>service.configureRoom(room.roomCode,'a',{...settings,goHandicap:1}));
  assert.equal(room.goHandicap,0);
  service.configureRoom(room.roomCode,'a',settings);
  service.start(room.roomCode,'a');
  assert.equal(room.boardGame.width,13);
  assert.equal(room.boardGame.board.filter(p=>p==='b').length,5);
  assert.equal(room.boardGame.turnId,'b');
  assert.equal(room.boardGame.komi,0);
  assert.equal(room.boardGame.turnSeconds,30);
  assert.throws(()=>service.configureRoom(room.roomCode,'a',settings));
});

test('draw requests freeze the active turn, resume on rejection or expiry and work in every game that knows them', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const localWorker = new RoomsService();
  const service = new RoomsService({ request: async request => localWorker.executeSnapshot(request) });
  for (const type of ['gomoku', 'go', 'chess', 'janggi']) {
    const room = service.create(type, 'a', 4, type, { goTurnSeconds: 60 });
    service.join(room.roomCode, 'b');
    await service.gameCommand(room.roomCode, 'a', 'start');
    const game = () => room.gomoku ?? room.boardGame;
    const board = (actor, payload) => service.gameCommand(room.roomCode, actor, 'boardMove',
      { id: game().id, moveNumber: game().moves.length, ...payload });
    if (type === 'janggi') {
      await board('a', { action: 'setup', formation: 0 });
      await board('b', { action: 'setup', formation: 3 });
    }
    const draw = (actor, action, requestId) => type === 'gomoku'
      ? service.gameCommand(room.roomCode, actor, 'gomokuDraw', { id: game().id, moveNumber: game().moves.length, action, requestId })
      : board(actor, { action: 'draw' + action[0].toUpperCase() + action.slice(1), requestId });
    const token = () => game().drawRequest.id ?? game().drawRequest.requestId;
    game().endsAt = Date.now() + 1_500;
    await draw('a', 'request');
    assert.equal(game().drawClock.remainingMs, 1_500, type);
    assert.equal(game().endsAt, undefined, type);
    t.mock.timers.tick(3_000);
    await service.gameCommand(room.roomCode, '', 'advance');
    assert.equal(game().phase, 'playing', type);
    assert.ok(game().drawRequest, type);
    await draw('b', 'reject', token());
    assert.equal(game().endsAt, Date.now() + 1_500, type);
    // The same player must take another turn first; the opponent still has their own offer.
    await assert.rejects(draw('a', 'request'), /한 수를 더 둔 뒤/, type);
    assert.equal(game().endsAt, Date.now() + 1_500, type);
    await draw('b', 'request');
    t.mock.timers.tick(15_000);
    await service.gameCommand(room.roomCode, '', 'advance');
    assert.equal(game().drawRequest, null, type);
    assert.equal(game().endsAt, Date.now() + 1_500, type);
    await assert.rejects(draw('b', 'request'), /한 수를 더 둔 뒤/, type);
    const move = actor => type === 'gomoku'
      ? service.gameCommand(room.roomCode, actor, 'gomokuMove', { id: game().id, moveNumber: game().moves.length, x: game().moves.length, y: 0 })
      : board(actor, game().legalMoves.find(item => !item.pass));
    await move('a');
    await assert.rejects(draw('b', 'request'), /한 수를 더 둔 뒤/, type);
    // A reconnect changes the socket ID but not the restriction.
    service.suspend(room.roomCode, 'b');
    service.resume(room.roomCode, 'b', 'b2');
    await assert.rejects(draw('b2', 'request'), /한 수를 더 둔 뒤/, type);
    await draw('a', 'request');
    await draw('b2', 'accept', token());
    assert.equal(game().phase, 'finished', type);
    assert.equal(game().winnerId, null, type);
    assert.equal(game().drawClock, undefined, type);
  }
});

test('a match starts for everybody once all tables are loaded, or when the time to wait is up', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const localWorker = new RoomsService();
  const service = new RoomsService({ request: async request => localWorker.executeSnapshot(request) });
  const open = async (type, data) => {
    const room = service.create('load ' + type, 'a', 4, type);
    service.join(room.roomCode, 'b');
    await service.gameCommand(room.roomCode, 'a', 'start', data);
    return { room, code: room.roomCode, game: () => room.gomoku ?? room.boardGame };
  };
  const old = await open('gomoku');
  assert.equal(old.room.loading, undefined);
  assert.equal(old.game().pausedAt ?? null, null);

  for (const type of ['gomoku', 'chess', 'janggi', 'go', 'othello']) {
    const { room, code, game } = await open(type, { together: true });
    const deadline = game().endsAt;
    assert.deepEqual(room.loading.playerIds, ['a', 'b']);
    assert.equal(game().pausedAt, Date.now());
    const move = type === 'gomoku' ? ['gomokuMove', { id: game().id, x: 7, y: 7, moveNumber: 0 }] : ['boardMove', { id: game().id, moveNumber: 0, to: 60 }];
    await assert.rejects(service.gameCommand(code, 'a', ...move), /준비되기를 기다리고/);
    service.loaded(code, 'a', 'another game');
    service.loaded(code, 'a', game().id);
    service.loaded(code, 'a', game().id);
    assert.deepEqual(room.loading.playerIds, ['b']);
    t.mock.timers.tick(3000);
    // Someone who drops out while loading is waited for like in any match.
    service.suspend(code, 'b');
    service.loaded(code, 'a', game().id);
    service.resume(code, 'b', 'new-b');
    assert.deepEqual(room.loading.playerIds, ['new-b']);
    assert.notEqual(game().pausedAt, null);
    service.loaded(code, 'new-b', game().id);
    assert.equal(room.loading, undefined);
    assert.equal(game().pausedAt, null);
    assert.equal(game().pausedDurationMs, 3000);
    if (deadline) assert.equal(game().endsAt, deadline + 3000);
  }

  const slow = await open('gomoku', { together: true }), sent = [];
  const deadlines = new RoomDeadlines(service, room => sent.push(room.loading), () => {});
  deadlines.schedule(slow.room);
  t.mock.timers.tick(19_999);
  assert.ok(slow.room.loading);
  t.mock.timers.tick(1);
  assert.equal(slow.room.loading, undefined);
  assert.deepEqual(sent, [undefined]);
  deadlines.destroy();

  // Leaving ends the match and the wait; stopping it leaves nothing behind for the next one.
  const left = await open('gomoku', { together: true });
  service.leave(left.code, 'b');
  assert.equal(left.game().phase, 'finished');
  assert.equal(left.room.loading, undefined);
  const stopped = await open('gomoku', { together: true });
  service.reset(stopped.code, 'a', true);
  assert.equal(stopped.room.loading, undefined);
  t.mock.timers.tick(5000);
  await service.gameCommand(stopped.code, 'a', 'start', { together: true });
  assert.equal(stopped.game().pausedAt, Date.now());
});

test('Go players can agree to stop and count without passing, and play on when they disagree', async () => {
  const localWorker = new RoomsService();
  const service = new RoomsService({ request: async request => localWorker.executeSnapshot(request) });
  const open = async type => {
    const room = service.create('count ' + type, 'a', 4, type, { goTurnSeconds: 60 });
    service.join(room.roomCode, 'b');
    await service.gameCommand(room.roomCode, 'a', 'start');
    const game = () => room.boardGame;
    const send = (actor, payload) => service.gameCommand(room.roomCode, actor, 'boardMove', { id: game().id, moveNumber: game().moves.length, ...payload });
    return { game, send };
  };
  const { game, send } = await open('go');
  await assert.rejects(send('a', { action: 'scoreRequest' }), /계가를 요청할 수 없어요/);
  await send('a', { to: 60 });
  await send('b', { to: 80 });
  await send('b', { action: 'scoreRequest' });
  assert.equal(game().drawRequest.kind, 'score');
  assert.equal(game().endsAt, undefined);
  await assert.rejects(send('b', { action: 'drawAccept', requestId: game().drawRequest.requestId }));
  await assert.rejects(send('a', { to: 61 }));
  await send('a', { action: 'drawReject', requestId: game().drawRequest.requestId });
  assert.equal(game().phase, 'playing');
  assert.equal(game().moves.length, 2);
  await assert.rejects(send('b', { action: 'scoreRequest' }), /한 수를 더 둔 뒤/);
  // After one pass only one more is needed.
  await send('a', { pass: true });
  await send('a', { action: 'scoreRequest' });
  await send('b', { action: 'drawAccept', requestId: game().drawRequest.requestId });
  assert.equal(game().phase, 'scoring');
  assert.equal(game().moves.length, 4);
  assert.equal(game().drawRequest, null);
  assert.equal(game().drawClock, undefined);
  assert.equal(game().score.length, 2);
  await send('a', { action: 'resume' });
  assert.equal(game().phase, 'playing');
  assert.equal(game().turnId, 'a');
  await send('a', { to: 100 });
  await send('a', { action: 'scoreRequest' });
  await send('b', { action: 'drawAccept', requestId: game().drawRequest.requestId });
  assert.equal(game().phase, 'scoring');
  await send('a', { action: 'approve' });
  await send('b', { action: 'approve' });
  assert.equal(game().phase, 'finished');
  assert.match(game().result, /계가 완료/);

  const chess = await open('chess');
  await chess.send('a', chess.game().legalMoves[0]);
  await assert.rejects(chess.send('b', { action: 'scoreRequest' }), /계가를 요청할 수 없어요/);
});

test('a database outage never ends a login, while a rejected token does', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  let failure;
  const sessions = new SocketSessions({ verify: async () => {
    if (failure) throw failure;
    return { userId: 'user', sessionId: 'session', expiresAt: Date.now() + 60_000 };
  } }, { socket() {} });
  const events = [];
  let middleware, handshake;
  const client = {
    id: 'socket', connected: true, handshake: { auth: { token: 'token' } },
    data: { userId: 'user', sessionId: 'session', expiresAt: Date.now() + 60_000 },
    use: fn => { middleware = fn; }, emit: event => events.push(event), disconnect() { this.connected = false; },
  };
  const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  sessions.afterInit({ use: fn => { handshake = fn; } });
  sessions.handleConnection(client);
  failure = new Error('MongoServerSelectionError');
  assert.equal((await new Promise(done => handshake(client, done))).message, 'AUTH_UNAVAILABLE');
  let reply;
  middleware(['board:move', {}, value => { reply = value; }], () => assert.fail('Unverified packet reached a handler'));
  await flush();
  assert.equal(reply.success, false);
  assert.equal(reply.retryable, true);
  t.mock.timers.tick(5_000); await flush();
  assert.equal((await sessions.refreshAuth(client, { token: 'next' })).success, false);
  assert.equal(client.connected, true);
  assert.deepEqual(events, []);
  failure = undefined;
  let passed = false;
  middleware(['board:move', {}], () => { passed = true; });
  await flush();
  assert.equal(passed, true);
  failure = new UnauthorizedException();
  assert.equal((await new Promise(done => handshake(client, done))).message, 'UNAUTHORIZED');
  t.mock.timers.tick(5_000); await flush();
  assert.equal(client.connected, false);
  assert.deepEqual(events, ['auth:expired']);
  sessions.destroy();
});
