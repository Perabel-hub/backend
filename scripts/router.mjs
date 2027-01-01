import http from 'node:http'
import net from 'node:net'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const slots = ['a','b','c']
const livePath = '/_perabel/runtime'
const key = 'perabel:live'
export function cache(host, value, port = 6379) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({host, port})
    const timer = setTimeout(() => socket.destroy(new Error('timeout')), 400)
    let reply = ''
    socket.on('error', reject).on('close', () => { clearTimeout(timer); reject(new Error('closed')) })
    socket.once('connect', () => {
      const args = value ? ['SET',key,value,'EX','10'] : ['GET',key]
      socket.write('*'+args.length+'\r\n'+args.map(x => '$'+Buffer.byteLength(x)+'\r\n'+x+'\r\n').join(''))
    })
    socket.on('data', chunk => {
      reply += chunk
      const lines = reply.split('\r\n')
      if (value && lines[0] === '+OK') resolve(true)
      else if (!value && lines.length >= 3 && lines[0] === '$'+Buffer.byteLength(lines[1])) resolve(lines[1])
      else if (reply.length < 512 && !reply.startsWith('-') && !reply.startsWith('$-1')) return
      socket.destroy()
    })
  })
}

export function router({kind, file, target, nodes = ['cache-a','cache-b']}) {
  const backend = kind === 'backend'
  let state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : {web:'a', live:'a'}
  const busy = {a:0,b:0,c:0}
  let epoch = 0
  let latest
  const save = next => {
    fs.writeFileSync(file+'.tmp', JSON.stringify(next))
    fs.renameSync(file+'.tmp', file)
    state = next
  }
  if (!fs.existsSync(file)) save(state)
  const probe = async slot => {
    const res = await fetch('http://'+target(slot)+(backend ? livePath : '/api/auth/session'),
      {signal:AbortSignal.timeout(3000),redirect:'error'})
    if (!res.ok) throw Error('unhealthy')
    if (backend) return res.json()
    await res.body?.cancel()
  }
  async function tick() {
    if (!backend) return
    const before = epoch, snapshot = state
    const stats = await probe(snapshot.live)
    if (snapshot !== state) return
    if (stats.protocol === 2 && state.draining?.length) {
      const remaining = []
      for (const slot of snapshot.draining) {
        // A stopped owner may still have durable rooms. Never recycle an unresponsive slot.
        try {
          const old = await probe(slot)
          if (!old.idle || busy[slot]) remaining.push(slot)
        } catch { remaining.push(slot) }
      }
      if (snapshot !== state) return
      if (remaining.length !== snapshot.draining.length && epoch === before)
        save({...snapshot,draining:remaining})
    }
    latest = JSON.stringify({rooms:stats.totalRooms ?? stats.rooms,playing:stats.totalPlaying ?? stats.playing,at:Date.now()})
    void Promise.allSettled(nodes.map(host => cache(host,latest)))
    if (snapshot !== state || snapshot.live === snapshot.web || !stats.idle || busy[snapshot.live]) return
    const next = await probe(snapshot.web)
    if (!next.idle || next.mode !== stats.mode || stats.mode === 'draining') return
    // No handshake, polling request or admin operation may race this idle check.
    if (epoch === before && state === snapshot && !busy[snapshot.live]) save({...state,live:state.web})
  }
  const free = slot => slots.includes(slot) && slot !== state.web &&
    (!backend || (slot !== state.live && !state.draining?.includes(slot))) && !busy[slot]
  const control = http.createServer(async (req,res) => {
    try {
      if (req.url === '/protocol') return res.end('2')
      if (req.url === '/current') return res.end(state.web)
      if (req.url === '/next') {
        const slot = slots.find(s => free(s) && s !== state.previous) || slots.find(free)
        if (!slot) throw Error('no idle slot')
        return res.end(slot)
      }
      if (req.method !== 'POST' || !/^\/activate\/[abc]$/.test(req.url)) throw Error('invalid')
      const slot = req.url.at(-1)
      if (!free(slot)) throw Error('busy')
      const candidate = await probe(slot)
      const route = state
      const active = backend ? await probe(route.live) : null
      if (!free(slot) || route !== state) throw Error('busy')
      if (backend && active.protocol === 2 && candidate.protocol === 2) {
        if (!candidate.idle || candidate.mode !== 'normal' || active.mode !== 'normal') throw Error('unsafe handoff')
        save({previous:route.web,web:slot,live:slot,draining:[...(route.draining || []),route.live]})
      } else {
        if (state.draining?.length || (backend && active.protocol === 2)) throw Error('incompatible candidate')
        save({...state,previous:state.web,web:slot})
      }
      res.end(JSON.stringify(state))
    } catch { res.writeHead(503).end('release rejected') }
  })
  function forward(req, client, head) {
    const path = req.url.split('?')[0]
    const realtime = backend && /^\/(socket\.io|admin)(\/|$)/i.test(path)
    if (realtime) epoch++
    let slot = realtime ? state.live : state.web
    if (realtime && /^\/socket\.io(\/|$)/i.test(path)) {
      const params = new URLSearchParams(req.url.split('?')[1] || '')
      const sid = params.get('sid')
      const requested = sid ? /^([abc])_/.exec(sid)?.[1] : params.get('owner')
      if (requested && state.draining?.includes(requested)) slot = requested
    }
    busy[slot]++
    client.once('close', () => { busy[slot]-- })
    const [hostname,port] = target(slot).split(':')
    const upstream = http.request({hostname,port,method:req.method,path:req.url,headers:req.headers,agent:false})
    const fail = () => {
      if (head || client.headersSent) client.destroy()
      else client.writeHead(502).end()
    }
    upstream.on('error',fail)
    client.once('close', () => upstream.destroy())
    upstream.on('response', response => {
      if (head) { response.destroy(); return client.destroy() }
      response.on('error',fail)
      client.writeHead(response.statusCode,response.headers)
      response.pipe(client)
    })
    if (head) {
      upstream.once('upgrade',(response,socket,extra) => {
        client.write('HTTP/1.1 101 Switching Protocols\r\n')
        for (let i=0;i<response.rawHeaders.length;i+=2)
          client.write(response.rawHeaders[i]+': '+response.rawHeaders[i+1]+'\r\n')
        client.write('\r\n')
        if (extra.length) client.write(extra)
        if (head.length) socket.write(head)
        socket.on('error',()=>client.destroy()).on('close',()=>client.destroy())
        client.on('close',()=>socket.destroy())
        if (client.destroyed) socket.destroy()
        else socket.pipe(client).pipe(socket)
      })
      upstream.end()
    } else req.pipe(upstream)
  }
  const server = http.createServer(async (req,res) => {
    if (backend && /^\/_perabel(?:[/?]|$)/i.test(req.url)) return res.writeHead(404).end()
    if (backend && req.method === 'GET' && req.url === '/public/live') {
      const body = await Promise.any(nodes.map(host=>cache(host))).catch(()=>latest)
      let at
      try { at = JSON.parse(body).at } catch {}
      if (!Number.isFinite(at) || Date.now()-at > 10000) return res.writeHead(503).end()
      return res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(body)
    }
    req.on('error',()=>res.destroy())
    forward(req,res)
  })
  server.on('upgrade',(req,socket,head)=>{
    socket.on('error',()=>socket.destroy())
    forward(req,socket,head)
  })
  return {server,control,tick}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const kind = process.env.KIND
  const port = kind === 'backend' ? 3001 : 3000
  const app = router({kind,file:'/state/routes.json',target:s=>kind+'-'+s+':'+port})
  app.server.listen(port)
  app.control.listen(9090,'127.0.0.1')
  setInterval(()=>app.tick().catch(()=>console.warn('Runtime probe failed')),3000)
}
