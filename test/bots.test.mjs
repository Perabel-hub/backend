import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { RoomsService } from '../dist/rooms/rooms.service.js';
import { LocalRoomsService } from '../dist/testing/local-rooms.service.js';
import { RoomsGateway } from '../dist/rooms/rooms.gateway.js';
import { BotDriver } from '../dist/rooms/bot-driver.js';
import { isBot } from '../dist/rooms/bots.js';
import { Thinker } from '../dist/bots/thinker.js';
import { activeGame } from '../dist/rooms/game-snapshot.js';
import { GAME_TYPES, maxPlayers, playerCounts } from '../dist/games/catalog.js';

const settled = async (done, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end && !done();) await new Promise(resolve => setTimeout(resolve, 2));
  assert.ok(done(), 'the bots stopped');
};

test('the host fills the seats of every game', () => {
  const service = new RoomsService({});
  for (const type of GAME_TYPES) {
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
  service.addBots(code, 'host', true);
  service.leave(code, 'host');
  assert.equal(room.hostId, 'guest');
  assert.equal(service.leave(code, 'guest'), null);
  assert.equal(service.findOne(code), undefined);
});

test('a bot has the level that the host chose, and its name says so', () => {
  const service = new RoomsService({});
  const room = service.create('room', 'host', 8, 'skullking'), code = room.roomCode;
  for (const level of ['easy', 'hard', 'hard', undefined]) service.addBots(code, 'host', false, undefined, level);
  assert.deepEqual(room.players.slice(1).map(id => room.memberProfiles[id]), [
    { name: '초급 봇 1', photo: '', bot: 'easy' }, { name: '고급 봇 1', photo: '', bot: 'hard' },
    { name: '고급 봇 2', photo: '', bot: 'hard' }, { name: '중급 봇 1', photo: '', bot: 'medium' },
  ]);
  for (const level of ['best', 1, null]) assert.throws(() => service.addBots(code, 'host', false, undefined, level), /난이도/);
  service.leave(code, room.players[2]);
  service.addBots(code, 'host', false, undefined, 'hard');
  assert.equal(room.memberProfiles[room.players[2]].name, '고급 봇 1');
  service.addBots(code, 'host', true, undefined, 'easy');
  assert.deepEqual(room.players.slice(5).map(id => room.memberProfiles[id].bot), ['easy', 'easy', 'easy']);
});

test('another game starts without the bots of the last one', () => {
  const service = new RoomsService({});
  const room = service.create('room', 'host', 8, 'mighty'), code = room.roomCode;
  service.join(code, 'guest');
  service.addBots(code, 'host', true, undefined, 'hard');
  service.selectGame(code, 'host', 'mighty');
  assert.equal(room.players.length, 5);
  service.selectGame(code, 'host', 'chess');
  assert.deepEqual(room.players, ['host', 'guest']);
  assert.deepEqual(room.gomokuSeats, ['host', 'guest']);
  assert.equal(Object.keys(room.memberProfiles).some(isBot), false);
  assert.deepEqual(room.spectatorIds, []);
});

// With so little time a match of chess or janggi can take hundreds of moves, so the first few are enough there.
for (const type of ['gomoku', 'chess', 'janggi', 'othello', 'go']) test(`bots play ${type} and people do not wait for them`, async () => {
  const service = new LocalRoomsService();
  const room = service.create('room', 'host', 3, type, { boardSize: 9 }), code = room.roomCode;
  service.changeRole(code, 'host', 'spectator');
  for (const level of ['easy', 'medium']) service.addBots(code, 'host', false, undefined, level);
  const driver = new BotDriver(service, () => driver.schedule(room), 0);
  await service.gameCommand(code, 'host', 'start', { together: true });
  assert.equal(room.loading, undefined);
  driver.schedule(room);
  await settled(() => activeGame(room)?.phase === 'finished' || (['chess', 'janggi'].includes(type) && activeGame(room).moves.length > 30));
  driver.destroy();
  if (activeGame(room).phase !== 'finished') return;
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
  const idle = async () => { driver.schedule(room); await new Promise(resolve => setTimeout(resolve, 50)); return room.boardGame.moves.length; };
  assert.equal(await idle(), 0);
  service.loaded(code, 'host', room.boardGame.id);
  service.suspend(code, 'host');
  assert.equal(await idle(), 0);
  service.resume(code, 'host', 'host-2');
  driver.schedule(room);
  await settled(() => room.boardGame.moves.length === 1);
  assert.equal(room.boardGame.turnId, 'host-2');
  await service.gameCommand(code, 'host-2', 'boardMove', { id: room.boardGame.id, moveNumber: 1, action: 'undoRequest' });
  driver.schedule(room);
  await settled(() => !room.boardGame.undoRequest);
  driver.destroy();
});

// Driven by the real bots: what a person asks for happens, whatever the position is.
for (const type of ['gomoku', 'chess', 'janggi', 'othello', 'go']) test(`a bot agrees to everything that a person asks for in ${type}`, async t => {
  const service = new LocalRoomsService();
  const room = service.create('room', 'host', 2, type, { boardSize: 9 }), code = room.roomCode, gomoku = type === 'gomoku';
  room.gomokuAllowUndo = true;
  service.addBots(code, 'host', true, undefined, 'hard');
  const [bot] = room.players.filter(isBot);
  const driver = new BotDriver(service, () => driver.schedule(room), 0);
  t.after(() => driver.destroy());
  const game = () => activeGame(room), wait = async done => { driver.schedule(room); await settled(done); };
  const send = (operation, data) => service.gameCommand(code, 'host', operation, { id: game().id, moveNumber: game().moves.length, ...data });
  const begin = async () => {
    await service.gameCommand(code, 'host', 'start');
    if (type === 'janggi') await send('boardMove', { action: 'setup', formation: 0 });
    await wait(() => game().phase === 'playing' && game().turnId === 'host');
  };
  const play = async () => {
    const size = game().size ?? 15, free = game().board.findIndex((stone, i) => !stone && i > 30);
    await send(...(gomoku ? ['gomokuMove', { x: free % size, y: Math.floor(free / size) }] : ['boardMove', game().legalMoves.find(move => !move.pass)]));
    await wait(() => game().turnId === 'host');
  };
  await begin();
  // The bot has answered: both its move and the one before it are taken back, more than once in a match.
  for (let round = 0; round < 2; round++) {
    await play();
    const board = [...game().board], moves = game().moves.length;
    await play();
    assert.equal(game().moves.length, moves + 2);
    await send(gomoku ? 'gomokuUndo' : 'boardMove', { action: gomoku ? 'request' : 'undoRequest' });
    await wait(() => !game().undoRequest);
    assert.equal(game().moves.length, moves);
    assert.deepEqual(game().board, board);
    assert.equal(game().turnId, 'host');
    assert.ok(gomoku || game().legalMoves.length);
  }
  await play();
  if (type !== 'othello') {
    await send(gomoku ? 'gomokuDraw' : 'boardMove', { action: gomoku ? 'request' : 'drawRequest' });
    await wait(() => game().phase === 'finished');
    assert.equal(game().winnerId, null);
    service.returnToRoom(code, 'host');
    await begin();
    await play();
  }
  if (type === 'go') {
    await send('boardMove', { action: 'scoreRequest' });
    await wait(() => game().phase === 'scoring');
  }
  // Nobody has to agree when a person gives up.
  await send(gomoku ? 'gomokuResign' : 'boardResign');
  assert.equal(game().phase, 'finished');
  assert.equal(game().winnerId, bot);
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

test('a bot waits until everybody has seen the last throw, and then for about a second', async () => {
  const times = [], log = [];
  const service = new RoomsService({
    async request({ room, operation, data }) {
      const next = structuredClone(room);
      if (operation === 'start') Object.assign(next, { status: 'playing', tableGame: {
        id: 'game', type: 'yacht', phase: 'playing', players: next.players, stage: 'play', step: 1, turnIds: [next.players[1]],
        turnSeconds: 0, startedAt: 1, finishedAt: null, absent: [], scores: [0, 0], winnerIds: [], result: '', log,
        options: {}, view: { dice: [], rollsLeft: 3, cards: [{}, {}] }, hands: [{}, {}], secret: {},
      } });
      else {
        times.push(Date.now());
        const table = next.tableGame;
        table.step++;
        table.log = [{ n: times.length, kind: data.action.type }];
        Object.assign(table.view, { dice: [6, 6, 6, 6, 6], rollsLeft: 0 });
        if (data.action.type === 'score') table.turnIds = [next.players[0]];
      }
      return next;
    },
  });
  const room = service.create('room', 'host', 2, 'yacht'), code = room.roomCode;
  service.addBots(code, 'host', false);
  await service.gameCommand(code, 'host', 'start');
  // A tenth of the usual time: 100 ms for the first throw, then 320 + 100 ms.
  const driver = new BotDriver(service, () => driver.schedule(room), 0.1), began = Date.now();
  driver.schedule(room);
  await settled(() => times.length === 2);
  driver.destroy();
  assert.ok(times[0] - began >= 95);
  assert.ok(times[1] - times[0] >= 410, `${times[1] - times[0]} ms`);
});

test('a bot lets the show of a yacht line end before it throws', async () => {
  const waits = [];
  for (const [category, points, upper] of [['yacht', 50, {}], ['yacht', 0, {}], ['sixes', 18, { ones: 3, twos: 6, threes: 9, fours: 12, fives: 15 }]]) {
    let thrown = 0;
    const service = new RoomsService({
      async request({ room, operation }) {
        const next = structuredClone(room);
        if (operation === 'start') Object.assign(next, { status: 'playing', tableGame: {
          id: 'game', type: 'yacht', phase: 'playing', players: next.players, stage: 'play', step: 1, turnIds: [next.players[1]],
          turnSeconds: 0, startedAt: 1, finishedAt: null, absent: [], scores: [0, 0], winnerIds: [], result: '', log: [{ n: 1, kind: 'score', seat: 0, category, points }],
          options: {}, view: { dice: [], rollsLeft: 3, cards: [{ ...upper, [category]: points }, {}], bonus: [Object.keys(upper).length ? 35 : 0, 0] }, hands: [{}, {}], secret: {},
        } });
        else { thrown = Date.now(); next.tableGame.step++; next.tableGame.turnIds = [next.players[0]]; }
        return next;
      },
    });
    const room = service.create('room', 'host', 2, 'yacht'), code = room.roomCode;
    service.addBots(code, 'host', false);
    await service.gameCommand(code, 'host', 'start');
    const driver = new BotDriver(service, () => {}, 0.1), began = Date.now();
    driver.schedule(room);
    await settled(() => thrown);
    driver.destroy();
    waits.push(thrown - began);
  }
  // A tenth of 3610, 420 and 1860 + 2160, and the second of thinking.
  assert.ok(waits[0] >= 455 && waits[1] >= 138 && waits[1] < waits[0] && waits[2] >= 495, `${waits}`);
});

test('the plan for a yacht card does not keep the bots of other rooms waiting', async () => {
  // Another folder for temporary files, so that no finished plan is found.
  const before = process.env.TMPDIR, folder = mkdtempSync(join(tmpdir(), 'bots-'));
  process.env.TMPDIR = folder;
  const thinker = new Thinker(), service = new LocalRoomsService();
  try {
    const room = service.create('room', 'a', 2, 'othello');
    service.join(room.roomCode, 'b');
    await service.gameCommand(room.roomCode, 'a', 'start');
    const done = [], table = { id: 'y', type: 'yacht', stage: 'play', step: 1, players: ['a'], options: {}, view: { dice: [6, 6, 6, 2, 1], rollsLeft: 2, cards: [{}] } };
    const [yacht, othello] = await Promise.all([
      thinker.think({ id: 'a', level: 'hard', ms: 50, table }).finally(() => done.push('yacht')),
      thinker.think({ id: room.boardGame.turnId, level: 'easy', ms: 50, board: room.boardGame }).finally(() => done.push('othello')),
    ]);
    assert.deepEqual(done, ['othello', 'yacht']);
    assert.equal(othello.operation, 'boardMove');
    assert.deepEqual(yacht.data.action, { type: 'roll', hold: [0, 1, 2] });
  } finally {
    thinker.destroy();
    if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before;
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a thread that cannot start answers with an error instead of leaving a bot waiting', async () => {
  const thinker = new Thinker(new URL('./no-such-file.js', import.meta.url));
  await assert.rejects(thinker.think({ id: 'bot:1', level: 'easy', ms: 20 }));
  thinker.destroy();
});

test('every host may add bots, and nobody else', async () => {
  const service = new RoomsService({});
  const gateway = new RoomsGateway(service, {}, {});
  gateway.server = { to: () => ({ emit: () => {} }), sockets: { sockets: new Map() } };
  const room = service.create('room', 'socket', 4, 'tichu');
  service.join(room.roomCode, 'guest');
  const client = id => ({ id, data: { userId: id, roomCode: room.roomCode } });
  const refused = await gateway.addBots(client('guest'), { fill: true });
  assert.equal(refused.success, false);
  assert.match(refused.message, /방장/);
  assert.equal(room.players.length, 2);
  assert.equal((await gateway.addBots(client('socket'), { level: 'hard', seat: 4 })).success, true);
  assert.equal(room.memberProfiles[room.gomokuSeats[3]].bot, 'hard');
  // The page before the levels sends none.
  assert.equal((await gateway.addBots(client('socket'), { fill: true })).success, true);
  assert.equal(room.players.length, 4);
  assert.equal((await gateway.kick(client('socket'), { playerId: room.players[3] })).success, true);
  assert.equal(room.players.length, 3);
  gateway.onModuleDestroy();
});
