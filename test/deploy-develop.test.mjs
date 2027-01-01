import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/deploy-develop.sh', import.meta.url));
const linux = { skip: process.platform === 'win32' ? 'Shell tests run on Linux CI.' : false };
const sha = 'a'.repeat(40);

function setup(t) {
  const home = mkdtempSync(join(tmpdir(), 'perabel-develop-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, 'bin');
  mkdirSync(bin);
  mkdirSync(join(home, '.config', 'perabel'), { recursive: true });
  writeFileSync(join(home, '.config', 'perabel', 'game-core-token'), 'token');
  writeFileSync(join(bin, 'git'), `#!/usr/bin/env bash
case "$*" in
  clone*) mkdir -p "\${@: -1}/.git" ;;
  *rev-parse*) echo ${sha} ;;
esac
`);
  const scripts = join(home, 'perabel-develop', 'backend', 'scripts');
  mkdirSync(scripts, {recursive:true});
  mkdirSync(join(scripts, '..', '.git'));
  writeFileSync(join(scripts, 'roll.sh'), readFileSync(new URL('../scripts/roll.sh',import.meta.url)));
  writeFileSync(join(bin, 'docker'), `#!/usr/bin/env bash
echo "$*" >> "$HOME/docker.log"
case "$*" in
  *"config --services") echo go-server ;;
  *"ps -aq "*|*"ps -q "*) echo test-router ;;
  "inspect "*) echo "KIND=$TEST_KIND" ;;
  "exec "*" next GET") echo b ;;
  "exec "*" current GET") if [[ -f "$HOME/$TEST_KIND" ]]; then echo b; else echo a; fi ;;
  "exec "*" activate/b POST") touch "$HOME/$TEST_KIND" ;;
esac
`);
  for (const name of ['git', 'docker']) chmodSync(join(bin, name), 0o755);
  return {
    home,
    envFile: join(home, '.config', 'perabel', 'develop.env'),
    run: repository => spawnSync('bash', [script, sha, repository], {
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, TEST_KIND: repository.split("/").pop() }, encoding: 'utf8',
    }),
  };
}

test('first develop deployment creates private random secrets and starts dependencies without recreating live services', linux, t => {
  const { home, envFile, run } = setup(t);
  const result = run('Perabel-hub/perabel-go');
  assert.equal(result.status, 0, result.stderr);
  const env = readFileSync(envFile, 'utf8');
  const secrets = [...env.matchAll(/^(?:NATS_TOKEN|ACCESS_JWT_SECRET|REFRESH_JWT_SECRET)=([0-9a-f]{64})$/gm)].map(m => m[1]);
  assert.equal(new Set(secrets).size, 3);
  assert.equal(statSync(envFile).mode & 0o777, 0o600);
  assert.ok(secrets.every(secret => !result.stdout.includes(secret)));
  assert.match(readFileSync(join(home, 'docker.log'), 'utf8'), /up -d --build --no-recreate --wait --wait-timeout 180 mongo nats go-server\n/);
  assert.ok(existsSync(join(home, 'perabel-develop', 'backend')));
});

test('later deployments keep the environment file and update only the pushed service', linux, t => {
  const { home, envFile, run } = setup(t);
  writeFileSync(envFile, 'NATS_TOKEN=mine\nGOOGLE_CLIENT_ID=id\n');
  assert.equal(run('Perabel-hub/backend').status, 0);
  const result = run('Perabel-hub/frontend');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(envFile, 'utf8'), 'NATS_TOKEN=mine\nGOOGLE_CLIENT_ID=id\n');
  assert.doesNotMatch(result.stdout, /::warning::/);
  assert.match(readFileSync(join(home, 'docker.log'), 'utf8'), /--no-deps --force-recreate --wait --wait-timeout 180 frontend-b\n/);
  assert.doesNotMatch(readFileSync(join(home, 'docker.log'), 'utf8'), /--remove-orphans|--force-recreate .*backend-a/);
});
