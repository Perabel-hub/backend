import assert from 'node:assert/strict';
import test from 'node:test';
import { boardLifecycle, boardView } from '../dist/rooms/board-lifecycle.js';
import { initialJanggi } from '../dist/games/board/janggi.js';

const create = type => {
  let room = { gameType:type, status:'watting', players:['a','b'], boardTurnSeconds:15, disconnected:{}, boardGame:null };
  const dispatch = async request => {
    const next = structuredClone(request.room);
    if (request.operation === 'start') {
      next.status = 'playing';
      next.boardGame = { id:'game', type, phase:'playing', players:['a','b'], board:type === 'janggi' ? initialJanggi() : Array(64).fill(''), moves:[], legalMoves:[{to:3}], turnId:'a', passes:0, captures:[0,0], startedAt:Date.now(), finishedAt:null, winnerId:null, result:'' };
    } else {
      next.boardGame.board[3] = 'b';
      next.boardGame.moves.push({to:3});
      next.boardGame.turnId = 'b';
    }
    return next;
  };
  const send = async (operation, actor='a', data={}) => {
    room = await boardLifecycle({ room:structuredClone(room), gameType:type, version:1, operation, actor, data:{id:'game', moveNumber:room.boardGame?.moves.length ?? 0,...data} }, dispatch);
    return room.boardGame;
  };
  return {send, get room(){return room;}};
};

for (const type of ['chess','othello','janggi']) {
  test(type + ' clock, agreement and undo restore authoritative state', async () => {
    const h = create(type);
    let g = await h.send('start');
    if (type === 'janggi') {
      assert.equal(g.phase,'setup');
      assert.ok(g.endsAt > Date.now() + 59000 && g.endsAt <= Date.now() + 60000);
      await assert.rejects(h.send('boardMove','a',{to:3}));
      await h.send('boardMove','a',{action:'setup',formation:3});
      await assert.rejects(h.send('boardMove','a',{action:'setup',formation:0}));
      g = await h.send('boardMove','b',{action:'setup',formation:0});
      assert.equal(g.phase,'playing');
      assert.equal(g.board[82],'N');
      assert.equal(g.board[1],'e');
      assert.ok(g.legalMoves.length);
    }
    assert.ok(g.endsAt > Date.now());
    const before = [...g.board];
    g = await h.send('boardMove','a',{to:3});
    g = await h.send('boardMove','a',{action:'undoRequest'});
    const requestId = g.undoRequest.requestId;
    await assert.rejects(h.send('boardMove','a',{action:'undoAccept',requestId}));
    await assert.rejects(h.send('boardMove','b',{action:'undoAccept',requestId:'stale'}));
    await assert.rejects(h.send('boardMove','b',{to:3}));
    g = await h.send('boardMove','b',{action:'undoAccept',requestId});
    assert.deepEqual(g.board,before);
    assert.equal(g.moves.length,0);
    assert.equal(g.turnId,'a');
    if (type === 'othello') {
      await assert.rejects(h.send('boardMove','b',{action:'drawRequest'}), /무승부를 요청할 수 없어요/);
      assert.ok(!g.drawRequest);
      return;
    }
    g = await h.send('boardMove','b',{action:'drawRequest'});
    g = await h.send('boardMove','a',{action:'drawReject',requestId:g.drawRequest.requestId});
    assert.equal(g.phase,'playing');
    g = await h.send('boardMove','a',{action:'drawRequest'});
    g = await h.send('boardMove','b',{action:'drawAccept',requestId:g.drawRequest.requestId});
    assert.equal(g.phase,'finished');
    assert.equal(g.winnerId,null);
    assert.equal(g.endsAt,undefined);
  });
}
test('deadline is authoritative even if the client attempts a move before timer callback', async () => {
  const h=create('othello');
  await h.send('start');
  h.room.boardGame.endsAt=Date.now()-1;
  const g=await h.send('boardMove','a',{to:3});
  assert.equal(g.phase,'finished');
  assert.equal(g.winnerId,'b');
  assert.equal(g.moves.length,0);
});
test('unlimited clock does not schedule timeout',async()=>{
  const h=create('chess');
  h.room.boardTurnSeconds=0;
  let g=await h.send('start');
  assert.equal(g.endsAt,undefined);
  g=await h.send('advance','');
  assert.equal(g.phase,'playing');
});

test('all 16 Janggi formation pairs use player perspective and stay private until kickoff', async () => {
  const patterns = ['ENNE', 'NENE', 'ENEN', 'NEEN'];
  const rank = (game, cells) => cells.map(i => game.board[i]).join('').toUpperCase();
  for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) {
    const h = create('janggi');
    await h.send('start');
    const han = [7,6,2,1], cho = [82,83,87,88];
    const first = await h.send('boardMove','b',{action:'setup',formation:b});
    assert.equal(rank(boardView(first,'b'),han), patterns[b]);
    assert.equal(rank(boardView(first,'a'),han), patterns[3]);
    assert.equal(rank(boardView(first,'watcher'),han), patterns[3]);
    assert.deepEqual(first.legalMoves,[]);
    const both = await h.send('boardMove','a',{action:'setup',formation:a});
    assert.equal(rank(boardView(both,'a'),han),patterns[b]);
    assert.equal(rank(boardView(both,'watcher'),cho),patterns[a]);
    assert.equal(both.turnId,'a');
    assert.equal(both.phase,'playing');
    assert.ok(both.endsAt > Date.now());
  }
});

test('an elapsed Janggi setup keeps submitted formations, fills in the default and starts the match', async () => {
  const h = create('janggi');
  await h.send('start');
  await h.send('boardMove', 'a', { action: 'setup', formation: 0 });
  assert.equal((await h.send('advance', '')).phase, 'setup');
  h.room.disconnected = { b: Date.now() + 60000 };
  h.room.boardGame.endsAt = Date.now() - 1;
  assert.equal((await h.send('advance', '')).phase, 'setup');
  h.room.disconnected = {};
  const g = await h.send('advance', '');
  assert.equal(g.phase, 'playing');
  assert.equal([82, 83, 87, 88].map(i => g.board[i]).join(''), 'ENNE');
  assert.equal([7, 6, 2, 1].map(i => g.board[i]).join(''), 'neen');
  assert.deepEqual(g.setupReady, ['a', 'b']);
  assert.ok(g.legalMoves.length);
  assert.ok(g.endsAt > Date.now());
});
