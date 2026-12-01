import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const ts = createRequire(import.meta.url)('typescript');
const exports = {};
vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/ids/snowflake.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports, process, Date });
const { SnowflakeGenerator, SNOWFLAKE_EPOCH, isSnowflakeId } = exports;

test('Snowflake IDs encode timestamp, worker and sequence as exact decimal strings', () => {
  let time = SNOWFLAKE_EPOCH + 60_000;
  const ids = new SnowflakeGenerator(17, () => time);
  const first = ids.next(), second = ids.next();
  assert.equal(typeof first, 'string');
  assert.equal(BigInt(first) >> 22n, 60_000n);
  assert.equal((BigInt(first) >> 12n) & 1023n, 17n);
  assert.equal(BigInt(second) - BigInt(first), 1n);
  time++;
  assert.equal(BigInt(ids.next()) & 4095n, 0n);
});

test('workers cannot collide and exhaustion and clock rollback fail without wrapping', () => {
  let time = SNOWFLAKE_EPOCH + 10;
  const a = new SnowflakeGenerator(0, () => time), b = new SnowflakeGenerator(1, () => time);
  const seen = new Set();
  for (let i = 0; i < 4096; i++) { seen.add(a.next()); seen.add(b.next()); }
  assert.equal(seen.size, 8192);
  assert.throws(() => a.next(), /exhausted/);
  time--;
  assert.throws(() => a.next(), /backwards/);
  time += 2;
  assert.equal(seen.has(a.next()), false);
});

test('invalid workers, timestamps and non-canonical IDs are rejected', () => {
  for (const worker of [-1, 1024, NaN, 0.5]) assert.throws(() => new SnowflakeGenerator(worker));
  for (const time of [SNOWFLAKE_EPOCH - 1, SNOWFLAKE_EPOCH + 2 ** 41, NaN]) {
    assert.throws(() => new SnowflakeGenerator(0, () => time).next());
  }
  for (const id of ['', '0', '01', '-1', '1.0', '9223372036854775808', 123]) assert.equal(isSnowflakeId(id), false);
  assert.equal(isSnowflakeId('253000000000000001'), true);
  assert.equal(JSON.parse(JSON.stringify({ id: '253000000000000001' })).id, '253000000000000001');
});
