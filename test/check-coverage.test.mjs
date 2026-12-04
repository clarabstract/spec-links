import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  checkCoverage,
  createResolver,
  findSlices,
  listFilesToScan,
  listRequirementsUnder,
  readComponentRequirements,
  referenceText,
} from '../src/index.mjs';

const fixtures = fileURLToPath(new URL('./fixtures/coverage/', import.meta.url));
const at = (...parts) => path.join(fixtures, ...parts);
const bin = fileURLToPath(new URL('../bin/spec-links.mjs', import.meta.url));
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, 'coverage', ...args], {
  cwd,
  encoding: 'utf8',
});
const names = (requirements) => requirements.map((r) => referenceText(r.name, r.path));

function resolveFrom(resolver, root, reference) {
  const target = resolver.resolve(reference, { file: at(root, 'unnamed') });
  assert.equal(target.ok, true, target.message);
  return target;
}

test('a folder of requirements lists each file with a reader, not notes beside them', () => {
  const resolver = createResolver();
  const target = resolveFrom(resolver, 'orders-service', 'shop:requirements');
  const found = listRequirementsUnder(resolver, target);
  assert.deepEqual(names(found), [
    'shop:requirements.notify.receipt',
    'shop:requirements.order.cancel',
    'shop:requirements.order.place',
  ]);
  assert.equal(found[2].file, at('shop', 'spec', 'requirements', 'order', 'place.feature'));
  assert.equal(found[2].line, 1);
  assert.equal(found[2].kind, 'file');
});

test('a requirements file in a slice lists each key with nothing under it', () => {
  const resolver = createResolver();
  const whole = resolveFrom(resolver, 'sliced-service', 'shop:requirements');
  assert.deepEqual(names(listRequirementsUnder(resolver, whole)), [
    'shop:requirements.order.place',
    'shop:requirements.order.cancel',
    'shop:requirements.order.refund',
  ]);
  const group = resolveFrom(resolver, 'sliced-service', 'shop:requirements.order');
  const found = listRequirementsUnder(resolver, group);
  assert.equal(found.length, 3);
  assert.equal(found[1].kind, 'key');
  assert.equal(found[1].line, 3);
  const one = resolveFrom(resolver, 'sliced-service', 'shop:requirements.order.refund');
  assert.deepEqual(names(listRequirementsUnder(resolver, one)), ['shop:requirements.order.refund']);
});

test('slices are found in a plan folder with their solution names', () => {
  assert.deepEqual(findSlices(at('sliced-service', 'spec', 'plan')), [
    { root: at('sliced-service', 'spec', 'plan', 'shop'), name: 'shop' },
  ]);
  assert.deepEqual(findSlices(at('orders-service', 'spec', 'plan')), []);
});

test('a component\'s requirements are read from the solution spec and resolved there', () => {
  const resolver = createResolver();
  const { entries, problem } = readComponentRequirements(resolver, at('shop'), 'orders-service');
  assert.equal(problem, null);
  assert.deepEqual(entries.map((entry) => [entry.text, entry.line, entry.result.ok]), [
    ['requirements.order.place', 6, true],
    ['requirements.order.cancel', 7, true],
  ]);
  const broken = readComponentRequirements(resolver, at('shop'), 'storefront');
  assert.equal(broken.entries[0].result.ok, false);
  assert.match(readComponentRequirements(resolver, at('shop'), 'nobody').problem,
    /no component "nobody"/);
});

test('coverage reports what nothing references and markers that don\'t resolve', () => {
  const resolver = createResolver();
  const target = resolveFrom(resolver, 'orders-service', 'shop:requirements.order');
  const requirements = listRequirementsUnder(resolver, target);
  const result = checkCoverage(resolver, requirements, listFilesToScan(at('orders-service')));
  assert.equal(result.markers, 2);
  assert.deepEqual(names(result.uncovered), ['shop:requirements.order.cancel']);
  const place = result.requirements.find((r) => r.path.at(-1) === 'place');
  assert.deepEqual(place.references, [{
    file: at('orders-service', 'src', 'place.js'),
    line: 1,
    column: 10,
    text: 'shop:requirements.order.place',
    kind: 'marker',
  }]);
  assert.equal(result.dangling.length, 1);
  assert.equal(result.dangling[0].file, at('orders-service', 'src', 'gone.js'));
  assert.equal(result.dangling[0].code, 'not-found');
});

test('a reference in a spec counts unless only markers are asked for', () => {
  const resolver = createResolver();
  const target = resolveFrom(resolver, 'sliced-service', 'shop:requirements');
  const requirements = listRequirementsUnder(resolver, target);
  const files = listFilesToScan(at('sliced-service', 'src'))
    .concat(listFilesToScan(at('sliced-service', 'spec', 'entities')));
  assert.deepEqual(names(checkCoverage(resolver, requirements, files).uncovered),
    ['shop:requirements.order.refund']);
  assert.deepEqual(
    names(checkCoverage(resolver, requirements, files, { kinds: ['marker'] }).uncovered),
    ['shop:requirements.order.cancel', 'shop:requirements.order.refund'],
  );
});

test('the command line checks every slice by default, without counting the slice itself', () => {
  const result = run(at('sliced-service'));
  assert.equal(result.status, 1, result.stderr);
  const lines = result.stdout.trim().split(/\r?\n/);
  const requirements = at('sliced-service', 'spec', 'plan', 'shop', 'spec', 'requirements.yaml');
  assert.deepEqual(lines, [
    `uncovered  shop:requirements.order.refund  ${requirements}:4`,
    '3 requirements, 2 covered; 1 markers, 0 dangling',
  ]);
});

test('the command line takes requirements and a component, and prints JSON', () => {
  const result = run(at('orders-service'),
    '--requirements', 'shop:requirements', '--component', 'orders-service', '--json');
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.requirements.map((r) => r.reference), [
    'shop:requirements.order.place',
    'shop:requirements.order.cancel',
  ]);
  assert.deepEqual(report.uncovered.map((r) => r.reference), ['shop:requirements.order.cancel']);
  assert.deepEqual(report.dangling.map((d) => d.text), ['shop:requirements.order.gone']);
  assert.deepEqual(report.problems, []);
  assert.equal(report.markers, 2);
});

test('the command line exits 0 when everything is covered and resolves', () => {
  const result = run(at('sliced-service'), '--in', 'src',
    '--requirements', 'shop:requirements.order.place', '--from', 'spec/x');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stdout.trim(), '1 requirements, 1 covered; 1 markers, 0 dangling');
});

test('the command line reports requirement entries and sources it can\'t resolve', () => {
  const broken = run(at('orders-service'),
    '--requirements', 'shop:requirements', '--component', 'storefront');
  assert.equal(broken.status, 1);
  assert.match(broken.stdout, /^problem {4}.*solution-spec\.yaml:\d+: requirements\.order\.missing: /m);
  const missing = run(at('orders-service'), '--requirements', 'shop:nothing');
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /^problem {4}shop:nothing: /m);
});

test('the command line exits 2 when there is nothing to check or the options are wrong', () => {
  const none = run(at('orders-service'));
  assert.equal(none.status, 2);
  assert.match(none.stderr, /no requirements to check/);
  assert.equal(run(at('orders-service'), '--nope').status, 2);
  assert.equal(run(at('orders-service'), '--requirements').status, 2);
});
