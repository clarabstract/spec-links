import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commentStylesFor, findAnnotatedComments, findSpecMarkers } from '../src/index.mjs';

test('a doc comment annotates the declaration after it', () => {
  const text = [
    '// https://example.com/format',
    "import type { X } from 'x';",
    '',
    '/**',
    ' * Runs it.',
    ' *',
    ' * @spec(app:requirements.run.once)',
    ' * @spec(partly: "app:requirements.run.fast")',
    ' */',
    'export declare function run(): void;',
  ].join('\n');
  const [comment, ...rest] = findAnnotatedComments(text);
  assert.equal(rest.length, 0);
  assert.equal(comment.line, 4);
  assert.equal(comment.endLine, 9);
  assert.deepEqual(comment.subject, { line: 10, text: 'export declare function run(): void;' });
  assert.deepEqual(comment.references.map((r) => [r.text, r.argument]), [
    ['app:requirements.run.once', null],
    ['app:requirements.run.fast', 'partly'],
  ]);
  assert.equal(text.slice(comment.references[0].start, comment.references[0].end), 'app:requirements.run.once');
});

test('consecutive line comments are one comment, and blank lines and other comments are skipped', () => {
  const text = [
    '// Does a thing.',
    '// @spec(a.b)',
    '',
    '/* unrelated */',
    '  const thing = 1;',
  ].join('\r\n');
  const [comment] = findAnnotatedComments(text);
  assert.equal(comment.line, 1);
  assert.equal(comment.endLine, 2);
  assert.deepEqual(comment.subject, { line: 5, text: '  const thing = 1;' });
});

test('a comment that ends a line annotates that line', () => {
  const [comment] = findAnnotatedComments('handle(x); // @spec(a.b)\nnext();');
  assert.deepEqual(comment.subject, { line: 1, text: 'handle(x); // @spec(a.b)' });
});

test('a URL in a string is not a comment', () => {
  const text = "const u = 'https://x.test/a'; // @spec(a.b)\n";
  const found = findAnnotatedComments(text);
  assert.equal(found.length, 1);
  assert.equal(found[0].references[0].text, 'a.b');
});

test('hash comments only when asked, and HTML comments by default', () => {
  const text = '# @spec(a.b)\nrun\n<!-- @spec(c.d) -->\n## Heading\n';
  assert.deepEqual(findAnnotatedComments(text).map((c) => c.references[0].text), ['c.d']);
  const hashed = findAnnotatedComments(text, { styles: ['line-hash'] });
  assert.deepEqual(hashed.map((c) => [c.references[0].text, c.subject.text]), [['a.b', 'run']]);
});

test('a comment with no marker, or nothing after it, is handled', () => {
  assert.deepEqual(findAnnotatedComments('/** plain */\nx'), []);
  assert.equal(findAnnotatedComments('x\n/** @spec(a.b) */\n').at(0).subject, null);
});

test('markers report the argument a quoted reference is listed under', () => {
  const found = findSpecMarkers('@spec(serves: ["s:r.a"], enforces: ["e.x", "e.y"])');
  assert.deepEqual(found.map((r) => [r.text, r.argument]), [
    ['s:r.a', 'serves'], ['e.x', 'enforces'], ['e.y', 'enforces'],
  ]);
});

test('in SQL, a dash comment annotates the table, column or constraint after it', () => {
  const text = [
    '-- One slot in one room.',
    '-- @spec(entities.booking)',
    'CREATE TABLE booking (',
    "  note text DEFAULT 'a--b', -- @spec(entities.booking.properties.note)",
    "  path text DEFAULT 'c:\\', -- @spec(entities.booking.properties.path)",
    "  name text DEFAULT E'it\\'s', -- @spec(entities.booking.properties.name)",
    '  /* @spec(entities.booking.rules.valid-slot) */',
    '  CHECK (end_at > start_at)',
    ');',
  ].join('\n');
  const found = findAnnotatedComments(text, { styles: commentStylesFor('db/0001.SQL') });
  assert.deepEqual(found.map((c) => [c.references[0].text, c.subject.line]), [
    ['entities.booking', 3],
    ['entities.booking.properties.note', 4],
    ['entities.booking.properties.path', 5],
    ['entities.booking.properties.name', 6],
    ['entities.booking.rules.valid-slot', 8],
  ]);
  assert.equal(found[0].line, 1);
});

test('SQL strings span lines, dollar quotes hold code, and block comments nest', () => {
  const styles = commentStylesFor('x.sql');
  const subjects = (text) => findAnnotatedComments(text, { styles })
    .map((c) => [c.references[0].text, c.subject?.line]);
  assert.deepEqual(subjects("COMMENT ON TABLE b IS 'A room\n  -- @spec(a.no) /*\n of a member''s'; -- @spec(a.one)"),
    [['a.one', 3]]);
  assert.deepEqual(subjects("a text DEFAULT $$it's$$, -- @spec(a.one)\nb text -- @spec(a.two)"),
    [['a.one', 1], ['a.two', 2]]);
  assert.deepEqual(subjects("AS $body$\n  -- it's @spec(a.one)\n  IF x = $1 THEN\n$body$; -- @spec(a.two)"),
    [['a.one', 3], ['a.two', 4]]);
  assert.equal(findAnnotatedComments('/* a /* b */ -- @spec(a.one) */ x', { styles })[0].start, 0);
});

test('dashes start a comment only where they are asked for', () => {
  assert.deepEqual(findAnnotatedComments('x-- // @spec(a.b)', { styles: commentStylesFor('x.js') })
    .map((c) => c.subject.text), ['x-- // @spec(a.b)']);
  assert.deepEqual(findAnnotatedComments('-- @spec(a.b)\ny'), []);
});
