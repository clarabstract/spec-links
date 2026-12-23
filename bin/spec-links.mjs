#!/usr/bin/env node
// spec-links resolve <reference> [--from <file>[:line[:column]]]
// spec-links references <reference> [--from <file>[:line[:column]]]
//                                   [--in <folder>]...
// spec-links coverage [--in <folder>]... [--requirements <reference>]...
//                     [--slices <folder>]... [--component <name>]
//                     [--from <file>[:line[:column]]] [--markers-only]
//                     [--json]
// spec-links missing-checkouts [--from <folder>] [--json]
// spec-links annotations <file or folder>... [--style <name>]... [--json]
//
// `resolve` prints the file and line a reference names. `references`
// prints every place that references it, looking in each --in folder
// (default: the current folder). `coverage` checks that every
// requirement is referenced by a @spec marker in the --in folders and
// that every marker there resolves. Without --from a reference is
// resolved as if written in a file in the current folder.
// `missing-checkouts` lists the git entries of the location map that
// have no local checkout. `annotations` lists each comment holding a
// @spec marker, with its references and the line it annotates. Every
// command takes --checkouts-root
// <folder>, any number of times.

import fs from 'node:fs';
import path from 'node:path';
import {
  COMMENT_STYLES,
  commentStylesFor,
  PLAN_FOLDER,
  REQUIREMENTS,
  SPEC_FOLDER,
  checkCoverage,
  createResolver,
  findAnnotatedComments,
  findReferencesTo,
  findSlices,
  isInside,
  listFilesToScan,
  listMissingCheckouts,
  listRequirementsUnder,
  readComponentRequirements,
  referenceText,
} from '../src/index.mjs';

const USAGE = 'usage: spec-links resolve|references <reference> '
  + '[--from <file>[:line[:column]]] [--in <folder>]...\n'
  + '       spec-links coverage [--in <folder>]... [--requirements <reference>]... '
  + '[--slices <folder>]... [--component <name>] [--from <file>[:line[:column]]] [--markers-only] [--json]\n'
  + '       spec-links missing-checkouts [--from <folder>] [--json]\n'
  + '       spec-links annotations <file or folder>... [--style <name>]... [--json]\n'
  + 'Every command takes --checkouts-root <folder>, any number of times.';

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

if (args[0] === 'annotations') {
  const files = [];
  const styles = [];
  let json = false;
  for (let index = 1; index < args.length; index += 1) {
    if (args[index] === '--json') {
      json = true;
    } else if (args[index] === '--style' && COMMENT_STYLES.includes(args[index + 1])) {
      styles.push(args[index + 1]);
      index += 1;
    } else if (args[index].startsWith('--')) {
      fail(`usage: spec-links annotations <file or folder>... [--style ${COMMENT_STYLES.join('|')}]... [--json]`);
    } else {
      const isFolder = fs.statSync(args[index], { throwIfNoEntry: false })?.isDirectory();
      files.push(...(isFolder
        ? listFilesToScan(args[index]).map((file) => path.relative(process.cwd(), file))
        : [args[index]]));
    }
  }
  if (!files.length) fail('annotations found no file to read');
  const listed = [];
  for (const file of files) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
    } catch (error) {
      fail(`can't read ${file}: ${error.message}`);
    }
    for (const comment of findAnnotatedComments(text, { styles: styles.length ? styles : commentStylesFor(file) })) {
      listed.push({ file, ...comment });
    }
  }
  if (json) {
    console.log(JSON.stringify(listed, null, 2));
  } else {
    for (const comment of listed) {
      const subject = comment.subject
        ? `${comment.subject.line}  ${comment.subject.text.trim()}`
        : `${comment.line}  (annotates nothing)`;
      console.log(`${comment.file}:${subject}`);
      for (const reference of comment.references) {
        console.log(`  ${reference.argument ? `${reference.argument}: ` : ''}${reference.text}`);
      }
    }
  }
  process.exit(0);
}

const [command, ...afterCommand] = args;
if (!['resolve', 'references', 'coverage'].includes(command)) fail(USAGE);
const reference = command === 'coverage' ? null : afterCommand[0];
if (command !== 'coverage' && (!reference || reference.startsWith('--'))) fail(USAGE);
const rest = command === 'coverage' ? afterCommand : afterCommand.slice(1);

let from = { file: path.join(process.cwd(), 'unnamed') };
const folders = [];
const requirementSources = [];
const sliceFolders = [];
let component = null;
let json = false;
let markersOnly = false;
const allowed = command === 'coverage'
  ? ['--from', '--in', '--requirements', '--slices', '--component', '--json', '--markers-only']
  : ['--from', '--in'];
for (let index = 0; index < rest.length; index += 1) {
  const option = rest[index];
  if (!allowed.includes(option)) fail(`unknown option ${option}`);
  if (option === '--json' || option === '--markers-only') {
    if (option === '--json') json = true;
    else markersOnly = true;
    continue;
  }
  const value = rest[index + 1];
  if (value === undefined) fail(`${option} needs a value`);
  index += 1;
  if (option === '--from') {
    const [, file, line, column] = value.match(/^(.+?)(?::(\d+)(?::(\d+))?)?$/);
    from = { file: path.resolve(file) };
    if (line) from.line = Number(line);
    if (column) from.column = Number(column);
  } else if (option === '--in') {
    folders.push(path.resolve(value));
  } else if (option === '--requirements') {
    requirementSources.push(value);
  } else if (option === '--slices') {
    sliceFolders.push(path.resolve(value));
  } else if (option === '--component') {
    component = value;
  }
}
if (!folders.length) folders.push(process.cwd());

const place = (found) => (found.line ? `${found.file}:${found.line}` : found.file);
const resolver = createResolver({ checkoutsRoot });

if (command !== 'coverage') {
  const target = resolver.resolve(reference, from);
  if (!target.ok) {
    const where = target.at ? ` (${place(target.at)})` : '';
    console.error(`${reference}: ${target.message}${where}`);
    process.exit(1);
  }
  if (command === 'resolve') {
    console.log(place(target));
  } else {
    for (const found of findReferencesTo(resolver, target, folders.flatMap(listFilesToScan))) {
      console.log(`${place(found)}:${found.column}  ${found.text}`);
    }
  }
  process.exit(0);
}

// Coverage. The requirements are each --requirements reference, or
// else every slice in spec/plan/ of each --in folder (or each --slices
// folder). With --component, only what that component lists in each
// source's solution spec.
const problems = [];
const sources = [];
for (const text of requirementSources) {
  const target = resolver.resolve(text, from);
  if (!target.ok) {
    const where = target.at ? ` (${place(target.at)})` : '';
    problems.push(`${text}: ${target.message}${where}`);
  } else {
    sources.push({ label: text, target });
  }
}
if (!requirementSources.length) {
  const planDirs = sliceFolders.length
    ? sliceFolders
    : folders.map((folder) => path.join(folder, SPEC_FOLDER, PLAN_FOLDER));
  for (const slice of planDirs.flatMap((dir) => findSlices(dir))) {
    const target = resolver.resolve(REQUIREMENTS, {
      file: path.join(slice.root, SPEC_FOLDER, 'unnamed'),
    });
    if (!target.ok) {
      problems.push(`${slice.root}: ${target.message}`);
    } else {
      sources.push({ label: slice.root, target: { ...target, name: slice.name } });
    }
  }
  if (!sources.length && !problems.length) {
    fail(`no requirements to check: no slices in ${planDirs.join(', ')} and no --requirements`);
  }
}

const requirements = [];
const seen = new Set();
const add = (found) => {
  for (const requirement of found) {
    const key = `${requirement.root}\0${requirement.path?.join('.') ?? `${requirement.file}:${requirement.line}`}`;
    if (seen.has(key)) continue;
    seen.add(key);
    requirements.push(requirement);
  }
};
for (const { target } of sources) {
  if (!component) {
    add(listRequirementsUnder(resolver, target));
    continue;
  }
  const listed = readComponentRequirements(resolver, target.root, component);
  if (listed.problem) problems.push(listed.problem);
  for (const entry of listed.entries) {
    if (!entry.result.ok) {
      problems.push(`${place(entry)}: ${entry.text}: ${entry.result.message}`);
      continue;
    }
    add(listRequirementsUnder(resolver, { ...entry.result, name: target.name }));
  }
}

// The requirements' own spec folders list them by reference, as a
// component's `requirements` does, so they never count as covering.
const sourceSpecs = sources.map(({ target }) => path.join(target.root, SPEC_FOLDER));
const files = folders.flatMap(listFilesToScan)
  .filter((file) => !sourceSpecs.some((spec) => isInside(file, spec)));
const result = checkCoverage(resolver, requirements, files, {
  kinds: markersOnly ? ['marker'] : undefined,
});
const label = (requirement) => referenceText(requirement.name, requirement.path ?? []);

if (json) {
  const out = (requirement) => ({
    reference: label(requirement),
    file: requirement.file,
    line: requirement.line,
    references: requirement.references,
  });
  console.log(JSON.stringify({
    requirements: result.requirements.map(out),
    uncovered: result.uncovered.map(out),
    dangling: result.dangling,
    problems,
    markers: result.markers,
  }, null, 2));
} else {
  for (const problem of problems) console.log(`problem    ${problem}`);
  for (const requirement of result.uncovered) {
    console.log(`uncovered  ${label(requirement)}  ${place(requirement)}`);
  }
  for (const marker of result.dangling) {
    console.log(`dangling   ${marker.file}:${marker.line}:${marker.column}  ${marker.text}  (${marker.message})`);
  }
  const covered = result.requirements.length - result.uncovered.length;
  console.log(`${result.requirements.length} requirements, ${covered} covered; `
    + `${result.markers} markers, ${result.dangling.length} dangling`);
}
process.exit(problems.length || result.uncovered.length || result.dangling.length ? 1 : 0);
