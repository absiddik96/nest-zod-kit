import { z } from 'zod';
import { ErrorCode } from '../error-codes.js';
import { extend, type Extend, extendedResponse, type FieldDecorator, fieldDecorator } from '../field.js';
import type { SchemaMode } from '../metadata.js';
import type { FieldOptions } from '../types.js';

/** A bound of `@DateOnly`/`@DateTime`: an ISO string, or `'now'` (evaluated each time a value is checked). */
export type DateBound = 'now' | (string & {});

/** Options of `@DateOnly`. */
export interface DateOnlyOptions extends FieldOptions {
  /**
   * Earliest date allowed (inclusive), `YYYY-MM-DD` or `'now'` (today's date in UTC).
   * Failure code: `TOO_EARLY` with `params: { min }` (the date the value was compared with).
   */
  readonly min?: DateBound;
  /** Latest date allowed (inclusive), `YYYY-MM-DD` or `'now'` (today in UTC). Failure code: `TOO_LATE` with `params: { max }`. */
  readonly max?: DateBound;
}

/** Bounds of a date schema and how to turn `'now'` into a comparable string. */
interface DateRange {
  readonly min?: DateBound;
  readonly max?: DateBound;
  readonly now: () => string;
}

const isoDate = z.iso.date();
const isoDateTime = z.iso.datetime({ offset: true });

/**
 * A calendar date, `YYYY-MM-DD`, trimmed (real dates only: `2025-02-30` fails with `INVALID_DATE`).
 * The value stays a string. `'now'` in `min`/`max` means today's date in UTC; `min` after `max`
 * throws at declaration. A response schema takes a string as it is, or a `Date`, which it writes
 * as its UTC date (`YYYY-MM-DD`); no format or bounds are checked.
 *
 * @example
 * @DateOnly({ max: 'now' }) birthDate!: string;
 * @DateOnly({ min: '2020-01-01' }) startDate!: string;
 */
export function DateOnly<R extends z.ZodType = z.ZodString>(
  options: DateOnlyOptions = {},
  extendFn?: Extend<z.ZodString, R>,
): FieldDecorator<z.output<R>> {
  assertBounds(options, isoDate, (bound) => `@DateOnly: '${bound}' is not 'now' or a YYYY-MM-DD date.`);
  assertOrder('@DateOnly', options);
  const range: DateRange = { ...options, now: () => utcDate(new Date()) };
  return fieldDecorator<z.output<R>>(
    'DateOnly',
    (mode: SchemaMode) => {
      const request = (): z.ZodString => withRange(trimmedFormat(z.iso.date({ abort: true })), range);
      if (mode === 'response')
        return extendedResponse(responseDate(utcDate), request, extendFn) as z.ZodType<z.output<R>>;
      return extend(request(), extendFn) as z.ZodType<z.output<R>>;
    },
    options,
  );
}

/** Options of `@DateTime`. */
export interface DateTimeOptions extends FieldOptions {
  /**
   * Earliest instant allowed (inclusive), an ISO date-time or `'now'`.
   * Failure code: `TOO_EARLY` with `params: { min }` (the instant the value was compared with).
   */
  readonly min?: DateBound;
  /** Latest instant allowed (inclusive), an ISO date-time or `'now'`. Failure code: `TOO_LATE` with `params: { max }`. */
  readonly max?: DateBound;
  /**
   * Accept a UTC offset (`+06:00`) besides `Z`. Default `true`. With `false` only `Z` is accepted.
   * A date-time without either (local time) is always rejected.
   */
  readonly offset?: boolean;
}

/**
 * An ISO 8601 date-time such as `2025-06-01T09:30:00+06:00`. The value stays a string, as sent (trimmed).
 * Bounds are compared as instants, so offsets are taken into account, at full precision
 * (`.0000001` is after `.000`); `min` after `max` throws at declaration. A response schema takes a
 * string as it is, or a `Date`, which it writes with `toISOString()`; no format or bounds are checked.
 *
 * @example
 * @DateTime({ min: 'now' }) publishAt!: string;
 * @DateTime({ offset: false }) createdAt!: string;
 */
export function DateTime<R extends z.ZodType = z.ZodString>(
  options: DateTimeOptions = {},
  extendFn?: Extend<z.ZodString, R>,
): FieldDecorator<z.output<R>> {
  assertBounds(
    options,
    isoDateTime,
    (bound) => `@DateTime: '${bound}' is not 'now' or an ISO date-time with Z or an offset.`,
  );
  assertOrder('@DateTime', options);
  const range: DateRange = { ...options, now: () => new Date().toISOString() };
  return fieldDecorator<z.output<R>>(
    'DateTime',
    (mode: SchemaMode) => {
      const request = (): z.ZodString =>
        withRange(trimmedFormat(z.iso.datetime({ offset: options.offset !== false, abort: true })), range);
      if (mode === 'response') {
        return extendedResponse(
          responseDate((date) => date.toISOString()),
          request,
          extendFn,
        ) as z.ZodType<z.output<R>>;
      }
      return extend(request(), extendFn) as z.ZodType<z.output<R>>;
    },
    options,
  );
}

/** Throws at declaration time when `min` or `max` is neither `'now'` nor in `format`. */
function assertBounds(
  options: { readonly min?: DateBound; readonly max?: DateBound },
  format: z.ZodType<string>,
  describe: (bound: string) => string,
): void {
  for (const bound of [options.min, options.max]) {
    if (bound === undefined || bound === 'now' || format.safeParse(bound).success) continue;
    throw new Error(`nest-zod-kit: ${describe(bound)}`);
  }
}

/** Throws at declaration time when both bounds are fixed and `min` is after `max`. */
function assertOrder(decorator: string, options: { readonly min?: DateBound; readonly max?: DateBound }): void {
  const { min, max } = options;
  if (min === undefined || max === undefined || min === 'now' || max === 'now') return;
  if (compare(min, max) > 0) throw new Error(`nest-zod-kit: ${decorator}: min '${min}' is after max '${max}'.`);
}

/** Characters of the date part of an ISO date-time (`YYYY-MM-DD`). */
const ISO_DATE_LENGTH = 'YYYY-MM-DD'.length;

/** The UTC calendar date of `date`, `YYYY-MM-DD`. */
function utcDate(date: Date): string {
  return date.toISOString().slice(0, ISO_DATE_LENGTH);
}

/**
 * The response schema of a date decorator: a string as it is, or a valid `Date` written by
 * `write`. An invalid `Date` (and anything else) fails as `INVALID_TYPE` (`expected: 'string'`).
 */
function responseDate(write: (date: Date) => string): z.ZodType<string> {
  return z.preprocess(
    (value) => (value instanceof Date && !Number.isNaN(value.getTime()) ? write(value) : value),
    z.string(),
  );
}

/**
 * A trimmed string with a date format added as a check. A format schema runs its own check before
 * anything chained after it (`.trim()` included), so it cannot be used as the schema itself.
 * `abort` (set by the caller) keeps the range check from running on a value that is not a date.
 */
function trimmedFormat(format: z.core.$ZodCheck<string>): z.ZodString {
  return z.string().trim().check(format);
}

/** Adds the `TOO_EARLY` / `TOO_LATE` check. */
function withRange(schema: z.ZodString, range: DateRange): z.ZodString {
  if (range.min === undefined && range.max === undefined) return schema;
  return schema.check((ctx) => {
    const issue = rangeIssue(ctx.value, range);
    if (issue) ctx.issues.push({ code: 'custom', ...issue, input: ctx.value });
  });
}

/**
 * The bound `value` is outside of, if any. Each bound is resolved once per check, so `'now'`
 * stays current and the reported bound is the one the value was compared with.
 */
function rangeIssue(value: string, range: DateRange): { message: string; params: Record<string, string> } | undefined {
  if (range.min !== undefined) {
    const min = range.min === 'now' ? range.now() : range.min;
    if (compare(value, min) < 0) return { message: ErrorCode.TOO_EARLY, params: { min } };
  }
  if (range.max !== undefined) {
    const max = range.max === 'now' ? range.now() : range.max;
    if (compare(value, max) > 0) return { message: ErrorCode.TOO_LATE, params: { max } };
  }
  return undefined;
}

/** The fraction of a second of an ISO date-time (`.123456789`), which `Date.parse` cuts to milliseconds. */
const FRACTION = /\.(\d+)/;

/**
 * Compares two valid ISO dates or date-times as instants (`-1`, `0`, `1`), at full precision.
 * A `YYYY-MM-DD` date parses as UTC midnight, so dates compare by day. Whole seconds are compared
 * with `Date.parse` (which handles the offset); then the fractions, padded to the same length.
 */
function compare(value: string, bound: string): number {
  const [valueSeconds, valueFraction] = splitFraction(value);
  const [boundSeconds, boundFraction] = splitFraction(bound);
  const bySeconds = Math.sign(Date.parse(valueSeconds) - Date.parse(boundSeconds));
  if (bySeconds !== 0) return bySeconds;
  const length = Math.max(valueFraction.length, boundFraction.length);
  const [a, b] = [valueFraction.padEnd(length, '0'), boundFraction.padEnd(length, '0')];
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** An ISO date or date-time without its fraction of a second, and the fraction's digits (`''` when none). */
function splitFraction(iso: string): [string, string] {
  const fraction = FRACTION.exec(iso)?.[1];
  return fraction === undefined ? [iso, ''] : [iso.replace(FRACTION, ''), fraction];
}
