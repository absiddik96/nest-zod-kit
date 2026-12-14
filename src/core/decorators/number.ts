import { z } from 'zod';
import { ErrorCode } from '../error-codes.js';
import { extend, type Extend, extendedResponse, type FieldDecorator, fieldDecorator } from '../field.js';
import type { FieldOptions } from '../types.js';
import { docOnly } from '../zod-internals.js';
import { anyInt, assertMinMax, assertMultipleOf, boundedInt, withBounds } from './number-bounds.js';

/** Options of `@Int`. */
export interface IntOptions extends FieldOptions {
  /** Smallest value allowed (inclusive). Failure code: `TOO_SMALL`. */
  readonly min?: number;
  /** Largest value allowed (inclusive). Failure code: `TOO_BIG`. */
  readonly max?: number;
  /** The value must be a multiple of this (a number > 0). Failure code: `NOT_MULTIPLE_OF`. */
  readonly multipleOf?: number;
}

/**
 * A safe integer (a JSON number; strings such as `"5"` are rejected — use `@QueryInt` for query strings).
 * A fraction fails with `INVALID_TYPE` (`params: { expected: 'int' }`). `min`/`max` are checked
 * first, so `{ max: 5 }` is what a too-big value reports, however big. `min` above `max`, and a
 * `multipleOf` that is not a finite number > 0, throw at declaration. A response schema checks the type only (an integer, no bounds).
 *
 * @example
 * @Int({ min: 0 }) salaryPaisa!: number;
 * @Int({ min: 1, max: 5 }, (n) => n.refine((v) => v !== 3, 'NOT_THREE')) rating!: number;
 */
export function Int<R extends z.ZodType = z.ZodInt>(
  options: IntOptions = {},
  extendFn?: Extend<z.ZodInt, R>,
): FieldDecorator<z.output<R>> {
  assertMinMax('@Int', options);
  assertMultipleOf('@Int', options.multipleOf);
  return fieldDecorator<z.output<R>>(
    'Int',
    (mode) => {
      const request = (): z.ZodInt => {
        const schema = boundedInt(options);
        return options.multipleOf === undefined ? schema : withMultipleOf(schema, options.multipleOf);
      };
      if (mode === 'response') return extendedResponse(anyInt(), request, extendFn) as z.ZodType<z.output<R>>;
      return extend(request(), extendFn) as z.ZodType<z.output<R>>;
    },
    options,
  );
}

/**
 * Adds `multipleOf` to an integer schema. zod compares with a tolerance that grows with the value
 * (above about 1e15 it accepts non-multiples); for a whole step `%` is exact on integers, so it is
 * checked that way, and zod's check only documents it (OpenAPI `multipleOf`).
 */
function withMultipleOf(schema: z.ZodInt, step: number): z.ZodInt {
  if (!Number.isInteger(step)) return schema.multipleOf(step);
  return schema.check(docOnly(z.multipleOf(step)), (ctx) => {
    if (ctx.value % step === 0) return;
    ctx.issues.push({ code: 'not_multiple_of', origin: 'number', divisor: step, input: ctx.value });
  });
}

/** Options of `@Num`. */
export interface NumOptions extends FieldOptions {
  /** Smallest value allowed (inclusive). Failure code: `TOO_SMALL`. */
  readonly min?: number;
  /** Largest value allowed (inclusive). Failure code: `TOO_BIG`. */
  readonly max?: number;
  /**
   * Most digits allowed after the decimal point. Failure code: `TOO_MANY_DECIMALS`
   * with `params: { decimals }`. Counted on the number as parsed from JSON, so `1.10` has one.
   */
  readonly decimals?: number;
}

/**
 * A finite number (`NaN` and `Infinity` are rejected; strings such as `"5"` too).
 * `min` above `max` throws at declaration. A response schema checks the type only.
 *
 * @example
 * @Num({ min: 0, max: 5, decimals: 1 }) rating!: number;
 */
export function Num<R extends z.ZodType = z.ZodNumber>(
  options: NumOptions = {},
  extendFn?: Extend<z.ZodNumber, R>,
): FieldDecorator<z.output<R>> {
  const { decimals } = options;
  if (decimals !== undefined && (!Number.isInteger(decimals) || decimals < 0)) {
    throw new Error('nest-zod-kit: @Num: decimals must be a whole number >= 0.');
  }
  assertMinMax('@Num', options);
  return fieldDecorator<z.output<R>>(
    'Num',
    (mode) => {
      const request = (): z.ZodNumber => {
        const schema = withBounds(z.number(), options);
        return decimals === undefined ? schema : schema.check(maxDecimals(decimals));
      };
      if (mode === 'response') return extendedResponse(z.number(), request, extendFn) as z.ZodType<z.output<R>>;
      return extend(request(), extendFn) as z.ZodType<z.output<R>>;
    },
    options,
  );
}

/** A check that fails with `TOO_MANY_DECIMALS` when a number has more than `decimals` digits after the point. */
function maxDecimals(decimals: number): z.core.CheckFn<number> {
  return (ctx) => {
    if (decimalPlaces(ctx.value) <= decimals) return;
    ctx.issues.push({ code: 'custom', message: ErrorCode.TOO_MANY_DECIMALS, params: { decimals }, input: ctx.value });
  };
}

/**
 * Digits after the decimal point in the shortest form of `n` (what `String(n)` prints),
 * so float artefacts are not counted: `0.1 + 0.2` has 17, `0.3` has 1, `1e-7` has 7.
 * `n` is finite: `z.number()` rejects `NaN` and `Infinity` before this runs.
 */
function decimalPlaces(n: number): number {
  const [mantissa, exponent = '0'] = String(n).split('e') as [string, string?];
  const fraction = mantissa.split('.')[1]?.length ?? 0;
  return Math.max(0, fraction - Number(exponent));
}
