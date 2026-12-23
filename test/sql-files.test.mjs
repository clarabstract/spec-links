import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/spec-links.mjs', import.meta.url));
const service = fileURLToPath(new URL('./fixtures/sql/rooms-service/', import.meta.url));
const run = (...args) => {
  const result = spawnSync(process.execPath, [bin, ...args], { cwd: service, encoding: 'utf8' });
  return { status: result.status, lines: result.stdout.trim().split(/\r?\n/) };
};
const first = path.join('db', '0001-booking.sql');
const second = path.join('db', '0002-booking-identity.sql');

test('references finds markers in migrations', () => {
  assert.deepEqual(run('references', 'entities.booking.rules.valid-slot', '--in', 'db').lines, [
    `${path.join(service, first)}:7:12  entities.booking.rules.valid-slot`,
  ]);
  assert.deepEqual(run('references', 'entities.booking.identity', '--in', 'db').lines, [
    `${path.join(service, second)}:1:62  entities.booking.identity`,
  ]);
});

test('coverage reports a marker in a migration that resolves to nothing', () => {
  const { status, lines } = run('coverage', '--in', 'db', '--requirements', 'entities.booking.rules.valid-slot');
  assert.equal(status, 1);
  assert.match(lines.find((line) => line.startsWith('dangling')), /^dangling .*0002-booking-identity\.sql:2:34 {2}entities\.booking\.rules\.gone /);
});

test('annotations reads the comments in a .sql file without being told their style', () => {
  const { lines } = run('annotations', first, second);
  assert.deepEqual(run('annotations', 'db').lines, lines);
  assert.deepEqual(lines, [
    `${first}:3  CREATE TABLE booking (`,
    '  entities.booking',
    `${first}:8  CONSTRAINT booking_valid_slot CHECK (end_at > start_at)`,
    '  entities.booking.rules.valid-slot',
    `${second}:1  ALTER TABLE booking ADD UNIQUE (room_id, start_at); -- @spec(entities.booking.identity)`,
    '  entities.booking.identity',
    `${second}:2  DROP INDEX booking_old; -- @spec(entities.booking.rules.gone)`,
    '  entities.booking.rules.gone',
  ]);
});
