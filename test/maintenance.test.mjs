import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RoomsService } from '../dist/rooms/rooms.service.js';
import { MaintenanceState } from '../dist/rooms/maintenance-state.js';
import { RoomsGateway } from '../dist/rooms/rooms.gateway.js';

test('maintenance persists across backend restarts and unlock persists too', async () => {
  let saved;
  const connection = { collection: () => ({ findOne: async () => saved, updateOne: async (filter, update) => { saved = { ...filter, ...update.$set }; } }) };
  const first = new MaintenanceState(connection);
  await first.onModuleInit();
  await first.set('draining');
  const second = new MaintenanceState(connection);
  await second.onModuleInit();
  assert.equal(second.snapshot().mode, 'draining');
  await second.set('maintenance');
  const third = new MaintenanceState(connection);
  await third.onModuleInit();
  assert.equal(third.snapshot().mode, 'maintenance');
  await third.set('normal');
  assert.equal(saved.mode, 'normal');
});

test('lock blocks admission but allows existing game commands, clears finished rooms and becomes maintenance', async () => {
  let finishStart;
  const transport = { request: request => new Promise(resolve => {
    if (request.operation === 'start') finishStart = () => resolve({ ...request.room, status: 'playing', gomoku: { id: 'g', phase: 'playing', players: request.room.players, moves: [] } });
    else resolve({ ...request.room, gomoku: { ...request.room.gomoku, phase: 'finished' } });
  }) };
  const rooms = new RoomsService(transport);
  const idle = rooms.create('idle', 'idle-host', 2);
  const room = rooms.create('active', 'a', 2);
  rooms.join(room.roomCode, 'b');
  const pending = rooms.gameCommand(room.roomCode, 'a', 'start');
  assert.equal(rooms.activeRooms().length, 1);
  const gateway = new RoomsGateway(rooms, {}, {});
  const events = [];
  const socket = id => ({ id, connected: true, data: { roomCode: id === 'idle-host' ? idle.roomCode : room.roomCode }, async leave(code) { events.push([id,'leave',code]); }, async join(code) { events.push([id,'join',code]); }, emit(name, data) { events.push([id,name,data]); } });
  const sockets = new Map(['idle-host','a','b'].map(id => [id,socket(id)]));
  gateway.server = { sockets: { sockets }, emit: (event,data) => events.push([event,data]), to: () => ({ emit() {} }) };
  assert.equal((await gateway.setMaintenance(true)).mode, 'draining');
  assert.equal(rooms.findOne(idle.roomCode), undefined);
  assert.ok(rooms.findOne(room.roomCode));
  assert.throws(() => rooms.create('blocked','x',2), /점검/);
  assert.throws(() => rooms.join(room.roomCode,'x'), /점검/);
  await assert.rejects(rooms.gameCommand(room.roomCode,'a','start'), /점검/);
  finishStart();
  await pending;
  assert.equal(rooms.activeRooms().length, 1);
  await rooms.gameCommand(room.roomCode,'a','gomokuResign');
  assert.equal((await gateway.setMaintenance(true)).mode, 'maintenance');
  assert.equal(rooms.findAll().length, 0);
  assert.equal(sockets.get('a').data.roomCode, undefined);
  assert.ok(events.some(event => event[0] === 'a' && event[1] === 'room:maintenance-closed'));
  assert.equal((await gateway.setMaintenance(false)).mode, 'normal');
  assert.ok(rooms.create('open','x',2));
  gateway.onModuleDestroy();
});

test('lock with no active games enters maintenance immediately and repeating lock is idempotent', async () => {
  const rooms = new RoomsService({});
  const gateway = new RoomsGateway(rooms, {}, {});
  gateway.server = { emit() {}, to: () => ({ emit() {} }), sockets: { sockets: new Map() } };
  assert.equal((await gateway.setMaintenance(true)).mode, 'maintenance');
  assert.equal((await gateway.setMaintenance(true)).mode, 'maintenance');
  await gateway.setMaintenance(false);
  assert.equal(rooms.maintenance.snapshot().mode, 'normal');
  gateway.onModuleDestroy();
});
