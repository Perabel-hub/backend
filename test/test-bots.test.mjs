import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { RoomsService } from '../dist/rooms/rooms.service.js';
import { LocalRoomsService } from '../dist/testing/local-rooms.service.js';
import { RoomsGateway } from '../dist/rooms/rooms.gateway.js';
import { BotDriver } from '../dist/rooms/bot-driver.js';
import { isBot } from '../dist/rooms/bots.js';
import { AuthService } from '../dist/auth/auth.service.js';
import { activeGame } from '../dist/rooms/game-snapshot.js';
import { OFFERED_GAMES, maxPlayers, playerCounts } from '../dist/games/catalog.js';

const settled = async (done, turns = 4000) => {
  for (let i = 0; i < turns && !done(); i++) await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(done(), 'the bots stopped');
};

test('an administrator who hosts the room fills the seats of every game', () => {
  const service = new RoomsService({});
  for (const type of OFFERED_GAMES) {
    const { roomCode } = service.create('room', 'host', 16, type);
    const room = service.addBots(roomCode, 'host', false);
    assert.equal(room.players.length, 2, type);
    if (maxPlayers(type) > 2) service.addBots(roomCode, 'host', true);
    assert.equal(room.players.length, maxPlayers(type), type);
    assert.deepEqual(room.gomokuSeats, room.players);
    assert.equal(new Set(room.players.map(id => room.memberProfiles[id]?.name)).size, room.players.length);
    assert.throws(() => service.addBots(roomCode, 'host', false), /가득/);
    assert.throws(() => service.addBots(roomCode, 'host', true), /가득/);
  }
});

test('filling stops at a number of players the game can start with', () => {
  const service = new RoomsService({});
  const room = service.create('room', 'host', 3, 'quoridor');
  service.addBots(room.roomCode, 'host', true);
  assert.equal(room.players.length, 2);
  assert.ok(playerCounts('quoridor').includes(room.players.length));
  service.join(room.roomCode, 'guest');
  assert.throws(() => service.addBots(room.roomCode, 'guest', false), /방장/);
});

test('a bot takes the empty seat that was chosen for it', () => {
  const service = new RoomsService({});
  const room = service.create('room', 'host', 8, 'skullking'), code = room.roomCode;
  service.addBots(code, 'host', false, 5);
  assert.equal(room.gomokuSeats.findIndex(id => id && isBot(id)), 4);
  assert.deepEqual(room.players, room.gomokuSeats.filter(Boolean));
  for (const seat of [1, 5, 0, 9, 1.5, '2', null])
    assert.throws(() => service.addBots(code, 'host', false, seat), /빈자리/);
  assert.equal(room.players.length, 2);
  service.addBots(code, 'host', true);
  assert.ok(room.gomokuSeats.every(Boolean));
});

test('bots never host, watch or keep a room open', () => {
  const service = new RoomsService({});
  const room = service.create('room', 'host', 5, 'mighty'), code = room.roomCode;
  service.join(code, 'guest');
  service.addBots(code, 'host', true);
  const [bot] = room.players.filter(isBot);
  assert.throws(() => service.transferHost(code, 'host', bot), /봇/);
  service.changeRole(code, 'host', 'spectator', bot);
  assert.equal(service.members(room).includes(bot), false);
  assert.equal(room.memberProfiles[bot], undefined);
  service.selectGame(code, 'host', 'chess');
  assert.equal(room.players.length, 2);
  assert.equal(room.spectatorIds.some(isBot), false);
  service.selectGame(code, 'host', 'mighty');
  service.addBots(code, 'host', true);
  service.leave(code, 'host');
  assert.equal(room.hostId, 'guest');
  assert.equal(service.leave(code, 'guest'), null);
  assert.equal(service.findOne(code), undefined);
});

for (const type of ['gomoku', 'chess', 'janggi', 'othello', 'go']) test(`bots finish a match of ${type} and people do not wait for them`, async () => {
  const service = new LocalRoomsService();
  const room = service.create('room', 'host', 3, type, { boardSize: 9 }), code = room.roomCode;
  service.changeRole(code, 'host', 'spectator');
  service.addBots(code, 'host', true);
  const driver = new BotDriver(service, () => driver.schedule(room), 0);
  await service.gameCommand(code, 'host', 'start', { together: true });
  assert.equal(room.loading, undefined);
  driver.schedule(room);
  await settled(() => activeGame(room)?.phase === 'finished', 20000);
  driver.destroy();
  service.returnToRoom(code, 'host');
  assert.equal(room.status, 'watting');
  assert.equal(room.players.length, 2);
});

test('a match loads only for people, and bots stand still while somebody is away', async () => {
  const service = new LocalRoomsService();
  const room = service.create('room', 'host', 2, 'othello'), code = room.roomCode;
  service.addBots(code, 'host', true);
  service.changeSeat(code, 'host', 2);
  const driver = new BotDriver(service, () => driver.schedule(room), 0);
  await service.gameCommand(code, 'host', 'start', { together: true });
  assert.deepEqual(room.loading.playerIds, ['host']);
  const idle = async () => { driver.schedule(room); await new Promise(resolve => setTimeout(resolve, 20)); return room.boardGame.moves.length; };
  assert.equal(await idle(), 0);
  service.loaded(code, 'host', room.boardGame.id);
  service.suspend(code, 'host');
  assert.equal(await idle(), 0);
  service.resume(code, 'host', 'host-2');
  assert.equal(await idle(), 1);
  assert.equal(room.boardGame.turnId, 'host-2');
  await service.gameCommand(code, 'host-2', 'boardMove', { id: room.boardGame.id, moveNumber: 1, action: 'undoRequest' });
  driver.schedule(room);
  await settled(() => !room.boardGame.undoRequest);
  driver.destroy();
});

test('the worker chooses for a bot like for an absent seat, without giving the seat up', async () => {
  const requests = [];
  const service = new RoomsService({
    async request({ room, operation }) {
      const next = structuredClone(room);
      requests.push({ operation, absent: next.tableGame?.absent, wakeAt: next.tableGame?.wakeAt });
      if (operation === 'start') Object.assign(next, { status: 'playing', tableGame: {
        id: 'game', type: 'skullking', phase: 'playing', players: next.players, stage: 'match', step: 1, turnIds: [...next.players],
        turnSeconds: 60, startedAt: 1, finishedAt: null, absent: [], endsAt: 9e15, wakeAt: 9e15, scores: [0, 0, 0], winnerIds: [],
        result: '', log: [], options: {}, view: {}, hands: [{}, {}, {}], secret: {},
      } });
      else Object.assign(next.tableGame, { turnIds: next.tableGame.turnIds.filter(id => !next.tableGame.absent.includes(id)), wakeAt: 5 });
      return next;
    },
  });
  const room = service.create('room', 'host', 3, 'skullking'), code = room.roomCode;
  service.addBots(code, 'host', true);
  await service.gameCommand(code, 'host', 'start');
  const driver = new BotDriver(service, () => driver.schedule(room), 0);
  driver.schedule(room);
  await settled(() => room.tableGame.turnIds.length === 1);
  driver.destroy();
  assert.deepEqual(room.tableGame.turnIds, ['host']);
  assert.deepEqual(room.tableGame.absent, []);
  assert.equal(room.tableGame.wakeAt, room.tableGame.endsAt);
  assert.deepEqual(requests.slice(1).map(({ absent }) => absent.length), [1, 1]);
  await assert.rejects(service.playForBot(code, room.players.find(isBot)), /차례/);
});

test('the server refuses bots to everybody but administrators, and everywhere they are not turned on', async () => {
  const may = (env, id) => AuthService.prototype.mayUseTestBots.call(
    Object.assign(Object.create(AuthService.prototype), { config: { get: key => env[key] } }), id);
  assert.equal(may({ TEST_BOTS: 'true', ADMIN_USER_IDS: '12,34' }, '34'), true);
  assert.equal(may({ TEST_BOTS: 'true', ADMIN_USER_IDS: '12,34' }, '56'), false);
  assert.equal(may({ TEST_BOTS: 'true', ADMIN_USER_IDS: '' }, '12'), false);
  assert.equal(may({ ADMIN_USER_IDS: '12' }, '12'), false);

  const service = new RoomsService({});
  const gateway = new RoomsGateway(service, { mayUseTestBots: id => id === 'admin' }, {});
  gateway.server = { to: () => ({ emit: () => {} }), sockets: { sockets: new Map() } };
  const room = service.create('room', 'socket', 4, 'tichu');
  const client = userId => ({ id: 'socket', data: { userId, roomCode: room.roomCode } });
  const refused = await gateway.addBots(client('member'), { fill: true });
  assert.equal(refused.success, false);
  assert.match(refused.message, /관리자/);
  assert.equal(room.players.length, 1);
  assert.equal((await gateway.addBots(client('admin'), { fill: true })).success, true);
  assert.equal(room.players.length, 4);
  assert.equal((await gateway.kick(client('admin'), { playerId: room.players[3] })).success, true);
  assert.equal(room.players.length, 3);
  gateway.onModuleDestroy();
});
