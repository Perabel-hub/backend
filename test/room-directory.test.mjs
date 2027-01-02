import 'reflect-metadata';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { once } from 'node:events';
import { Directory } from '../dist/rooms/state/directory.js';
import { command } from '../dist/rooms/state/mirror.js';
import { LocalRoomsService } from '../dist/testing/local-rooms.service.js';

function fixture(t) {
    const dir = mkdtempSync(join(tmpdir(),'room-test-'));
    const opened = new Set(), cache = new Map();
    t.after(() => { for (const db of opened) db.close(); rmSync(dir,{recursive:true,force:true}); });
    return { cache, open(slot) {
        const db = new Directory(slot, join(dir,'test.db'));
        db.routes = () => ({live:slot,web:slot});
        db.mirror.write = (_,key,value) => cache.set(key,value);
        db.mirror.read = async key => cache.get(key);
        opened.add(db);
        const service = new LocalRoomsService();
        service.directory = db;
        return service;
    }};
}

test('restore a private match with its clock, reservations and participant identities after losing both caches',async t=>{
    const {open,cache} = fixture(t);
    const a = open('a');
    const room = a.create('private','first',4,'gomoku',{password:'secret123'},'account1');
    const code = room.roomCode;
    a.join(code,'second','secret123','account2');
    await a.gameCommand(code,'first','start');
    a.suspend(code,'second',Date.now()+30000);
    a.persist(room);
    assert.ok([...cache.values()].every(body=>!body.includes('secret123')));
    assert.ok(!JSON.stringify(a.directory.list()).includes('account1'));
    cache.clear();
    const b = open('b');
    assert.equal(b.directory.owner('account1'),'a');
    assert.throws(()=>b.create('duplicate','other',4,'gomoku',{},'account1'));
    b.directory.remove(code);
    assert.equal(b.directory.list().length,1);
    const recovered = open('a'), reserved = new Map();
    await recovered.restore((user,room,id,until)=>reserved.set(user,{id,until}));
    assert.equal(reserved.size,2);
    assert.equal(reserved.get('account2').until,room.disconnected.second);
    assert.throws(()=>recovered.join(code,'third','wrong'));
    recovered.resume(code,'first','new1');
    const result = recovered.resume(code,'second','new2');
    assert.equal(result.gomoku.id,room.gomoku.id);
    assert.equal(result.gomoku.pausedAt,null);
    assert.equal(result.hostId,'new1');
    assert.equal(recovered.revealRoomPassword(code,'new1'),'secret123');
    recovered.leave(code,'new1');
    recovered.leave(code,'new2');
    assert.equal(b.directory.owner('account1'),undefined);
    assert.deepEqual(b.directory.list(),[]);
});

test('a corrupt encrypted checkpoint fails closed',async t=>{
    const {open,cache}=fixture(t);
    open('a').create('one','player',2);
    for (const key of cache.keys()) cache.set(key, Buffer.alloc(40).toString('base64'));
    await assert.rejects(open('a').restore(()=>{}));
});

test('Redis wire protocol handles fragmented snapshots and cache misses',async t=>{
    const server=net.createServer(socket=>socket.once('data',msg=>{
        if (msg.includes('missing')) return socket.end('$-1\r\n');
        socket.write('$4\r\na');
        setTimeout(()=>socket.end('bcd\r\n'),5);
    }));
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>server.close());
    const read=key=>command('127.0.0.1',['GET',key],server.address().port);
    assert.equal(await read('valid'),'abcd');
    await assert.rejects(read('missing'));
});

test('confirmed command identifiers survive restart and socket identity changes',async t=>{
    const {open}=fixture(t);
    const service=open('a');
    const room=service.create('one','first',2);
    service.join(room.roomCode,'second');
    const command={commandId:'unique-command-100'};
    await service.gameCommand(room.roomCode,'first','start',command);
    service.persist(room);
    const next=open('a');
    await next.restore(()=>{});
    next.resume(room.roomCode,'first','returning');
    next.resume(room.roomCode,'second','next');
    const replay=await next.gameCommand(room.roomCode,'returning','start',command);
    assert.equal(replay.gomoku.id,room.gomoku.id);
    await assert.rejects(next.gameCommand(room.roomCode,'next','start',command));
});

test('a restart does not give a room without input another 30 minutes',async t=>{
    t.mock.timers.enable({apis:['Date'],now:Date.now()});
    const {open}=fixture(t);
    const service=open('a');
    const room=service.create('one','first',2);
    t.mock.timers.tick(20*60_000);
    service.persist(room);
    const next=open('a');
    await next.restore(()=>{});
    assert.deepEqual(next.closeIdleRooms(),[]);
    t.mock.timers.tick(10*60_000);
    assert.deepEqual(next.closeIdleRooms().map(closed=>closed.roomCode),[room.roomCode]);
    assert.deepEqual(next.directory.list(),[]);
});

test('incremental updates stay per viewer and remove hidden fields on role change',async()=>{
    const {RoomFrames}=await import('../dist/rooms/state/frames.js');
    const frames=new RoomFrames(), first={},second={};
    const view={id:'room',hand:[1,2],score:0};
    assert.equal(frames.encode(first,view).full,true);
    assert.equal(frames.encode(second,{id:'room',score:0}).full,true);
    view.hand.push(3);
    assert.deepEqual(frames.encode(first,view).patch.changed,{hand:[1,2,3]});
    assert.deepEqual(frames.encode(second,{id:'room',score:1}).patch.changed,{score:1});
    assert.deepEqual(frames.encode(first,{id:'room',score:0}).patch.remove,['hand']);
    frames.forget(first);
    assert.equal(frames.encode(first,view).full,true);
});
