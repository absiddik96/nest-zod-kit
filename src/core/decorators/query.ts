import { z } from 'zod';
import {
  blankAsNull,
  extend,
  type Extend,
  extendedResponse,
  type FieldDecorator,
  fieldDecorator,
  itemInfoOf,
  type SchemaCarrier,
  toSchema,
} from '../field.js';
import { BuiltinDto } from '../dto-names.js';
import type { SchemaMode } from '../metadata.js';
import type { FieldOptions } from '../types.js';
import { trimString } from '../values.js';
import { anyInt, assertLengths, assertMinMax, boundedInt, safeBounds } from './number-bounds.js';
import { Default } from './presence.js';

/** Options of `@QueryInt`. */
export interface QueryIntOptions extends FieldOptions {
  /** Smallest value allowed (inclusive). Failure code: `TOO_SMALL`. */
  readonly min?: number;
  /** Largest value allowed (inclusive). Failure code: `TOO_BIG`. */
  readonly max?: number;
}

const DIGITS = /^-?\d+$/;

/**
 * Turns a query-string integer into a number: only a string of plain decimal digits (with an
 * optional `-`), trimmed. Anything that is not a string fails with `INVALID_TYPE`
 * (`expected: 'string'`): query values only ever arrive as strings, so a number, boolean,
 * array or object means the input did not come from a query string. Digits beyond the
 * safe-integer range fail with `TOO_BIG` / `TOO_SMALL` and the configured bound.
 */
function queryIntParser(options: QueryIntOptions): (value: unknown, ctx: z.RefinementCtx) => unknown {
  return (value, ctx) => {
    if (typeof value !== 'string') {
      ctx.addIssue({ code: 'invalid_type', expected: 'string', input: value });
      return value;
    }
    const text = value.trim();
    if (!DIGITS.test(text)) return value;
    // `+ 0` turns `-0` into `0`.
    const number = Number(text) + 0;
    if (!Number.isSafeInteger(number)) ctx.addIssue(outOfRange(value, number, options));
    return number;
  };
}

/**
 * The issue of a digit string beyond the safe-integer range (400 digits are `Infinity`), with the
 * bound `boundedInt` checks: the configured one, clamped to the safe range.
 */
function outOfRange(input: string, number: number, options: QueryIntOptions): z.core.$ZodRawIssue {
  const { min, max } = safeBounds(options);
  if (number > 0) return { code: 'too_big', origin: 'number', maximum: max, inclusive: true, input };
  return { code: 'too_small', origin: 'number', minimum: min, inclusive: true, input };
}

/**
 * An integer sent as a query-string value (`?page=2`). Only a string of plain digits is
 * accepted: `"0x10"`, `"1e3"` and `"1.5"` fail with `INVALID_TYPE` (`expected: 'number'`), and a
 * value that is not a string (a number, boolean, repeated key (array) or object) fails with
 * `INVALID_TYPE` (`expected: 'string'`). Digits beyond the safe-integer range fail with
 * `TOO_BIG` / `TOO_SMALL`. OpenAPI shows `type: integer`. For JSON bodies use `@Int`.
 * `min` above `max` throws at declaration. A response schema checks for an integer only.
 *
 * @example
 * @Default(1) @QueryInt({ min: 1 }) page!: number;
 */
export function QueryInt<R extends z.ZodType = z.ZodInt>(
  options: QueryIntOptions = {},
  extendFn?: Extend<z.ZodInt, R>,
): FieldDecorator<z.output<R>> {
  assertMinMax('@QueryInt', options);
  return fieldDecorator<z.output<R>>(
    'QueryInt',
    (mode) => {
      const request = (): z.ZodInt => boundedInt(options);
      if (mode === 'response') return extendedResponse(anyInt(), request, extendFn) as z.ZodType<z.output<R>>;
      return z.preprocess(queryIntParser(options), extend(request(), extendFn));
    },
    options,
  );
}

/** Options of `@QueryBool`. */
export interface QueryBoolOptions extends FieldOptions {
  /**
   * Strings read as `true` (any letter case): at least one, none blank or with spaces at the
   * ends, none also in `falsy`. Default: zod's `true 1 yes on y enabled`.
   */
  readonly truthy?: readonly string[];
  /** Strings read as `false`, like `truthy`. Default: zod's `false 0 no off n disabled`. */
  readonly falsy?: readonly string[];
}

/** The strings `z.stringbool()` reads as `true` by default (any letter case). */
const DEFAULT_TRUTHY: readonly string[] = ['true', '1', 'yes', 'on', 'y', 'enabled'];
/** The strings `z.stringbool()` reads as `false` by default (any letter case). */
const DEFAULT_FALSY: readonly string[] = ['false', '0', 'no', 'off', 'n', 'disabled'];

/** The schema `@QueryBool` builds: a string in, a boolean out. */
export type QueryBoolSchema = ReturnType<typeof z.stringbool>;

/**
 * A boolean sent as a query-string value (`?remote=true`), via `z.stringbool()`. The value is
 * trimmed first (`" yes "` is `true`). Any other string fails with `INVALID_OPTION`
 * (`params.options` lists the accepted strings); a value that is not a string fails with
 * `INVALID_TYPE` (`expected: 'string'`). A response schema checks for a boolean.
 *
 * @example
 * @Optional() @QueryBool() remote?: boolean | null;
 * @Default(false) @QueryBool({ truthy: ['true'], falsy: ['false'] }) archived!: boolean;
 */
export function QueryBool<R extends z.ZodType = QueryBoolSchema>(
  options: QueryBoolOptions = {},
  extendFn?: Extend<QueryBoolSchema, R>,
): FieldDecorator<z.output<R>> {
  const truthy = options.truthy ?? DEFAULT_TRUTHY;
  const falsy = options.falsy ?? DEFAULT_FALSY;
  assertBoolStrings(truthy, falsy);
  return fieldDecorator<z.output<R>>(
    'QueryBool',
    (mode) => {
      const request = (): QueryBoolSchema => {
        const schema = z.stringbool({ truthy: [...truthy], falsy: [...falsy] });
        // OpenAPI lists the accepted strings on the input side (letter case aside: zod ignores it).
        z.globalRegistry.add(schema.in, { enum: [...truthy, ...falsy] });
        return schema;
      };
      if (mode === 'response') return extendedResponse(z.boolean(), request, extendFn) as z.ZodType<z.output<R>>;
      return z.preprocess(trimString, extend(request(), extendFn));
    },
    options,
  );
}

/**
 * Throws for lists `@QueryBool` could not use as written: an empty list matches nothing, a value
 * is trimmed before it is compared (an entry with spaces at the ends never matches), and a string
 * in both lists would silently read as `true`.
 */
function assertBoolStrings(truthy: readonly string[], falsy: readonly string[]): void {
  for (const [name, list] of [
    ['truthy', truthy],
    ['falsy', falsy],
  ] as const) {
    if (list.length === 0) {
      throw new Error(`nest-zod-kit: @QueryBool: '${name}' must list at least one string.`);
    }
    const bad = list.find((entry) => typeof entry !== 'string' || entry === '' || entry.trim() !== entry);
    if (bad !== undefined) {
      throw new Error(
        `nest-zod-kit: @QueryBool: '${name}' has ${JSON.stringify(bad)}: give non-blank strings without spaces at the ends.`,
      );
    }
  }
  const falsyKeys = new Set(falsy.map((entry) => entry.toLowerCase()));
  const both = truthy.find((entry) => falsyKeys.has(entry.toLowerCase()));
  if (both !== undefined) {
    throw new Error(`nest-zod-kit: @QueryBool: '${both}' is in both 'truthy' and 'falsy'.`);
  }
}

/** Options of `@QueryArray`. */
export interface QueryArrayOptions extends FieldOptions {
  /** Most items allowed. Required: an unbounded array is a denial-of-service risk. Failure code: `TOO_MANY`. */
  readonly max: number;
  /** Fewest items allowed. Failure code: `TOO_FEW`. */
  readonly min?: number;
  /** Splits each string value into items. Default `','`. */
  readonly separator?: string;
}

/**
 * A list sent in a query string, as a repeated key (`?tag=a&tag=b`), as one separated value
 * (`?tag=a,b`), or both (`?tag=a,b&tag=c` is `['a', 'b', 'c']`). Items are trimmed, then each is
 * checked by `item`: a field decorator such as `Str({ max: 30 })` or `QueryInt()`, or a zod schema.
 * A blank item (`?tag=a,,b`) is `REQUIRED`. Splitting stops one item past `max`, so a huge value
 * costs no more than `max + 1` items. A response schema checks an array of `item` (no size bounds).
 *
 * @example
 * @Optional() @QueryArray(Str({ max: 30 }), { max: 10 }) tags?: string[] | null;
 * @QueryArray(QueryInt({ min: 1 }), { max: 50, separator: '|' }) ids!: number[];
 */
export function QueryArray<T, R extends z.ZodType = z.ZodArray<z.ZodType<T>>>(
  item: SchemaCarrier<T> | z.ZodType<T>,
  options: QueryArrayOptions,
  extendFn?: Extend<z.ZodArray<z.ZodType<T>>, R>,
): FieldDecorator<z.output<R>> {
  // First: it also reports missing options (`QueryArray(item)` from plain JavaScript) before they are read.
  assertLengths('@QueryArray', options, true);
  const separator = options.separator ?? ',';
  if (separator === '') throw new Error('nest-zod-kit: @QueryArray: separator must not be empty.');
  const split = splitter(separator, options.max + 1);
  return fieldDecorator<z.output<R>>(
    'QueryArray',
    (mode: SchemaMode) => {
      const request = (): z.ZodArray<z.ZodType<T>> => {
        const schema = z.array(blankAsNull(toSchema(item, 'request'))).max(options.max);
        return options.min === undefined ? schema : schema.min(options.min);
      };
      if (mode === 'response') {
        return extendedResponse(z.array(toSchema(item, mode)), request, extendFn) as z.ZodType<z.output<R>>;
      }
      return z.preprocess(split, extend(request(), extendFn));
    },
    { ...options, item: itemInfoOf(item) },
  );
}

/**
 * Turns a query value into trimmed items: a string is split on `separator`, an array (a repeated
 * key) has each of its strings split. At most `limit` items are kept; anything that is not a
 * string or an array is left for the array schema to reject.
 */
function splitter(separator: string, limit: number): (value: unknown) => unknown {
  return (value) => {
    if (typeof value !== 'string' && !Array.isArray(value)) return value;
    const out: unknown[] = [];
    for (const element of typeof value === 'string' ? [value] : (value as unknown[])) {
      const pieces = typeof element === 'string' ? element.split(separator, limit - out.length) : [element];
      for (const piece of pieces) out.push(trimString(piece));
      if (out.length >= limit) break;
    }
    return out;
  };
}

/** The first page number, and the default page. */
const FIRST_PAGE = 1;
/** The highest page number `PaginationQuery` accepts. */
const MAX_PAGE = 10_000;
/** Items per page when the client does not say. */
const DEFAULT_PAGE_SIZE = 20;
/** The most items per page `PaginationQuery` lets a client ask for. */
const MAX_PAGE_SIZE = 100;

/**
 * `page` and `limit` query parameters, meant to be extended by list queries.
 *
 * - `page`: default `FIRST_PAGE`, between `FIRST_PAGE` and `MAX_PAGE`
 * - `limit`: default `DEFAULT_PAGE_SIZE`, between 1 and `MAX_PAGE_SIZE`
 *
 * Its `@Dto` name gives way: a project DTO of its own named `PaginationQuery` takes the name, and
 * this class is no `@Dto` then (extend it as before; use your own DTO as a parameter type).
 *
 * @example
 * @Dto('ListJobsQuery')
 * export class ListJobsQuery extends PaginationQuery {
 *   @Optional() @Str({ max: 100 }) q?: string | null;
 * }
 */
@BuiltinDto('PaginationQuery')
export class PaginationQuery {
  /** Page number, from 1. */
  @Default(FIRST_PAGE) @QueryInt({ min: FIRST_PAGE, max: MAX_PAGE }) page!: number;
  /** Items per page. */
  @Default(DEFAULT_PAGE_SIZE) @QueryInt({ min: 1, max: MAX_PAGE_SIZE }) limit!: number;
}
