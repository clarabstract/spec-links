// `@spec(...)` is found with a plain regex, so it works in any file
// without knowing the language. Inside the brackets is either one bare
// path, `@spec(entities.item.rules.one-open)`, or named lists of
// quoted paths, `@spec(enforces: ["...", "..."])`.

const MARKER = /@spec\(([^()]*)\)/g;
const QUOTED = /"([^"\n]*)"|'([^'\n]*)'/g;
const ARGUMENT = /([A-Za-z][\w-]*)\s*:\s*\[?[^:]*$/;

/**
 * Finds every reference inside a `@spec(...)` marker. Returns
 * `{ text, start, end, argument }` for each, with offsets into the text
 * given. `argument` is the name a quoted reference is listed under,
 * such as `enforces` or `partly`, or null for a bare path.
 */
export function findSpecMarkers(text) {
  const references = [];
  for (const marker of text.matchAll(MARKER)) {
    const inside = marker[1];
    const insideStart = marker.index + '@spec('.length;
    const quoted = [...inside.matchAll(QUOTED)];
    if (quoted.length) {
      for (const match of quoted) {
        const start = insideStart + match.index + 1;
        const value = match[1] ?? match[2];
        // The last `name:` before the quote, ignoring other quotes.
        const before = inside.slice(0, match.index).replace(QUOTED, '""');
        const argument = ARGUMENT.exec(before)?.[1] ?? null;
        references.push({ text: value, start, end: start + value.length, argument });
      }
      continue;
    }
    const bare = inside.trim();
    if (bare === '') continue;
    const start = insideStart + inside.indexOf(bare);
    references.push({ text: bare, start, end: start + bare.length, argument: null });
  }
  return references;
}
