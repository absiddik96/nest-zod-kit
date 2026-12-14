/** Small value helpers shared by schema building, decorators and error mapping. */

/**
 * Whitespace (what `String.prototype.trim` removes, `\s`) and the invisible characters `trim`
 * keeps: zero-width space, non-joiner and joiner (U+200B–U+200D) and word joiner (U+2060).
 */
const BLANK = /^[\s\u200B-\u200D\u2060]*$/u;

/** `""`, or a string of only whitespace and invisible characters: nothing a user can see. */
function isBlankString(value: unknown): value is string {
  return typeof value === 'string' && BLANK.test(value);
}

/** What a value is, read without touching it (no `constructor.name`): `null`, `array` or its `typeof`. */
export function kindOf(value: unknown): string {
  if (value === null) return 'null';
  return Array.isArray(value) ? 'array' : typeof value;
}

/** Missing, `null`, or a blank string: what a required field rejects as `REQUIRED`. */
export function isBlank(value: unknown): boolean {
  return value === undefined || value === null || isBlankString(value);
}

/** Turns `""` and whitespace-only strings into `null` (Laravel's `ConvertEmptyStringsToNull`). */
export function blankToNull(value: unknown): unknown {
  return isBlankString(value) ? null : value;
}

/** Turns blank strings and `null` into `undefined`, so a default applies. */
export function blankToUndefined(value: unknown): unknown {
  return value === null || isBlankString(value) ? undefined : value;
}

/** Trims strings and leaves anything else as it is. */
export function trimString(value: unknown): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

/** Any object, arrays included: not `null`, not a primitive, not a function. */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** A plain object whose fields can be read: not `null`, not an array. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return isObject(value) && !Array.isArray(value);
}
