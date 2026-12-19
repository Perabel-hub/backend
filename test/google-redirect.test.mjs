import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthService } from '../dist/auth/auth.service.js';
import { GoogleStartDto, GoogleCodeDto } from '../dist/auth/dto/auth.dto.js';
import { validate } from 'class-validator';

const production = 'https://front.perabel.net/api/auth/callback';
function service(extra = {}) {
  const config = { GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret', GOOGLE_REDIRECT_URI: production, ...extra };
  return new AuthService(null, null, null, null, { get: key => config[key] });
}
test('Google callback selection keeps production default and accepts only allowed local or configured callbacks', () => {
  const auth = service();
  assert.equal(new URL(auth.start().url).searchParams.get('redirect_uri'), production);
  for (const uri of ['http://localhost:3000/api/auth/callback', 'http://127.0.0.1:3000/api/auth/callback']) {
    const flow = auth.start(uri);
    assert.equal(new URL(flow.url).searchParams.get('redirect_uri'), uri);
    assert.match(flow.state, /^[A-Za-z0-9_-]{43}$/);
  }
  for (const uri of ['https://front.perabel.xyz/api/auth/callback', 'https://evil.example/api/auth/callback', 'http://localhost.evil.example:3000/api/auth/callback', 'http://localhost:3000/other', 'http://localhost:4000/api/auth/callback', '//evil.example']) assert.throws(() => auth.start(uri), /not allowed/);
  const custom = 'http://localhost:4000/api/auth/callback';
  assert.equal(new URL(service({ GOOGLE_REDIRECT_URIS: custom }).start(custom).url).searchParams.get('redirect_uri'), custom);
});
test('Google token exchange uses the chosen local callback and rejects unapproved overrides before contacting Google', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => { requests.push({ url, options }); return Response.json({}, { status: 400 }); });
  const auth = service(), redirectUri = 'http://localhost:3000/api/auth/callback';
  await assert.rejects(auth.google('test-code', 'v'.repeat(43), redirectUri), /Google login failed/);
  assert.equal(requests[0].options.body.get('redirect_uri'), redirectUri);
  await assert.rejects(auth.google('test-code', 'v'.repeat(43), 'https://evil.example/api/auth/callback'), /not allowed/);
  assert.equal(requests.length, 1);
});
test('Google request DTOs validate the optional callback on both start and code exchange', async () => {
  for (const Dto of [GoogleStartDto, GoogleCodeDto]) {
    const valid = Object.assign(new Dto(), { ...(Dto === GoogleCodeDto ? { code: 'code', verifier: 'v'.repeat(43) } : {}), redirectUri: 'http://localhost:3000/api/auth/callback' });
    assert.equal((await validate(valid)).length, 0);
    valid.redirectUri = 123;
    assert.ok((await validate(valid)).some(error => error.property === 'redirectUri'));
  }
});
