import path from 'node:path';
import { findSpecMarkers } from './find-spec-markers.mjs';
import { positionAt } from './text-positions.mjs';

// Annotations sit in comments, and a comment annotates the code that
// follows it. This finds every comment holding a `@spec(...)` marker
// and the line it annotates, without knowing the language: it knows
// only what comments look like.
//
// Comment styles, by name:
// - `block`: `/* ... */`, doc comments `/** ... */` included
// - `line-slash`: `// ...`, consecutive lines forming one comment
// - `line-hash`: `# ...`, consecutive lines forming one comment
// - `line-dash`: `-- ...` as in SQL, consecutive lines forming one comment
// - `html`: `<!-- ... -->`
//
// Quoted strings on a line are skipped when looking for `block`,
// `line-slash` and `line-dash` comments, so a URL in a string isn't
// taken for one. With `line-dash` the strings are SQL's: a backtick
// isn't a quote, a backslash escapes only in an `E'...'` string, a
// string can span lines, and block comments nest. Comments inside a
// `$$...$$` body count, since that's where a function's code is. A
// dollar quote inside such a body isn't recognised, so an apostrophe
// in one can hide a comment later in the same body.

export const COMMENT_STYLES = ['block', 'line-slash', 'line-hash', 'line-dash', 'html'];
const DEFAULT_STYLES = ['block', 'line-slash', 'html'];
const STYLES_BY_EXTENSION = { '.sql': ['block', 'line-dash'] };

/** The comment styles to look for in a file, going by its extension. */
export function commentStylesFor(file) {
  return STYLES_BY_EXTENSION[path.extname(file).toLowerCase()] ?? DEFAULT_STYLES;
}

const DOLLAR_QUOTE = /\$(?:[A-Za-z_]\w*)?\$/y;

/** The dollar quote that starts at an offset, such as `$$` or `$body$`, or null. */
function dollarQuoteAt(text, offset) {
  if (offset > 0 && /\w/.test(text[offset - 1])) return null;
  DOLLAR_QUOTE.lastIndex = offset;
  return DOLLAR_QUOTE.exec(text)?.[0] ?? null;
}

/** Where a block comment ends. In SQL they nest. */
function blockCommentEnd(text, start, nests) {
  let depth = 1;
  for (let i = start + 2; i < text.length; i += 1) {
    if (text.startsWith('*/', i)) {
      depth -= 1;
      if (depth === 0) return i + 2;
      i += 1;
    } else if (nests && text.startsWith('/*', i)) {
      depth += 1;
      i += 1;
    }
  }
  return text.length;
}

/** The comments in a text, as { start, end, style }, in order. */
function findComments(text, styles) {
  const comments = [];
  const want = new Set(styles);
  const sql = want.has('line-dash');
  const quotes = sql ? `'"` : want.has('block') || want.has('line-slash') ? `'"\`` : '';
  let quote = null;
  let escapes = true;
  let body = null; // the dollar quote we're inside, in SQL
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (body && text.startsWith(body, i)) {
      i += body.length - 1;
      body = null;
      quote = null;
      continue;
    }
    if (quote) {
      if (escapes && char === '\\') i += 1;
      else if (char === quote || (char === '\n' && quote !== '`' && !sql)) quote = null;
      continue;
    }
    if (want.has('html') && text.startsWith('<!--', i)) {
      const close = text.indexOf('-->', i + 4);
      const end = close === -1 ? text.length : close + 3;
      comments.push({ start: i, end, style: 'html' });
      i = end - 1;
      continue;
    }
    if (want.has('block') && text.startsWith('/*', i)) {
      const end = blockCommentEnd(text, i, sql);
      comments.push({ start: i, end, style: 'block' });
      i = end - 1;
      continue;
    }
    const lineStyle = want.has('line-slash') && text.startsWith('//', i)
      ? 'line-slash'
      : want.has('line-hash') && char === '#' ? 'line-hash'
        : sql && text.startsWith('--', i) ? 'line-dash' : null;
    if (lineStyle) {
      const newline = text.indexOf('\n', i);
      const end = newline === -1 ? text.length : newline;
      comments.push({ start: i, end, style: lineStyle });
      i = end - 1;
      continue;
    }
    if (sql && !body && char === '$') {
      body = dollarQuoteAt(text, i);
      if (body) i += body.length - 1;
      continue;
    }
    if (quotes.includes(char)) {
      quote = char;
      escapes = !sql || (char === "'" && /(^|\W)e$/i.test(text.slice(Math.max(i - 2, 0), i)));
    }
  }
  return comments;
}

const lineStart = (text, offset) => text.lastIndexOf('\n', offset - 1) + 1;
const lineEnd = (text, offset) => {
  const newline = text.indexOf('\n', offset);
  return newline === -1 ? text.length : newline;
};
const lineText = (text, offset) =>
  text.slice(lineStart(text, offset), lineEnd(text, offset)).replace(/\r$/, '');

/**
 * Finds every comment that holds a `@spec(...)` marker. Returns
 * `{ start, end, line, endLine, references, subject }` for each, with
 * offsets into the text and 1-based lines. `references` are as
 * `findSpecMarkers` gives them, with offsets into the text. `subject`
 * is what the comment annotates, `{ line, text }`: the code before a
 * comment that ends a line, or else the first line after the comment
 * that is neither blank nor a comment; `null` when there is none.
 *
 * Line comments on consecutive lines, alone on their lines, are one
 * comment. `options.styles` lists the comment styles to look for;
 * the default leaves out `line-hash`, since `#` starts a heading in
 * Markdown, and `line-dash`, since `--` is an operator in many
 * languages. `commentStylesFor(file)` gives the styles for a file.
 */
export function findAnnotatedComments(text, options = {}) {
  const styles = options.styles ?? DEFAULT_STYLES;
  const comments = findComments(text, styles);

  // Merge runs of whole-line line comments of one style.
  const merged = [];
  for (const comment of comments) {
    const previous = merged[merged.length - 1];
    const alone = text.slice(lineStart(text, comment.start), comment.start).trim() === '';
    comment.alone = alone;
    if (
      previous && alone && previous.alone && comment.style === previous.style &&
      comment.style.startsWith('line-') &&
      text.slice(previous.end, comment.start).trim() === '' &&
      text.slice(previous.end, comment.start).split('\n').length === 2
    ) {
      previous.end = comment.end;
      continue;
    }
    merged.push({ ...comment });
  }

  const commentAt = (offset) => merged.find((c) => offset >= c.start && offset < c.end);
  const annotated = [];
  merged.forEach((comment) => {
    const body = text.slice(comment.start, comment.end);
    const references = findSpecMarkers(body).map((reference) => ({
      ...reference,
      start: comment.start + reference.start,
      end: comment.start + reference.end,
    }));
    if (!references.length) return;

    let subject = null;
    const before = text.slice(lineStart(text, comment.start), comment.start);
    if (before.trim() !== '') {
      subject = { line: positionAt(text, comment.start).line, text: lineText(text, comment.start) };
    } else {
      let offset = lineEnd(text, comment.end - 1) + 1;
      while (offset < text.length) {
        const line = lineText(text, offset);
        const first = offset + (line.length - line.trimStart().length);
        const inside = commentAt(first);
        if (line.trim() !== '' && !inside) {
          subject = { line: positionAt(text, offset).line, text: line };
          break;
        }
        offset = inside ? lineEnd(text, inside.end - 1) + 1 : lineEnd(text, offset) + 1;
      }
    }
    annotated.push({
      start: comment.start,
      end: comment.end,
      line: positionAt(text, comment.start).line,
      endLine: positionAt(text, comment.end - 1).line,
      references,
      subject,
    });
  });
  return annotated;
}
