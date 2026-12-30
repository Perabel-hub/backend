import assert from 'node:assert/strict';
import test from 'node:test';
import { LocalRoomsService as RoomsService } from '../dist/testing/local-rooms.service.js';
import { activeGame } from '../dist/rooms/game-snapshot.js';
import { BOARD_GAMES } from '../dist/games/catalog.js';

const DUELS = ['gomoku', ...BOARD_GAMES];

function setup(type = 'othello') {
  const worker = new RoomsService();
  const transport = { request: async request => worker.executeSnapshot(request) };
  const service = new RoomsService(transport);
  const room = service.create('room', 'a', 8, type);
  service.join(room.roomCode, 'b');
  const start = () => service.gameCommand(room.roomCode, 'a', 'start');
  return { service, room, transport, start };
}

for (const type of DUELS) {
  test(type + ' starts and only the host can reset after completion', async () => {
    const { service, room, start } = setup(type);
    await start();
    assert.equal(room.status, 'playing');
    assert.throws(() => service.reset(room.roomCode, 'a'));
    activeGame(room).phase = 'finished';
    assert.throws(() => service.reset(room.roomCode, 'b'));
    service.reset(room.roomCode, 'a');
    assert.equal(room.status, 'watting');
    assert.equal(activeGame(room), null);
  });
}

test('a game reply cannot overwrite membership, settings, profiles or chat', async () => {
  const { service, room, transport, start } = setup();
  const execute = transport.request;
  transport.request = async request => {
    assert.deepEqual(request.room.chat, []);
    assert.deepEqual(request.room.memberProfiles, {});
    const reply = await execute(request);
    return { ...reply, hostId: 'b', players: [], name: 'changed', poker: {}, returnedIds: ['b'] };
  };
  const pending = start();
  service.chat(room.roomCode, 'a', 'hello');
  service.updateMemberProfile(room.roomCode, 'a', { name: 'Alice', photo: '' });
  await assert.rejects(start());
  await pending;
  assert.equal(room.boardGame.phase, 'playing');
  assert.equal(room.hostId, 'a');
  assert.deepEqual(room.players, ['a', 'b']);
  assert.equal(room.name, 'room');
  assert.equal("poker" in room, false);
  assert.deepEqual(room.returnedIds, []);
  assert.equal(room.chat[0].text, 'hello');
  assert.equal(room.memberProfiles.a.name, 'Alice');
});

test('a late reply cannot restore a departed member', async () => {
  const { service, room, start } = setup();
  const pending = start();
  service.leave(room.roomCode, 'b');
  await assert.rejects(pending);
  assert.deepEqual(room.players, ['a']);
  assert.equal(room.status, 'watting');
  assert.equal(room.boardGame, undefined);
});

test('worker failures and mismatched replies leave the room intact and unlock retries', async () => {
  const { room, transport, start } = setup();
  const before = structuredClone(room);
  const execute = transport.request;
  transport.request = async () => { throw new Error('Unavailable'); };
  await assert.rejects(start(), /Unavailable/);
  for (const change of [{ roomCode: 'other' }, { boardGame: null }, { gameType: 'go' },
    { boardGame: { id: 'x', players: [], type: 'go', phase: 'playing' } }]) {
    transport.request = async request => ({ ...await execute(request), ...change });
    await assert.rejects(start());
    assert.deepEqual(room, before);
  }
  transport.request = execute;
  await start();
  assert.equal(room.status, 'playing');
});

test('retired game is rejected and duel seat order is passed to workers', async () => {
  const service = new RoomsService();
  assert.throws(() => service.create('retired', 'a', 8, 'poker'));
  for (const type of DUELS) {
    const { service, room, start } = setup(type);
    service.changeSeat(room.roomCode, 'a', 2);
    assert.deepEqual(room.players, ['b', 'a']);
    await start();
    assert.deepEqual(activeGame(room).players, ['b', 'a']);
  }
});

test('chess survives a threat, restores the pre-threat position and stops on king capture', async () => {
  const { service, room, start } = setup('chess');
  await start();
  const send = (actor, data) => service.gameCommand(room.roomCode, actor, 'boardMove', {
    id: room.boardGame.id, moveNumber: room.boardGame.moves.length, ...data,
  });
  for (const [actor, from, to] of [['a',53,45], ['b',12,28], ['a',54,38]])
    await send(actor,{from,to});
  const before = structuredClone(room.boardGame);
  await send('b',{from:3,to:39});
  assert.equal(room.boardGame.phase,'playing');
  assert.equal(room.boardGame.turnId,'a');
  await send('b',{action:'undoRequest'});
  await send('a',{action:'undoAccept', requestId:room.boardGame.undoRequest.requestId});
  for (const key of ['board','moves','legalMoves','fen','positions','turnId'])
    assert.deepEqual(room.boardGame[key],before[key]);
  await send('b',{from:3,to:39});
  await send('a',{from:48,to:40});
  await send('b',{from:39,to:60});
  const game = service.view(room,'a').boardGame;
  assert.equal(game.phase,'finished');
  assert.equal(game.winnerId,'b');
  assert.equal(game.canUndo,false);
  assert.equal(game.endsAt,undefined);
  assert.equal(game.fen,undefined);
  assert.equal(game.positions,undefined);
});
