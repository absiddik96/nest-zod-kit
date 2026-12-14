/**
 * Field paths and keys from the client, made safe to echo in a detail or a log line.
 * Internal: not exported from the package entries.
 */

/** Longest key (or path segment) echoed back in a detail or a log line. */
export const MAX_ECHO_LENGTH = 100;

/**
 * Control, line-separator and bidi characters (embeddings, overrides, isolates and the marks
 * LRM, RLM, ALM), and lone surrogates (strict JSON decoders reject them).
 */
const UNSAFE_CLASS = String.raw`\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ud800-\udfff`;
const UNSAFE_CHARACTER = new RegExp(`^[${UNSAFE_CLASS}]$`, 'u');

/** Text with nothing `echo` escapes, and text with nothing escaped inside `["…"]` either (no `"`, `\` or `…`). */
const SAFE_TEXT = new RegExp(`^[^${UNSAFE_CLASS}]*$`, 'u');
const SAFE_QUOTED = new RegExp(`^[^"\\\\…${UNSAFE_CLASS}]*$`, 'u');

/**
 * Splits text into user-perceived characters, so a cut keeps an emoji sequence (ZWJ family, flag,
 * keycap, skin tone) whole. Without `Intl.Segmenter` (older browsers) text is cut by code point.
 */
const graphemeSegmenter =
  typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : undefined;

/**
 * Text from the client made safe to echo in a detail or a log line: control, line-separator and
 * bidi characters and lone surrogates escaped as `\uXXXX`, at most `MAX_ECHO_LENGTH` characters
 * (cut with `…`). A cut never splits a user-perceived character (an emoji sequence, a letter with
 * its combining marks) or an escape.
 *
 * @example
 * echo('a\nb'); // 'a\\u000ab'
 */
export function echo(text: string): string {
  return isShownAsIs(text, SAFE_TEXT) ? text : cut(text, escapeUnsafe);
}

/**
 * The fast path of `echo` and quoted keys: short text with nothing to escape is never cut, so it
 * is shown as it is without segmenting it (almost every key; `Intl.Segmenter` costs far more).
 */
function isShownAsIs(text: string, safe: RegExp): boolean {
  return text.length <= MAX_ECHO_LENGTH && safe.test(text);
}

function escapeUnsafe(character: string): string {
  return UNSAFE_CHARACTER.test(character) ? escaped(character) : character;
}

/** Inside `["…"]`: the quote, the backslash and `…` are escaped too, so a bare `…` there is always a cut. */
function escapeQuoted(character: string): string {
  if (character === '"' || character === '\\') return `\\${character}`;
  return character === '…' ? escaped(character) : escapeUnsafe(character);
}

/** One UTF-16 unit (every escaped character is one) as `\uXXXX`. */
function escaped(character: string): string {
  return `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`;
}

/**
 * `text` with each character escaped by `escape`, cut to `MAX_ECHO_LENGTH` with `…`. Built one
 * user-perceived character at a time, so a cut never splits one or an escape.
 */
function cut(text: string, escape: (character: string) => string): string {
  let shown = '';
  // The longest start that still leaves room for `…`.
  let fits = '';
  for (const grapheme of graphemes(text)) {
    let piece = '';
    for (const character of grapheme) piece += escape(character);
    if (shown.length + piece.length > MAX_ECHO_LENGTH) return `${fits}…`;
    shown += piece;
    if (shown.length < MAX_ECHO_LENGTH) fits = shown;
  }
  return shown;
}

/**
 * The user-perceived characters of the start of `text`: only the start can be shown, so only
 * `MAX_ECHO_LENGTH + 1` units are read and a huge key costs no more than a short one. The last
 * piece of that window may be cut short, but it is never shown: the window alone is longer than
 * the limit. Every earlier boundary is a true one: a grapheme boundary depends only on the text
 * before it and the character after it (UAX #29), and both lie inside the window.
 */
function graphemes(text: string): Iterable<string> {
  const window = text.slice(0, MAX_ECHO_LENGTH + 1);
  if (graphemeSegmenter === undefined) return window;
  return Array.from(graphemeSegmenter.segment(window), (segment) => segment.segment);
}

/**
 * Longest `field` of a detail. A path holds up to `2 * maxDepth` segments of up to
 * `MAX_ECHO_LENGTH` characters each, so without this cap one detail could take kilobytes.
 */
export const MAX_FIELD_LENGTH = 300;

/** A key written as it is: not empty, and none of `.` `[` `]` `"` `\` `…`, which the path syntax uses. */
const PLAIN_KEY = /^[^.[\]"\\…]+$/;

/**
 * An issue path as the `field` of a detail, `null` for the root. Unambiguous: one field names one path.
 * - An array index is written as its digits: `tags.0`.
 * - A plain key (not empty; no `.`, `[`, `]`, `"`, `\` or `…`) is written as it is, with control
 *   and bidi characters escaped as `\uXXXX` (so a `\` in a plain key always starts an escape).
 * - Any other key is written in brackets as a quoted string: `rec["b.c"]`, `[""]`. Inside the
 *   quotes `"` → `\"`, `\` → `\\`, `…` → `\u2026`, and unsafe characters → `\uXXXX`.
 * - Segments are joined with `.`; a bracketed segment follows the one before it directly (`a[""].b`).
 *
 * Every key but an array index may come from the client (record and map keys, unknown keys), so
 * each is cut to `MAX_ECHO_LENGTH` characters with a bare `…` (inside the quotes for a bracketed
 * key). A path longer than `MAX_FIELD_LENGTH` keeps the whole segments that fit from its start and
 * ends with `.…`, so it is never longer. A bare `…` in a field therefore always marks a cut.
 *
 * @example
 * fieldPath(['tags', 0]); // 'tags.0'
 * fieldPath(['meta', 'a.b']); // 'meta["a.b"]'
 * fieldPath([]); // null
 */
export function fieldPath(segments: readonly PropertyKey[]): string | null {
  if (segments.length === 0) return null;
  let path = '';
  // The longest start of whole segments that still leaves room for `.…`.
  let fits = '';
  for (const [index, segment] of segments.entries()) {
    const text = segmentText(segment);
    const piece = index === 0 || text.startsWith('[') ? text : `.${text}`;
    // Stop at once: the segments past the cap are never shown, so they are not escaped either.
    if (path.length + piece.length > MAX_FIELD_LENGTH) return `${fits}.…`;
    path += piece;
    if (path.length + '.…'.length <= MAX_FIELD_LENGTH) fits = path;
  }
  return path;
}

/** One segment as written in a field (see `fieldPath`). */
function segmentText(segment: PropertyKey): string {
  if (typeof segment === 'number') return String(segment);
  const key = String(segment);
  if (PLAIN_KEY.test(key)) return echo(key);
  return `["${isShownAsIs(key, SAFE_QUOTED) ? key : cut(key, escapeQuoted)}"]`;
}
