// Run after the test build. This never contacts production or a Docker network.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { Directory } from '../dist/rooms/state/directory.js';
import { LocalRoomsService } from '../dist/testing/local-rooms.service.js';
for (const users of [100,500,1000]) {
  const dir=mkdtempSync(join(tmpdir(),'perabel-load-'));
  const db=new Directory('a',join(dir,'test.db'));
  try {
    db.routes=()=>({live:'a',web:'a'});
    db.mirror.write=()=>{};
    db.mirror.read=async ()=>undefined;
    const service=new LocalRoomsService();
    service.directory=db;
    const samples=[];
    for(let n=0;n<users;n+=2) {
      const start=performance.now();
      const r=service.create('QA','id'+n,2,'gomoku');
      service.join(r.roomCode,'id'+(n+1));
      await service.gameCommand(r.roomCode,r.hostId,'start');
      service.persist(r);
      samples.push(performance.now()-start);
    }
    const restarted=new LocalRoomsService();
    restarted.directory=db;
    const begin=performance.now();
    let reservations=0;
    await restarted.restore(()=>reservations++);
    assert.equal(reservations,users);
    assert.equal(restarted.activeRooms().length,users/2);
    samples.sort((a,b)=>a-b);
    console.log({users,rooms:users/2,p95CreateAndStartMs:+samples[Math.floor(samples.length*.95)].toFixed(2),
      restoreMs:Math.round(performance.now()-begin),reservations});
  } finally {
    db.close();
    rmSync(dir,{recursive:true,force:true});
  }
}
