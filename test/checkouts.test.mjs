import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  createResolver,
  listMissingCheckouts,
  repositoryFolderName,
  repositoryKey,
} from '../src/index.mjs';

const bin = fileURLToPath(new URL('../bin/spec-links.mjs', import.meta.url));
const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-links-checkouts-')));
after(() => fs.rmSync(top, { recursive: true, force: true }));

function write(relative, text) {
  const file = path.join(top, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
const pkg = (folder, name) => {
  write(`${folder}/package.json`, JSON.stringify({ name }));
  write(`${folder}/spec/things.yaml`, `rules:\n  ${name}-rule: from ${name}\n`);
};

// The referencing package, with a committed map and a local one.
pkg('work/app', 'app');
write('work/app/spec-locations.yaml', [
  'lib:',
  '  git: https://github.com/acme/lib-repo.git',
  '  ref: v1.0',
  'formats:',
  '  git: git@github.com:acme/mono',
  '  ref: 4f2a9c1',
  '  path: packages/formats',
  'other:',
  '  git: https://example.com/acme/other-repo',
  '  ref: v2',
  'nowhere:',
  '  git: https://github.com/acme/nowhere',
  '  ref: v1',
  'gone:',
  '  git: https://github.com/acme/gone',
  '  ref: v1',
  'no-ref:',
  '  git: https://github.com/acme/lib-repo',
  'escape:',
  '  git: https://github.com/acme/mono',
  '  ref: v1',
  '  path: ../outside',
  'sibling: ../sibling',
  '',
].join('\n'));
write('work/app/spec-locations.local.yaml', [
  'checkouts:',
  '  github.com/acme/lib-repo: ../../clones/lib-repo',
  '  https://github.com/acme/mono.git: ~/not-used-because-overridden',
  '  ssh://git@github.com/acme/mono: ../../mono',
  '  github.com/acme/gone: ../../clones/gone',
  '',
].join('\n'));
pkg('work/sibling', 'sibling');
pkg('clones/lib-repo', 'lib');
pkg('mono/packages/formats', 'formats');
pkg('roots/second/other-repo', 'other');
// A checkout of lib-repo under a checkouts root that the local map overrides.
pkg('roots/first/lib-repo', 'not-lib');

const from = { file: path.join(top, 'work/app/spec/things.yaml') };
const rootsOption = [path.join(top, 'roots/first'), path.join(top, 'roots/second')];

function assertResolves(resolver, name, folder) {
  const result = resolver.resolve(`${name}:things.rules.${name}-rule`, from);
  assert.equal(result.ok, true, result.message);
  assert.equal(result.file, path.join(top, folder, 'spec', 'things.yaml'));
  assert.equal(result.root, path.join(top, folder));
  return result;
}

test('two spellings of one repository have one key', () => {
  for (const spelling of [
    'https://github.com/acme/app.git',
    'https://user@GitHub.com/acme/app/',
    'git@github.com:acme/app.git',
    'ssh://git@github.com:22/acme/app',
    'github.com/acme/app',
  ]) {
    assert.equal(repositoryKey(spelling), 'github.com/acme/app', spelling);
  }
  assert.equal(repositoryKey('https://github.com/Acme/App'), 'github.com/Acme/App');
  assert.equal(repositoryFolderName('git@github.com:acme/spec-component.git'), 'spec-component');
});

test('a git entry resolves through the local map, by any spelling of its URL', () => {
  const resolver = createResolver();
  assertResolves(resolver, 'lib', 'clones/lib-repo');
});

test('a git entry with a path resolves inside the checkout', () => {
  // The later of two spellings of the same repository in the local map wins.
  assertResolves(createResolver(), 'formats', 'mono/packages/formats');
});

test('the local map wins over a checkouts root', () => {
  assertResolves(createResolver({ checkoutsRoot: rootsOption }), 'lib', 'clones/lib-repo');
});

test('a git entry the local map lacks is found under a checkouts root', () => {
  assertResolves(createResolver({ checkoutsRoot: rootsOption }), 'other', 'roots/second/other-repo');
  assertResolves(createResolver({ checkoutsRoot: path.join(top, 'roots/second') }),
    'other', 'roots/second/other-repo');
});

test('the local map can set the checkouts root', () => {
  const dir = path.join(top, 'with-root');
  pkg('with-root/app', 'app');
  write('with-root/app/spec-locations.yaml',
    'other:\n  git: https://example.com/acme/other-repo\n  ref: v2\n');
  write('with-root/app/spec-locations.local.yaml',
    'checkouts-root:\n  - ../../roots/first\n  - ../../roots/second\n');
  const result = createResolver().resolve('other:things.rules.other-rule',
    { file: path.join(dir, 'app/spec/things.yaml') });
  assert.equal(result.ok, true, result.message);
  assert.equal(result.root, path.join(top, 'roots/second/other-repo'));
});

test('a git entry with no checkout says which repository to clone', () => {
  const result = createResolver({ checkoutsRoot: rootsOption })
    .resolve('nowhere:things', from);
  assert.equal(result.code, 'checkout-missing');
  assert.match(result.message, /https:\/\/github\.com\/acme\/nowhere at v1/);
  assert.match(result.message, /spec-locations\.local\.yaml/);
  assert.ok(result.message.includes(path.join(top, 'roots/first')));
  assert.equal(path.basename(result.at.file), 'spec-locations.yaml');
  assert.equal(result.at.line, 11);

  const noRoot = createResolver().resolve('nowhere:things', from);
  assert.equal(noRoot.code, 'checkout-missing');
  assert.match(noRoot.message, /no checkouts root is set/);
});

test('a local map entry that does not exist is an error at that entry', () => {
  const result = createResolver().resolve('gone:things', from);
  assert.equal(result.code, 'location-missing');
  assert.equal(path.basename(result.at.file), 'spec-locations.local.yaml');
  assert.equal(result.at.line, 5);
});

test('a git entry without a ref, or with a path outside the repository, is invalid', () => {
  const resolver = createResolver();
  const noRef = resolver.resolve('no-ref:things', from);
  assert.equal(noRef.code, 'location-invalid');
  assert.match(noRef.message, /needs "ref"/);
  assert.equal(noRef.at.line, 17);
  assert.equal(resolver.resolve('escape:things', from).code, 'location-invalid');
});

test('a checkout must declare the name it is mapped to', () => {
  pkg('mismatch/app', 'app');
  write('mismatch/app/spec-locations.yaml',
    'lib:\n  git: https://github.com/acme/lib-repo\n  ref: v1\n');
  const result = createResolver({ checkoutsRoot: path.join(top, 'roots/first') })
    .resolve('lib:things', { file: path.join(top, 'mismatch/app/spec/things.yaml') });
  assert.equal(result.code, 'name-mismatch');
  assert.match(result.message, /calls itself "not-lib"/);
});

test('path entries keep working beside git entries', () => {
  assertResolves(createResolver(), 'sibling', 'work/sibling');
});

test('the missing checkouts are listed for a setup step to clone', () => {
  const listed = listMissingCheckouts(path.join(top, 'work/app'), { checkoutsRoot: rootsOption });
  assert.equal(listed.file, path.join(top, 'work/app/spec-locations.yaml'));
  assert.deepEqual(listed.missing.map((item) => item.name), ['nowhere', 'gone']);
  const [nowhere] = listed.missing;
  assert.equal(nowhere.git, 'https://github.com/acme/nowhere');
  assert.equal(nowhere.ref, 'v1');
  assert.equal(nowhere.path, null);
  assert.deepEqual(nowhere.tried, rootsOption.map((root) => path.join(root, 'nowhere')));

  const withoutRoots = listMissingCheckouts(path.join(top, 'work/app'));
  assert.deepEqual(withoutRoots.missing.map((item) => item.name), ['other', 'nowhere', 'gone']);
  assert.equal(listMissingCheckouts(path.join(top, 'roots')), null);
});

const run = (args, env = {}) => spawnSync(process.execPath, [bin, ...args], {
  cwd: path.join(top, 'work/app'),
  encoding: 'utf8',
  env: { ...process.env, SPEC_LINKS_CHECKOUTS_ROOT: '', ...env },
});

test('missing-checkouts prints one line per repository', () => {
  const result = run(['missing-checkouts', '--checkouts-root', rootsOption[1]]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/), [
    'nowhere\thttps://github.com/acme/nowhere\tv1',
    'gone\thttps://github.com/acme/gone\tv1',
  ]);
});

test('missing-checkouts --json gives the whole entry', () => {
  const result = run(['missing-checkouts', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const listed = JSON.parse(result.stdout);
  assert.equal(listed.missing.length, 3);
  assert.equal(listed.missing[0].name, 'other');
});

test('the command line takes the checkouts root from a flag or the environment', () => {
  const reference = 'other:things.rules.other-rule';
  const expected = `${path.join(top, 'roots/second/other-repo/spec/things.yaml')}:2`;
  assert.equal(run(['resolve', reference]).status, 1);
  const flag = run(['resolve', reference, '--checkouts-root', rootsOption[1]]);
  assert.equal(flag.stdout.trim(), expected, flag.stderr);
  const env = run(['resolve', reference],
    { SPEC_LINKS_CHECKOUTS_ROOT: rootsOption.join(path.delimiter) });
  assert.equal(env.stdout.trim(), expected, env.stderr);
});
