import { z } from 'zod';
import { extend, type Extend, extendedResponse, type FieldDecorator, fieldDecorator } from '../field.js';
import type { SchemaMode } from '../metadata.js';
import type { FieldOptions } from '../types.js';
import { assertLengths } from './number-bounds.js';

/** Unicode normalization form of `@Str` and `@Matches`, or `false` to keep the value as sent. */
export type NormalizeForm = 'NFC' | 'NFD' | 'NFKC' | 'NFKD' | false;

/** Options of `@Str`. */
export interface StrOptions extends FieldOptions {
  /**
   * Longest length allowed (after trimming), a whole number >= 1. Required: unbounded strings are
   * a denial-of-service risk. Failure code: `TOO_LONG`.
   */
  readonly max: number;
  /**
   * Shortest length allowed (after trimming), a whole number >= 0. A blank value is never a valid
   * string, so the length is at least 1 whatever `min` says. Failure code: `TOO_SHORT`.
   */
  readonly min?: number;
  /** Trim whitespace at both ends. Default `true`. */
  readonly trim?: boolean;
  /** Unicode normalization form. Default `'NFC'`, so the same Bangla text always has one encoding. `false` turns it off. */
  readonly normalize?: NormalizeForm;
}

/**
 * A string. Trimmed and NFC-normalized by default; `max` is required.
 * Lengths are counted in Unicode code points (zod 4.6+), after trimming and normalizing:
 * `'😀'` is 1, `'বাংলা'` is 5, an emoji joined with ZWJ counts each of its parts.
 * `max` is checked before the extend callback: a longer value fails with `TOO_LONG` and the
 * callback's rules (a slow regex, say) never run on it. OpenAPI shows `minLength: 1` at least,
 * since a blank value is never a valid string. A response schema checks the type only.
 *
 * @example
 * @Str({ min: 1, max: 120 }) company!: string;
 * @Str({ max: 30 }, (s) => s.toLowerCase().regex(/^[a-z0-9_]+$/)) username!: string;
 */
export function Str<R extends z.ZodType = z.ZodString>(
  options: StrOptions,
  extendFn?: Extend<z.ZodString, R>,
): FieldDecorator<z.output<R>> {
  assertTextOptions('@Str', options);
  return fieldDecorator<z.output<R>>(
    'Str',
    (mode) =>
      (mode === 'response'
        ? extendedResponse(z.string(), () => text(options), extendFn)
        : extend(text(options), extendFn)) as z.ZodType<z.output<R>>,
    options,
  );
}

/** Options of `@Matches`. */
export interface MatchesOptions extends FieldOptions {
  /**
   * Longest length allowed (after trimming), a whole number >= 1. Required: unbounded strings are
   * a denial-of-service risk. Failure code: `TOO_LONG`.
   */
  readonly max: number;
  /**
   * Shortest length allowed (after trimming), a whole number >= 0. A blank value is never a valid
   * string, so the length is at least 1 whatever `min` says. Failure code: `TOO_SHORT`.
   */
  readonly min?: number;
  /** Trim whitespace at both ends. Default `true`. */
  readonly trim?: boolean;
  /** Unicode normalization form, applied before the regex. Default `'NFC'`. `false` turns it off. */
  readonly normalize?: NormalizeForm;
}

/**
 * A string that matches `regex`, trimmed and NFC-normalized like `@Str`. `max` is required and is
 * checked first: a longer value fails with `TOO_LONG` and the regex never runs on it. A mismatch
 * fails with `INVALID_FORMAT` (or the `error` you give). A response schema checks the type only.
 *
 * @example
 * @Matches(/^01[3-9]\d{8}$/, { max: 11, error: 'INVALID_PHONE' }) phone!: string;
 */
export function Matches<R extends z.ZodType = z.ZodString>(
  regex: RegExp,
  options: MatchesOptions,
  extendFn?: Extend<z.ZodString, R>,
): FieldDecorator<z.output<R>> {
  assertTextOptions('@Matches', options);
  if (!(regex instanceof RegExp)) throw new Error('nest-zod-kit: @Matches: the first argument must be a RegExp.');
  return fieldDecorator<z.output<R>>(
    'Matches',
    (mode: SchemaMode) =>
      (mode === 'response'
        ? extendedResponse(z.string(), () => text(options).regex(regex), extendFn)
        : extend(text(options).regex(regex), extendFn)) as z.ZodType<z.output<R>>,
    options,
  );
}

/** Normalization forms `String.prototype.normalize` knows. */
const FORMS: ReadonlySet<unknown> = new Set(['NFC', 'NFD', 'NFKC', 'NFKD']);

/** Throws at declaration for lengths that cannot work and a normalization form that does not exist. */
function assertTextOptions(decorator: string, options: StrOptions | MatchesOptions): void {
  assertLengths(decorator, options, true);
  const { normalize } = options;
  if (normalize === undefined || normalize === false || FORMS.has(normalize)) return;
  throw new Error(`nest-zod-kit: ${decorator}: normalize must be 'NFC', 'NFD', 'NFKC', 'NFKD' or false.`);
}

/**
 * The request schema of `@Str` and `@Matches`: normalized, trimmed (in that order: NFKC can turn a
 * character into a space), then the lengths. A blank value never gets here (presence turns it
 * into `null`), so `min` is at least 1, which OpenAPI shows. `abort` on `max` keeps every later
 * check (a regex, the extend callback) off an over-long value.
 */
function text(options: StrOptions | MatchesOptions): z.ZodString {
  let schema = z.string();
  if (options.normalize !== false) schema = schema.normalize(options.normalize ?? 'NFC');
  if (options.trim !== false) schema = schema.trim();
  return schema.min(Math.max(options.min ?? 0, 1)).max(options.max, { abort: true });
}
