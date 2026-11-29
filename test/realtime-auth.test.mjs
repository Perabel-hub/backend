import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {BackendTokenVerifier} from '../dist/auth/backend-token-verifier.js';

test('the unified socket server verifies locally and shares in-flight checks without HTTP',async t=>{
  t.mock.method(globalThis,'fetch',()=>{throw new Error('Socket authentication must not call HTTP');});
  let calls=0;
  const identity={authenticated:true,userId:'a'.repeat(24),sessionId:randomUUID(),expiresAt:Date.now()+60000};
  const verifier=new BackendTokenVerifier({introspect:async token=>{calls++;assert.equal(token,'header.payload.signature');return identity;}});
  const replies=await Promise.all([verifier.verify('header.payload.signature'),verifier.verify('header.payload.signature')]);
  assert.equal(calls,1);assert.equal(replies[0].userId,identity.userId);assert.deepEqual(replies[0],replies[1]);
  await verifier.verify('header.payload.signature');assert.equal(calls,1);
  for(const token of [null,'','not-a-jwt','x'.repeat(5000)]) await assert.rejects(verifier.verify(token));
});
test('the unified socket verifier rejects expired, revoked or malformed account sessions',async()=>{
  const base={authenticated:true,userId:'a'.repeat(24),sessionId:randomUUID(),expiresAt:Date.now()+60000};
  for(const body of [{...base,authenticated:false},{...base,expiresAt:Date.now()-1},{...base,userId:'invalid'},{...base,sessionId:''}]) {
    const verifier=new BackendTokenVerifier({introspect:async()=>body});await assert.rejects(verifier.verify('header.payload.signature'));
  }
  const revoked=new BackendTokenVerifier({introspect:async()=>{throw new Error('Revoked');}});
  await assert.rejects(revoked.verify('header.payload.signature'),/Revoked/);
});
