import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import net from 'node:net'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { mkdtempSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { router,cache } from './router.mjs'

async function listen(t,s) {
  s.listen(0,'127.0.0.1')
  await once(s,'listening')
  t.after(()=>{s.closeAllConnections?.();s.close()})
  return '127.0.0.1:'+s.address().port
}

test('web releases preserve upgrades, polling, admin and disconnected rooms, including a second release',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'release-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  let idle=true, failed='b'
  const hosts={}
  for(const s of ['a','b','c']){
    const server=createServer((req,res)=>{
      if(req.url==='/_perabel/runtime'){
        if(s===failed) return res.writeHead(503).end()
        return res.end(JSON.stringify({idle:s!=='a'||idle,rooms:idle?0:1,playing:0,mode:'normal'}))
      }
      res.end(s)
    })
    server.on('upgrade',(req,socket)=>{
      const accept=createHash('sha1').update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n')
      socket.on('data',data=>{
        if((data[0]&15)===8) socket.end(Buffer.from([136,0]))
        else socket.write(Buffer.from([129,1,s.charCodeAt(0)]))
      })
    })
    hosts[s]=await listen(t,server)
  }
  const app=router({file:join(dir,'routes'),kind:'backend',target:s=>hosts[s],nodes:[]})
  const address=await listen(t,app.server)
  const admin='http://'+await listen(t,app.control)
  const read=async path=>(await fetch('http://'+address+path)).text()
  const activate=s=>fetch(admin+'/activate/'+s,{method:'POST'})
  const ws=new WebSocket('ws://'+address+'/socket.io/?transport=websocket')
  await once(ws,'open')
  t.after(()=>ws.close())
  assert.equal((await activate('b')).status,503)
  assert.equal(await read('/auth'),'a')
  failed=''
  for(const s of ['b','c']){
    assert.equal((await activate(s)).status,200)
    await app.tick()
    assert.equal(await read('/auth'),s)
    assert.equal(await read('/socket.io/?transport=polling'),'a')
    assert.equal(await read('/admin/overview'),'a')
    const reply=once(ws,'message')
    ws.send('move')
    assert.equal((await reply)[0].data,'a')
  }
  assert.equal(await (await fetch(admin+'/next')).text(),'b')
  idle=false
  ws.close()
  await once(ws,'close')
  await app.tick()
  assert.equal(await read('/admin/overview'),'a')
  assert.equal(JSON.parse(await read('/public/live')).rooms,1)
  idle=true
  await app.tick()
  assert.equal(await read('/admin/overview'),'c')
})

test('cache reader tolerates a fragmented reply and one offline node',async t=>{
  const address=await listen(t,net.createServer(socket=>socket.once('data',()=>{
    socket.write('$2\r\n')
    setTimeout(()=>socket.end('{}\r\n'),10)
  })))
  assert.equal(await Promise.any([cache('127.0.0.1',null,1),cache('127.0.0.1',null,+address.split(':')[1])]),'{}')
})

test('v2 keeps occupied slots routable while new sockets and admin switch immediately', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'directory-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hosts={}, idle={a:false,b:true,c:true}
  for(const slot of Object.keys(idle)) {
    hosts[slot]=await listen(t,createServer((req,res)=>{
      if(req.url==='/_perabel/runtime') return res.end(JSON.stringify({
        protocol:2,idle:idle[slot],rooms:idle[slot]?0:1,playing:0,mode:'normal'
      }))
      res.end(slot)
    }))
  }
  const app=router({file:join(dir,'routes'),kind:'backend',target:s=>hosts[s],nodes:[]})
  const address='http://'+await listen(t,app.server)
  const control='http://'+await listen(t,app.control)
  const read=async path=>(await fetch(address+path)).text()
  const activate=s=>fetch(control+'/activate/'+s,{method:'POST'})
  assert.equal((await activate('b')).status,200)
  assert.equal(await read('/socket.io/?transport=polling'),'b')
  assert.equal(await read('/socket.io/?sid=a_existing&transport=polling'),'a')
  assert.equal(await read('/socket.io/?owner=a'),'a')
  assert.equal(await read('/admin/overview'),'b')
  idle.b=false
  assert.equal((await activate('c')).status,200)
  assert.equal((await fetch(control+'/next')).status,503)
  idle.a=true
  await app.tick()
  assert.equal(await (await fetch(control+'/next')).text(),'a')
  assert.equal(await read('/socket.io/?owner=a'),'c')
  assert.equal(await read('/socket.io/?owner=b'),'b')
})
