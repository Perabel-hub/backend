import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAME_TYPES } from '../dist/games/catalog.js';

const script = fileURLToPath(new URL('../scripts/compose-build.sh', import.meta.url));
const compose = readFileSync(new URL('../docker-compose.yaml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const workflow = readFileSync(new URL('../.github/workflows/deploy.yml', import.meta.url), 'utf8');
const linux = { skip: process.platform === 'win32' ? 'Shell tests run on Linux CI.' : false };

test('central Compose uses an environment-backed build-only secret', () => {
  assert.match(compose, /game_core_token:\s*environment: GAME_CORE_READ_TOKEN/);
  assert.doesNotMatch(compose, /file:.*game-core-token/);
  assert.equal((compose.match(/secrets: \[game_core_token\]/g) || []).length, GAME_TYPES.length);
  for (const game of GAME_TYPES) assert.match(compose, new RegExp(`context: \\.\\./${game}-server\\n`));
  assert.match(workflow, /source "\$HOME\/backend\/scripts\/roll\.sh"/);
  assert.doesNotMatch(workflow, /--remove-orphans/);
});

function run(t, { fileToken, envToken, alternate = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'perabel-build-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, 'bin');
  mkdirSync(bin);
  const tokenFile = alternate ? join(home, 'alternate-token') : join(home, '.config', 'perabel', 'game-core-token');
  mkdirSync(join(home, '.config', 'perabel'), { recursive: true });
  if (fileToken !== undefined) writeFileSync(tokenFile, fileToken, { mode: 0o600 });
  const marker = join(home, 'docker-ran');
  writeFileSync(join(bin, 'docker'), `#!/usr/bin/env bash
set -eu
touch "$MARKER"
test "$GAME_CORE_READ_TOKEN" = "$EXPECTED_TOKEN"
[[ "$*" == *"up -d --build --no-deps chess-server" ]]
`, { mode: 0o755 });
  const env = { ...process.env, HOME: home, PATH: bin + ':' + process.env.PATH,
    MARKER: marker, EXPECTED_TOKEN: envToken || fileToken || '' };
  delete env.GAME_CORE_READ_TOKEN;
  delete env.GAME_CORE_TOKEN_FILE;
  if (envToken !== undefined) env.GAME_CORE_READ_TOKEN = envToken;
  if (alternate) env.GAME_CORE_TOKEN_FILE = tokenFile;
  const result = spawnSync('bash', [script, 'up', '-d', '--build', '--no-deps', 'chess-server'], { env, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(existsSync(marker), result.status === 0, "Docker should run only with a valid token");
  return result;
}

test('reads existing VM token and custom token path without printing it', linux, t => {
  for (const alternate of [false, true]) {
    const result = run(t, { fileToken: 'dummy-read-token', alternate });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /dummy-read-token/);
  }
});

test('explicit environment token takes precedence over the VM file', linux, t => {
  const result = run(t, { fileToken: 'old-dummy', envToken: 'new-dummy' });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /new-dummy/);
});

test('missing, empty or malformed token fails before Docker starts', linux, t => {
  for (const fileToken of [undefined, '', 'bad token']) {
    const result = run(t, { fileToken });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /token/i);
  }
});
