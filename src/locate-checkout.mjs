import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LineCounter, isMap, isScalar, isSeq, parseDocument } from 'yaml';
import { readFileText } from './read-file-text.mjs';

export const LOCAL_LOCATION_MAP = 'spec-locations.local.yaml';
export const CHECKOUTS_ROOT_VARIABLE = 'SPEC_LINKS_CHECKOUTS_ROOT';

/**
 * A repository URL in the form two spellings of it share, so that
 * `git@github.com:acme/app.git`, `https://github.com/acme/app` and
 * `github.com/acme/app` are the same repository: host and path, with
 * no scheme, user, `.git` or trailing slash, the host in lower case.
 */
export function repositoryKey(url) {
  let text = String(url).trim();
  const scp = text.match(/^(?:[^@/]+@)?([^/:]{2,}):(?!\/\/)(.+)$/);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    text = text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^[^@/]+@/, '');
  } else if (scp) {
    text = `${scp[1]}/${scp[2]}`;
  }
  text = text.replace(/\\/g, '/').replace(/\/+$/, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  const slash = text.indexOf('/');
  if (slash === -1) return text.toLowerCase();
  return text.slice(0, slash).toLowerCase().replace(/:\d+$/, '') + text.slice(slash);
}

/** The folder a repository is usually cloned into: its last path part. */
export function repositoryFolderName(url) {
  const key = repositoryKey(url);
  return key.slice(key.lastIndexOf('/') + 1);
}

function expandHome(text) {
  if (text === '~') return os.homedir();
  if (text.startsWith('~/') || text.startsWith('~\\')) return path.join(os.homedir(), text.slice(2));
  return text;
}

/** A path from a settings file: `~` is the home folder, relative is from `base`. */
export function settingPath(text, base) {
  return path.resolve(base, expandHome(String(text)));
}

/**
 * Reads the local location map beside a committed one: where this
 * computer keeps its checkouts. Returns
 * `{ file, checkouts, checkoutsRoots }` or null when there is none.
 * `checkouts` maps a repository key to `{ dir, line }`;
 * `checkoutsRoots` is a list of folders.
 */
export function readLocalLocationMap(dir) {
  const file = path.join(dir, LOCAL_LOCATION_MAP);
  if (!fs.existsSync(file)) return null;
  const lineCounter = new LineCounter();
  const doc = parseDocument(readFileText(file), { lineCounter });
  const lineOf = (node) => lineCounter.linePos(node.range[0]).line;
  const checkouts = new Map();
  const checkoutsRoots = [];
  if (isMap(doc.contents)) {
    const roots = doc.contents.get('checkouts-root', true);
    for (const item of isSeq(roots) ? roots.items : [roots]) {
      if (isScalar(item) && typeof item.value === 'string') {
        checkoutsRoots.push(settingPath(item.value, dir));
      }
    }
    const listed = doc.contents.get('checkouts', true);
    if (isMap(listed)) {
      for (const pair of listed.items) {
        if (!isScalar(pair.key) || !isScalar(pair.value)) continue;
        if (typeof pair.value.value !== 'string') continue;
        checkouts.set(repositoryKey(pair.key.value), {
          dir: settingPath(pair.value.value, dir),
          line: lineOf(pair.key),
        });
      }
    }
  }
  return { file, checkouts, checkoutsRoots };
}

/** Folders listed in an environment variable, split like PATH. */
export function checkoutsRootsFromEnvironment(env = process.env) {
  const value = env[CHECKOUTS_ROOT_VARIABLE];
  if (!value) return [];
  return value.split(path.delimiter).filter(Boolean).map((item) => settingPath(item, process.cwd()));
}

/**
 * Every folder to look for checkouts in, first match wins: the
 * `checkoutsRoot` option, then the local map's `checkouts-root`, then
 * the environment variable.
 */
export function checkoutsRootsFor(local, options = {}) {
  const given = options.checkoutsRoot ?? [];
  return [
    ...(Array.isArray(given) ? given : [given]).map((item) => settingPath(item, process.cwd())),
    ...(local?.checkoutsRoots ?? []),
    ...checkoutsRootsFromEnvironment(options.env),
  ];
}

/**
 * Finds the local checkout of a git entry in a location map. Looks in
 * the local map first, then for a folder named after the repository in
 * each checkouts root. Returns `{ root, checkout }`, or
 * `{ code, message, at, tried }` when there is no checkout.
 */
export function findCheckout(name, entry, map, options = {}) {
  const local = map.local === undefined ? readLocalLocationMap(path.dirname(map.file)) : map.local;
  const key = repositoryKey(entry.git);
  const withSubpath = (checkout) => ({
    checkout,
    root: entry.subpath ? path.resolve(checkout, entry.subpath) : checkout,
  });

  const listed = local?.checkouts.get(key);
  if (listed) {
    if (!fs.existsSync(listed.dir)) {
      return {
        code: 'location-missing',
        message: `${entry.git} is mapped to ${listed.dir}, which doesn't exist`,
        at: { file: local.file, line: listed.line },
        tried: [listed.dir],
      };
    }
    return withSubpath(listed.dir);
  }

  const roots = checkoutsRootsFor(local, options);
  const tried = roots.map((root) => path.join(root, repositoryFolderName(entry.git)));
  const found = tried.find((dir) => fs.existsSync(dir));
  if (found) return withSubpath(found);

  const where = roots.length
    ? `isn't in ${LOCAL_LOCATION_MAP} or the checkouts root (${roots.join(', ')})`
    : `isn't in ${LOCAL_LOCATION_MAP} and no checkouts root is set`;
  return {
    code: 'checkout-missing',
    message: `"${name}" is in ${entry.git} at ${entry.ref}, which has no local checkout: `
      + `it ${where}. Clone it and list it in ${LOCAL_LOCATION_MAP}`
      + (roots.length ? `, or clone it into ${roots[0]}` : `, or set a checkouts root`),
    at: { file: map.file, line: entry.line },
    tried,
  };
}
