import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { RoomsService } from '../dist/rooms/rooms.service.js';
import { GAME_TYPES, playerCounts } from '../dist/games/catalog.js';
import { readGameOptions } from '../dist/games/game-options.js';

/** Stands in for a worker: everyone answers at once, then the game ends. */
function setup({ gameType = 'skullking', players = ['a', 'b', 'c'], maxPlayer = 8, options, ...start } = {}) {
  const requests = [];
  const transport = {
    async request(request) {
      requests.push(request);
      await new Promise(resolve => setImmediate(resolve));
      const { room, operation, actor, data } = structuredClone(request);
      if (operation === 'start') {
        room.status = 'playing';
        room.tableGame = {
          id: 'game', type: room.gameType, phase: 'playing', players: room.players, stage: 'match', step: 1,
          turnIds: [...room.players], turnSeconds: 60, startedAt: Date.now(), finishedAt: null, absent: [],
          endsAt: Date.now() + 60000, wakeAt: Date.now() + 60000,
          scores: room.players.map(() => 0), winnerIds: [], result: '', log: [], options: room.gameOptions,
          view: { shown: 1 }, hands: room.players.map(id => ({ cards: `cards of ${id}` })), secret: { deck: 'deck' }, ...start,
        };
      } else {
        const game = room.tableGame;
        if (!game.turnIds.includes(actor)) throw new Error('내 차례에 진행할 수 있어요.');
        game.view.last = data.action;
        game.turnIds = game.turnIds.filter(id => id !== actor);
        if (!game.turnIds.length) Object.assign(game, { phase: 'finished', winnerIds: [actor] });
      }
      return room;
    },
  };
  const service = new RoomsService(transport);
  const room = service.create('table', players[0], maxPlayer, gameType, { gameOptions: { seating: 'seat', ...options } });
  for (const id of players.slice(1)) service.join(room.roomCode, id);
  return { service, room, requests, code: room.roomCode, start: () => service.gameCommand(room.roomCode, players[0], 'start') };
}

test('every game has valid default options and rejects unknown values', () => {
  for (const type of GAME_TYPES) {
    const options = readGameOptions(type);
    assert.deepEqual(readGameOptions(type, options), options);
    assert.throws(() => readGameOptions(type, { seating: 'elsewhere' }));
    assert.ok(playerCounts(type).length);
  }
  assert.throws(() => readGameOptions('yacht', { turnSeconds: 5 }));
  assert.throws(() => readGameOptions('yacht', []));
  assert.equal(readGameOptions('yacht', { turnSeconds: 0 }).turnSeconds, 0);
  assert.equal('turnSeconds' in readGameOptions('chess'), false);
  assert.equal('other' in readGameOptions('yacht', { other: 1 }), false);
});

test('a game that does not exist cannot be made or chosen', () => {
  const service = new RoomsService({});
  assert.throws(() => service.create('room', 'host', 8, 'dixit'), /지원하지 않는 게임/);
  const room = service.create('room', 'host', 8, 'gomoku');
  assert.throws(() => service.selectGame(room.roomCode, 'host', 'dixit'), /지원하지 않는 게임/);
  assert.equal(room.gameType, 'gomoku');
});

test('seats follow the game and the size of the room', () => {
  const { service, room, code } = setup({ gameType: 'yacht', maxPlayer: 4, players: ['a', 'b', 'c', 'd'] });
  assert.deepEqual(room.gomokuSeats, ['a', 'b', 'c', 'd']);
  service.changeSeat(code, 'a', 4);
  assert.deepEqual(room.players, ['d', 'b', 'c', 'a']);
  assert.throws(() => service.changeSeat(code, 'b', 1), /방장/);
  assert.throws(() => service.changeSeat(code, 'a', 5));
  service.changeRole(code, 'c', 'spectator');
  service.changeSeat(code, 'b', 3);
  assert.deepEqual(room.gomokuSeats, ['d', null, 'b', 'a']);
  service.selectGame(code, 'a', 'gomoku');
  assert.deepEqual(room.players, ['d', 'b']);
  assert.deepEqual(room.spectatorIds, ['c', 'a']);
  assert.equal(room.gameOptions.rolls, undefined);
  service.selectGame(code, 'a', 'mighty');
  assert.equal(room.maxPlayer, 5);
  assert.equal(room.gomokuSeats.length, 5);
  assert.throws(() => service.configureRoom(code, 'a', { name: 'x', maxPlayers: 4 }), /5명/);
  assert.throws(() => service.create('x', 'z', 4, 'mighty'), /5명/);
});

test('changing options keeps the others and never breaks the room', () => {
  const { service, room, code } = setup({ options: { rounds: 7 } });
  service.configureRoom(code, 'a', { name: 'x', maxPlayers: 8, gameOptions: { seating: 'seat', scoring: 'rascal', turnSeconds: 90 } });
  assert.deepEqual(room.gameOptions, { seating: 'seat', rounds: 7, expansion: false, openHands: false, turnSeconds: 90 });
  assert.throws(() => service.configureRoom(code, 'a', { name: 'y', maxPlayers: 8, gameOptions: { rounds: 9 } }));
  assert.equal(room.name, 'x');
  service.configureRoom(code, 'a', { name: 'x', maxPlayers: 3 });
  assert.equal(room.gomokuSeats.length, 3);
});

test('a hand reaches only its own seat and the secret part nobody', async () => {
  const { service, room, start } = setup();
  service.join(room.roomCode, 'watcher');
  await start();
  service.join(room.roomCode, 'late');
  const view = service.view(room, 'b');
  assert.equal(view.tableGame.hand.cards, 'cards of b');
  for (const id of ['a', 'b', 'c', 'late', undefined]) {
    const text = JSON.stringify(service.view(room, id));
    assert.equal(text.includes('deck'), false);
    for (const other of ['a', 'b', 'c']) assert.equal(text.includes(`cards of ${other}`), other === id);
  }
  assert.equal(service.view(room, 'a', true).tableGame, null);
});

test('only spectators see every hand, and only when the host allowed it before the match', async () => {
  const { service, room, code, start } = setup({ options: { openHands: true }, turnHidden: true, turnIds: ['b'] });
  service.join(code, 'watcher');
  service.changeRole(code, 'watcher', 'spectator');
  await start();
  service.join(code, 'late');
  for (const id of ['watcher', 'late']) {
    const { tableGame } = service.view(room, id);
    assert.deepEqual(tableGame.hands.map(hand => hand.cards), ['cards of a', 'cards of b', 'cards of c']);
    assert.equal(tableGame.hand, null);
    assert.equal(JSON.stringify(tableGame).includes('deck'), false);
  }
  const sees = (id, own) => {
    const text = JSON.stringify(service.view(room, id));
    for (const other of ['a', 'b', 'c']) assert.equal(text.includes(`cards of ${other}`), other === own, `${id} and ${other}`);
  };
  for (const id of ['a', 'b', 'c']) sees(id, id);
  // Neither the lobby nor someone outside the room.
  sees(undefined);
  sees('stranger');
  assert.equal(service.view(room, 'watcher', true).tableGame, null);
  // Leaving the match and coming back to watch does not open the hands of the others.
  service.leave(code, 'c');
  service.join(code, 'c');
  assert.ok(room.spectatorIds.includes('c'));
  sees('c', 'c');
  assert.throws(() => service.configureRoom(code, 'a', { name: 'x', maxPlayers: 8, gameOptions: { openHands: false } }));
});

test('an account that left its seat does not see the hands with another connection', async () => {
  const transport = { async request({ room }) {
    const next = structuredClone(room);
    next.status = 'playing';
    next.tableGame = { id: 'game', type: 'skullking', phase: 'playing', players: next.players, stage: 'match', step: 1, turnIds: [...next.players], turnSeconds: 0, startedAt: 1, finishedAt: null,
      absent: [], scores: [0, 0, 0, 0], winnerIds: [], result: '', log: [], options: {}, view: {}, hands: next.players.map(id => ({ cards: `cards of ${id}` })), secret: {} };
    return next;
  } };
  const service = new RoomsService(transport), room = service.create('x', 'a1', 8, 'skullking', { gameOptions: { openHands: true } }, 'A'), code = room.roomCode;
  for (const id of ['B', 'C', 'D']) service.join(code, `${id.toLowerCase()}1`, undefined, id);
  await service.gameCommand(code, 'a1', 'start');
  const open = id => 'hands' in service.view(room, id).tableGame;
  // The one who made the room, someone who joined it, and someone who had reconnected before leaving.
  service.suspend(code, 'c1', Date.now() + 60000);
  service.resume(code, 'c1', 'c2');
  for (const [old, next, account] of [['a1', 'a2', 'A'], ['b1', 'b2', 'B'], ['c2', 'c3', 'C']]) {
    service.leave(code, old);
    service.join(code, next, undefined, account);
    assert.ok(room.spectatorIds.includes(next));
    assert.equal(open(next), false, account);
  }
  // Neither does reconnecting or leaving again as a spectator.
  service.suspend(code, 'b2', Date.now() + 60000);
  service.resume(code, 'b2', 'b3');
  assert.equal(open('b3'), false);
  service.leave(code, 'b3');
  service.join(code, 'b4', undefined, 'B');
  assert.equal(open('b4'), false);
  service.join(code, 'e1', undefined, 'E');
  assert.equal(open('e1'), true);
  assert.doesNotMatch(JSON.stringify(service.view(room, 'e1')), /"[A-E]"/);
  // The next match starts afresh.
  service.reset(code, room.hostId, true);
  const again = ['a2', 'b4', 'd1'].filter(id => !room.players.includes(id));
  assert.equal(room.status, 'watting');
  for (const id of again) service.changeRole(code, id, 'player');
  await service.gameCommand(code, room.hostId, 'start');
  assert.equal(open('c3'), true);
});

test('only games with hidden hands offer to open them, and never on their own', () => {
  const offered = GAME_TYPES.filter(type => 'openHands' in readGameOptions(type));
  assert.deepEqual([...offered].sort(), ['mahjong', 'mighty', 'skullking', 'tichu']);
  for (const type of offered) {
    assert.equal(readGameOptions(type).openHands, false);
    assert.throws(() => readGameOptions(type, { openHands: 'yes' }));
  }
});

test('hidden turns are shown only to the players they concern', async () => {
  const { service, room, start } = setup({ turnHidden: true, turnIds: ['b', 'c'] });
  await start();
  assert.deepEqual(service.view(room, 'a').tableGame.turnIds, []);
  assert.deepEqual(service.view(room, 'b').tableGame.turnIds, ['b']);
  assert.equal('turnHidden' in service.view(room, 'b').tableGame, false);
});

test('simultaneous answers are queued instead of refused', async () => {
  const { service, room, code, start, requests } = setup();
  await start();
  const act = id => service.gameCommand(code, id, 'tableAction', { id: 'game', step: 1, action: { type: 'match' } });
  const twice = act('a');
  await Promise.all([twice, act('b'), act('c')]);
  assert.equal(room.tableGame.phase, 'finished');
  assert.equal(requests.length, 4);
  await assert.rejects(Promise.all([act('a'), act('a'), act('a')]));
});

test('only an allowed number of players can start', async () => {
  const { service, code, start } = setup({ gameType: 'quoridor', maxPlayer: 4 });
  await assert.rejects(start(), /2, 4명/);
  service.changeRole(code, 'c', 'spectator');
  await start();
});

test('Skull King seats its players at random unless the host wants something else', () => {
  for (const type of GAME_TYPES) assert.equal(readGameOptions(type).seating, type === 'skullking' ? 'random' : 'seat');
  assert.equal(readGameOptions('skullking', { seating: 'seat' }).seating, 'seat');
  // An older page may still send the scoring that is gone.
  assert.equal('scoring' in readGameOptions('skullking', { scoring: 'rascal' }), false);
});

test('only the host marks threes and fours for a Gomoku room, and only before the match', () => {
  const { service, room, code } = setup({ gameType: 'gomoku' }), set = (actor, rows) => service.configureRoom(code, actor, { name: 'x', maxPlayers: 8, gameOptions: { rows } });
  assert.equal(room.gameOptions.rows, false);
  assert.throws(() => set('b', true), /방장/);
  assert.throws(() => set('a', 'yes'));
  set('a', true);
  for (const id of ['a', 'b', 'c']) assert.equal(service.view(room, id).gameOptions.rows, true);
  service.configureRoom(code, 'a', { name: 'y', maxPlayers: 8 });
  assert.equal(room.gameOptions.rows, true, 'other settings leave it alone');
  room.status = 'playing';
  assert.throws(() => set('a', false));
  assert.equal(room.gameOptions.rows, true);
});

test('random seating keeps the same players', async () => {
  const players = ['a', 'b', 'c', 'd', 'e', 'f'];
  const orders = new Set();
  for (let i = 0; i < 12; i++) {
    const { room, start } = setup({ gameType: 'yacht', players, options: { seating: 'random' } });
    await start();
    assert.deepEqual([...room.players].sort(), players);
    assert.deepEqual(room.players, room.tableGame.players);
    assert.deepEqual(room.gomokuSeats.filter(Boolean), room.players);
    orders.add(room.players.join());
  }
  assert.ok(orders.size > 1);
});

test('the others play on when someone leaves, and the last one wins', async () => {
  const { service, room, code, start } = setup();
  for (const id of ['a', 'b', 'c']) service.updateMemberProfile(code, id, { name: id, photo: '' });
  await start();
  service.leave(code, 'a');
  const game = room.tableGame;
  assert.equal(game.phase, 'playing');
  assert.deepEqual(game.absent, ['a']);
  assert.ok(game.wakeAt < Date.now() + 1500);
  assert.equal(room.memberProfiles.a.name, 'a');
  assert.equal(room.hostId, 'b');
  service.resignTable(code, 'b', 'game');
  assert.equal(game.phase, 'finished');
  assert.deepEqual(game.winnerIds, ['c']);
  assert.throws(() => service.resignTable(code, 'c', 'game'));
  service.returnToRoom(code, 'b');
  service.returnToRoom(code, 'c');
  assert.equal(room.tableGame, null);
  assert.deepEqual(Object.keys(room.memberProfiles).sort(), ['b', 'c']);
});

test('a team wins when the whole other team is gone', async () => {
  const { service, room, code, start } = setup({ gameType: 'tichu', players: ['a', 'b', 'c', 'd'], teams: [0, 1, 0, 1] });
  await start();
  service.leave(code, 'a');
  service.leave(code, 'b');
  assert.equal(room.tableGame.phase, 'playing');
  service.leave(code, 'd');
  assert.equal(room.tableGame.phase, 'finished');
  assert.deepEqual(room.tableGame.winnerIds, ['a', 'c']);
});

test('a reconnect keeps the seat and pushes back the clocks', async t => {
  const { service, room, code, start } = setup();
  await start();
  const { endsAt, wakeAt } = room.tableGame;
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  service.suspend(code, 'b');
  t.mock.timers.tick(5000);
  service.resume(code, 'b', 'new-b');
  assert.equal(room.tableGame.players[1], 'new-b');
  assert.ok(room.tableGame.turnIds.includes('new-b'));
  assert.equal(room.tableGame.endsAt, endsAt + 5000);
  assert.equal(room.tableGame.wakeAt, wakeAt + 5000);
  assert.equal(room.tableGame.pausedDurationMs, 5000);
  service.resignTable(code, 'new-b', 'game');
  assert.equal(service.suspend(code, 'new-b'), null);
});

test('undo can be switched off for board games', async () => {
  const { LocalRoomsService } = await import('../dist/testing/local-rooms.service.js');
  for (const gameType of ['chess', 'othello', 'go']) {
    const service = new LocalRoomsService();
    const room = service.create('x', 'a', 2, gameType, { gameOptions: { undo: false } });
    service.join(room.roomCode, 'b');
    await service.gameCommand(room.roomCode, 'a', 'start');
    await assert.rejects(service.gameCommand(room.roomCode, 'a', 'boardMove',
      { id: room.boardGame.id, moveNumber: 0, action: 'undoRequest' }), /무르기를 허용하지/);
  }
});

test('yacht can be played alone, and nobody wins when the only player leaves', async () => {
  const { service, room, start, code } = setup({ gameType: 'yacht', maxPlayer: 2, players: ['a'] });
  await start();
  assert.deepEqual(room.tableGame.players, ['a']);
  service.join(code, 'watcher');
  service.leave(code, 'a');
  assert.equal(room.tableGame.phase, 'finished');
  assert.deepEqual(room.tableGame.winnerIds, []);
  assert.equal(room.tableGame.result, '참가자가 나가 게임이 끝났어요.');
});
