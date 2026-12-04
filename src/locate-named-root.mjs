import fs from 'node:fs';
import path from 'node:path';
import { LineCounter, isMap, isScalar, parseDocument } from 'yaml';
import { findCheckout } from './locate-checkout.mjs';
import { readFileText } from './read-file-text.mjs';
import { SPEC_FOLDER } from './spec-folder.mjs';

export const LOCATION_MAP = 'spec-locations.yaml';

/**
 * Where a root says what it's called. A package says it in its
 * manifest. A root that isn't a package says it in the `solution`
 * field of its `spec/solution-spec.yaml`.
 */
export const defaultNameDeclarations = [
  { file: 'package.json', field: 'name' },
  { file: `${SPEC_FOLDER}/solution-spec.yaml`, field: 'solution' },
  { file: `${SPEC_FOLDER}/solution-spec.draft.yaml`, field: 'solution' },
];

/** Every name a root declares for itself, usually one. */
export function readDeclaredNames(root, declarations = defaultNameDeclarations) {
  const names = [];
  for (const { file, field } of declarations) {
    let text;
    try {
      text = readFileText(path.join(root, file));
    } catch {
      continue;
    }
    let value;
    try {
      value = file.endsWith('.json')
        ? JSON.parse(text)?.[field]
        : parseDocument(text).get(field);
    } catch {
      continue;
    }
    if (typeof value === 'string' && !names.includes(value)) names.push(value);
  }
  return names;
}

/** Reads one entry of a location map, relative to the map's folder. */
function readLocationEntry(value, dir, line) {
  if (isScalar(value)) {
    if (typeof value.value !== 'string') return null;
    return { dir: path.resolve(dir, value.value), line };
  }
  if (!isMap(value)) return null;
  const field = (key) => {
    const item = value.get(key, true);
    return isScalar(item) && item.value !== null ? String(item.value) : null;
  };
  const git = field('git');
  const ref = field('ref');
  const subpath = field('path');
  if (!git || !ref) {
    return {
      line,
      problem: `needs ${[!git && '"git"', !ref && '"ref"'].filter(Boolean).join(' and ')}`
        + ': an entry is a folder, or a mapping of git, ref and an optional path',
    };
  }
  if (subpath && (path.isAbsolute(subpath) || subpath.split(/[\\/]/).includes('..'))) {
    return { line, problem: `has path "${subpath}", which isn't inside the repository` };
  }
  return { git, ref, subpath, line };
}

/**
 * Reads the nearest location map at or above a folder. Each entry is
 * a folder relative to the map, or a git reference: `git` (the
 * repository URL), `ref` (a tag or commit) and an optional `path`
 * inside the repository. Returns `{ file, locations }`, or null when
 * there is no map. A location is `{ dir, line }` for a folder,
 * `{ git, ref, subpath, line }` for a git reference, or
 * `{ problem, line }` for an entry that is neither.
 */
export function readLocationMap(fromDir) {
  for (let dir = path.resolve(fromDir); ; dir = path.dirname(dir)) {
    const file = path.join(dir, LOCATION_MAP);
    if (fs.existsSync(file)) {
      const lineCounter = new LineCounter();
      const doc = parseDocument(readFileText(file), { lineCounter });
      const locations = new Map();
      if (isMap(doc.contents)) {
        for (const pair of doc.contents.items) {
          if (!isScalar(pair.key)) continue;
          const entry = readLocationEntry(
            pair.value,
            dir,
            lineCounter.linePos(pair.key.range[0]).line,
          );
          if (entry) locations.set(String(pair.key.value), entry);
        }
      }
      return { file, locations };
    }
    if (path.dirname(dir) === dir) return null;
  }
}

/**
 * Lists the git entries of the nearest location map that have no
 * local checkout, for a setup step to clone. Each is
 * `{ name, git, ref, path, line, tried }`, where `path` is the folder
 * inside the repository or null, and `tried` is every folder looked
 * in. Returns `{ file, missing }`, or null when there is no map.
 */
export function listMissingCheckouts(fromDir, options = {}) {
  const map = readLocationMap(fromDir);
  if (!map) return null;
  const missing = [];
  for (const [name, entry] of map.locations) {
    if (!entry.git) continue;
    const found = findCheckout(name, entry, map, options);
    if (found.root) continue;
    missing.push({
      name,
      git: entry.git,
      ref: entry.ref,
      path: entry.subpath ?? null,
      line: entry.line,
      tried: found.tried,
    });
  }
  return { file: map.file, missing };
}

/**
 * Finds the root a name stands for, as seen from a folder. The
 * referencing package's own name comes first, then the location map,
 * then each package locator. Returns `{ root }` or
 * `{ code, message, at }`, where `at` is the map entry at fault.
 */
export function locateNamedRoot(name, fromDir, options = {}) {
  const declarations = options.nameDeclarations ?? defaultNameDeclarations;
  const locators = options.packageLocators ?? [];

  if (options.ownRoot && readDeclaredNames(options.ownRoot, declarations).includes(name)) {
    return { root: options.ownRoot };
  }

  const map = readLocationMap(fromDir);
  const mapped = map?.locations.get(name);
  if (mapped) {
    const at = { file: map.file, line: mapped.line };
    if (mapped.problem) {
      return {
        code: 'location-invalid',
        message: `"${name}" in ${LOCATION_MAP} ${mapped.problem}`,
        at,
      };
    }
    let dir = mapped.dir;
    if (mapped.git) {
      const found = findCheckout(name, mapped, map, options);
      if (!found.root) return { code: found.code, message: found.message, at: found.at };
      dir = found.root;
    }
    if (!fs.existsSync(dir)) {
      return {
        code: 'location-missing',
        message: `"${name}" is mapped to ${dir}, which doesn't exist`,
        at,
      };
    }
    const declared = readDeclaredNames(dir, declarations);
    if (!declared.includes(name)) {
      return {
        code: 'name-mismatch',
        message: declared.length
          ? `"${name}" is mapped to ${dir}, which calls itself `
            + `"${declared.join('" and "')}"`
          : `"${name}" is mapped to ${dir}, which declares no name`,
        at,
      };
    }
    return { root: dir };
  }

  for (const locate of locators) {
    const root = locate(name, fromDir);
    if (root) return { root };
  }
  return {
    code: 'unknown-name',
    message: map
      ? `nothing called "${name}": it isn't in ${LOCATION_MAP} and isn't an installed package`
      : `nothing called "${name}": there's no ${LOCATION_MAP} at or above `
        + `${fromDir} and it isn't an installed package`,
    at: map ? { file: map.file, line: null } : null,
  };
}
