import fs from 'node:fs';
import path from 'node:path';
import { isMap, isScalar, isSeq, parseDocument } from 'yaml';
import { defaultFileReaders } from './file-readers.mjs';
import { namesOwnFile, pointsAt, resolveReferenceSites } from './find-references.mjs';
import { defaultNameDeclarations, readDeclaredNames } from './locate-named-root.mjs';
import { readFileText, withoutByteOrderMark } from './read-file-text.mjs';
import { SPEC_FOLDER, listFolderEntries } from './spec-folder.mjs';
import { positionAt } from './text-positions.mjs';

// Coverage asks two things of a codebase: is every requirement
// referenced by at least one `@spec(...)` marker, and does every marker
// resolve. It only reads; what counts as a requirement is whatever the
// caller points it at.

export const PLAN_FOLDER = 'plan';
export const REQUIREMENTS = 'requirements';
const SOLUTION_SPEC = 'solution-spec';

/** The file part of a path: its name without `.draft` or extension. */
const entryName = (file) => path.basename(file).split('.')[0];

/** How many parts of a target's path name folders and the file. */
function fileParts(target) {
  const specDir = path.join(target.root, SPEC_FOLDER);
  const relative = path.relative(specDir, target.file).split(path.sep);
  relative[relative.length - 1] = entryName(target.file);
  return relative.length;
}

/** Writes a path the way a reference from another package would. */
export function referenceText(name, parts) {
  return name ? `${name}:${parts.join('.')}` : parts.join('.');
}

/**
 * Lists the requirements under a resolved target: every file in a
 * folder, every key with nothing under it in a file, or the target
 * itself when nothing is under it. A folder holds only files a reader
 * is registered for, so notes such as `AGENTS.md` beside the
 * requirements aren't counted. Each is a target like the resolver
 * returns, so `pointsAt` can compare it with a reference.
 */
export function listRequirementsUnder(resolver, target, options = {}) {
  const fileReaders = options.fileReaders ?? defaultFileReaders;
  const found = [];
  const base = { ok: true, root: target.root, name: target.name };

  const leaf = (file, draft, kind, node, parts) => found.push({
    ...base, file, draft, kind, line: node.line, column: node.column, path: parts,
  });

  const fromNode = (file, draft, node, parts, depth) => {
    if (!node.children.size) {
      leaf(file, draft, parts.length > depth ? 'key' : 'file', node, parts);
      return;
    }
    for (const [key, child] of node.children) {
      fromNode(file, draft, child, [...parts, key], depth);
    }
  };

  const fromFile = (file, draft, parts, keyParts = []) => {
    const keys = resolver.readKeys(file);
    if (!keys.root) {
      leaf(file, draft, 'file', { line: keys.line, column: 1 }, parts);
      return;
    }
    let node = keys.root;
    for (const part of keyParts) node = node.children.get(part);
    if (!keyParts.length) node = { ...node, line: keys.line, column: 1 };
    fromNode(file, draft, node, [...parts, ...keyParts], parts.length);
  };

  const fromFolder = (dir, parts) => {
    for (const [name, entry] of [...listFolderEntries(dir)].sort(([a], [b]) => a.localeCompare(b))) {
      if (entry.problem) continue;
      if (entry.folder) fromFolder(entry.folder, [...parts, name]);
      else if (fileReaders[path.extname(entry.file).toLowerCase()]) {
        fromFile(entry.file, entry.draft, [...parts, name]);
      }
    }
  };

  if (target.kind === 'folder') fromFolder(target.file, target.path);
  else if (target.kind === 'file') fromFile(target.file, target.draft, target.path);
  else if (target.path) {
    const split = fileParts(target);
    fromFile(target.file, target.draft, target.path.slice(0, split), target.path.slice(split));
  } else {
    found.push(target);
  }
  return found;
}

/**
 * Finds the requirement slices in a folder, by default a package's
 * `spec/plan/`: each subfolder with a `spec/` folder of its own, one per
 * solution the package serves. Returns `{ root, name }` for each, where
 * `name` is the solution's declared name, or null.
 */
export function findSlices(planDir, options = {}) {
  let dirents;
  try {
    dirents = fs.readdirSync(planDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return dirents
    .filter((dirent) => dirent.isDirectory() && !dirent.name.startsWith('.'))
    .map((dirent) => path.join(path.resolve(planDir), dirent.name))
    .filter((root) => fs.existsSync(path.join(root, SPEC_FOLDER)))
    .sort()
    .map((root) => ({
      root,
      name: readDeclaredNames(root, options.nameDeclarations ?? defaultNameDeclarations)[0] ?? null,
    }));
}

/**
 * Reads the requirements a component lists in a solution's spec, as
 * `components.<component>.requirements`. Each entry is resolved where
 * it's written. Returns `{ entries, problem }`: each entry is
 * `{ text, file, line, column, result }`, and `problem` says why there
 * are none to read, or is null.
 */
export function readComponentRequirements(resolver, solutionRoot, component) {
  const spec = resolver.resolve(SOLUTION_SPEC, {
    file: path.join(solutionRoot, SPEC_FOLDER, 'unnamed'),
  });
  if (!spec.ok || spec.kind !== 'file') {
    return { entries: [], problem: `${solutionRoot} has no ${SPEC_FOLDER}/${SOLUTION_SPEC}.yaml` };
  }
  const text = withoutByteOrderMark(readFileText(spec.file));
  const doc = parseDocument(text, { prettyErrors: false });
  const entry = doc.getIn(['components', component], true);
  if (!isMap(entry)) {
    return { entries: [], problem: `${spec.file} has no component "${component}"` };
  }
  const list = entry.get(REQUIREMENTS, true);
  if (!isSeq(list)) {
    return { entries: [], problem: `component "${component}" in ${spec.file} lists no requirements` };
  }
  const entries = list.items
    .filter((item) => isScalar(item) && typeof item.value === 'string' && item.range)
    .map((item) => {
      const offset = item.range[0] + Math.max(text.slice(item.range[0]).indexOf(item.value), 0);
      return {
        text: item.value,
        file: spec.file,
        ...positionAt(text, offset),
        result: resolver.resolve(item.value, { file: spec.file, offset }),
      };
    });
  return { entries, problem: null };
}

/**
 * Checks that every requirement is referenced in the files given, and
 * that every `@spec(...)` marker in them resolves.
 *
 * `requirements` are targets as `listRequirementsUnder` returns them.
 * A reference covers a requirement when it names it or something
 * inside it. Every kind of reference site counts by default: a marker,
 * and a YAML value or brace or GraphQL directive argument that
 * resolves, such as `serves: [room-booking:requirements.view.day-plan]`
 * in an entity spec. `options.kinds` narrows that, as `['marker']`.
 * Only a marker is always meant as a reference, so only a marker that
 * doesn't resolve is reported. Returns:
 *
 * - `requirements`: each requirement with `references`, the sites that
 *   cover it, as `{ file, line, column, text, kind }`.
 * - `uncovered`: the requirements nothing covers.
 * - `dangling`: markers that don't resolve, as `{ file, line, column,
 *   text, kind, code, message }`.
 * - `markers`: how many markers were read.
 */
export function checkCoverage(resolver, requirements, files, options = {}) {
  const readText = options.readText ?? readFileText;
  const kinds = options.kinds ?? ['marker', 'brace', 'value'];
  const covered = requirements.map((requirement) => ({ ...requirement, references: [] }));
  const dangling = [];
  let markers = 0;
  for (const file of files) {
    let text;
    try {
      text = withoutByteOrderMark(readText(file));
    } catch {
      continue;
    }
    for (const site of resolveReferenceSites(resolver, file, text)) {
      if (site.kind === 'marker') markers += 1;
      const where = {
        file, line: site.line, column: site.column, text: site.text, kind: site.kind,
      };
      if (!site.result.ok) {
        if (site.kind === 'marker') {
          dangling.push({ ...where, code: site.result.code, message: site.result.message });
        }
        continue;
      }
      if (!kinds.includes(site.kind) || namesOwnFile(site, site.result, file)) continue;
      for (const requirement of covered) {
        if (pointsAt(site.result, requirement)) requirement.references.push(where);
      }
    }
  }
  return {
    requirements: covered,
    uncovered: covered.filter((requirement) => !requirement.references.length),
    dangling,
    markers,
  };
}
