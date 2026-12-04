#!/usr/bin/env node
// spec-links resolve <reference> [--from <file>[:line[:column]]]
// spec-links references <reference> [--from <file>[:line[:column]]]
//                                   [--in <folder>]...
// spec-links missing-checkouts [--from <folder>] [--json]
//
// `resolve` prints the file and line a reference names. `references`
// prints every place that references it, looking in each --in folder
// (default: the current folder). Without --from the reference is
// resolved as if written in a file in the current folder.
// `missing-checkouts` lists the git entries of the location map that
// have no local checkout. Every command takes --checkouts-root
// <folder>, any number of times.

import path from 'node:path';
import {
  createResolver,
  findReferencesTo,
  listFilesToScan,
  listMissingCheckouts,
} from '../src/index.mjs';

function fail(message) {
  console.error(`spec-links: ${message}`);
  process.exit(2);
}

/** Takes each --checkouts-root out of the arguments. */
function takeCheckoutsRoots(args) {
  const roots = [];
  for (let index = args.indexOf('--checkouts-root'); index !== -1;
    index = args.indexOf('--checkouts-root')) {
    if (args[index + 1] === undefined) fail('--checkouts-root needs a value');
    roots.push(path.resolve(args[index + 1]));
    args.splice(index, 2);
  }
  return roots;
}

const args = process.argv.slice(2);
const checkoutsRoot = takeCheckoutsRoots(args);

if (args[0] === 'missing-checkouts') {
  let fromDir = process.cwd();
  let json = false;
  for (let index = 1; index < args.length; index += 1) {
    if (args[index] === '--json') {
      json = true;
    } else if (args[index] === '--from' && args[index + 1] !== undefined) {
      fromDir = path.resolve(args[index + 1]);
      index += 1;
    } else {
      fail(`usage: spec-links missing-checkouts [--from <folder>] [--json] `
        + '[--checkouts-root <folder>]...');
    }
  }
  const listed = listMissingCheckouts(fromDir, { checkoutsRoot });
  const missing = listed?.missing ?? [];
  if (json) {
    console.log(JSON.stringify({ file: listed?.file ?? null, missing }, null, 2));
  } else {
    for (const item of missing) {
      console.log([item.name, item.git, item.ref, item.path ?? ''].join('\t').trimEnd());
    }
  }
  process.exit(0);
}

const [command, reference, ...rest] = args;
if (!['resolve', 'references'].includes(command) || !reference) {
  fail('usage: spec-links resolve|references <reference> '
    + '[--from <file>[:line[:column]]] [--in <folder>]... '
    + '[--checkouts-root <folder>]...\n'
    + '       spec-links missing-checkouts [--from <folder>] [--json] '
    + '[--checkouts-root <folder>]...');
}

let from = { file: path.join(process.cwd(), 'unnamed') };
const folders = [];
for (let index = 0; index < rest.length; index += 2) {
  const value = rest[index + 1];
  if (value === undefined) fail(`${rest[index]} needs a value`);
  if (rest[index] === '--from') {
    const [, file, line, column] = value.match(/^(.+?)(?::(\d+)(?::(\d+))?)?$/);
    from = { file: path.resolve(file) };
    if (line) from.line = Number(line);
    if (column) from.column = Number(column);
  } else if (rest[index] === '--in') {
    folders.push(path.resolve(value));
  } else {
    fail(`unknown option ${rest[index]}`);
  }
}

const place = (found) => (found.line ? `${found.file}:${found.line}` : found.file);

const resolver = createResolver({ checkoutsRoot });
const target = resolver.resolve(reference, from);
if (!target.ok) {
  const where = target.at ? ` (${place(target.at)})` : '';
  console.error(`${reference}: ${target.message}${where}`);
  process.exit(1);
}

if (command === 'resolve') {
  console.log(place(target));
} else {
  const files = (folders.length ? folders : [process.cwd()]).flatMap(listFilesToScan);
  for (const found of findReferencesTo(resolver, target, files)) {
    console.log(`${place(found)}:${found.column}  ${found.text}`);
  }
}
