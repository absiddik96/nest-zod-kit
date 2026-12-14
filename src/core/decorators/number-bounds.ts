import { z } from 'zod';

/** Inclusive bounds of `@Int`, `@Num` and `@QueryInt`. */
interface NumberBounds {
  readonly min?: number;
  readonly max?: number;
}

/**
 * Adds the `min` and `max` of `bounds` to a number schema (`TOO_SMALL` / `TOO_BIG`).
 * With `abort`, a value out of bounds skips every later check.
 */
export function withBounds<S extends z.ZodNumber>(schema: S, bounds: NumberBounds, abort = false): S {
  let bounded = schema;
  if (bounds.min !== undefined) bounded = bounded.min(bounds.min, { abort });
  if (bounds.max !== undefined) bounded = bounded.max(bounds.max, { abort });
  return bounded;
}

/**
 * A safe integer within `bounds`, for `@Int` and `@QueryInt`. The bounds are checked before the
 * integer check, so `{ max: 5 }` is what a too-big value (even `2 ** 60`) reports; a bound beyond
 * the safe range is clamped to it. A value out of bounds gets that one issue: the later checks
 * (integer, `multipleOf`, the extend callback) are skipped. OpenAPI still shows `type: integer`.
 */
export function boundedInt(bounds: NumberBounds): z.ZodInt {
  const clamped = {
    min: bounds.min === undefined ? undefined : Math.max(bounds.min, Number.MIN_SAFE_INTEGER),
    max: bounds.max === undefined ? undefined : Math.min(bounds.max, Number.MAX_SAFE_INTEGER),
  };
  // A number with the safe-integer check is what `z.int()` builds; only the static type differs.
  return withBounds(z.number(), clamped, true).int() as unknown as z.ZodInt;
}

/**
 * Integer bounds clamped to the safe-integer range; a missing bound is the end of that range
 * (which `.int()` checks): the bound `boundedInt` reports for a value beyond the safe range.
 */
export function safeBounds(bounds: NumberBounds): { readonly min: number; readonly max: number } {
  return {
    min: Math.max(bounds.min ?? Number.MIN_SAFE_INTEGER, Number.MIN_SAFE_INTEGER),
    max: Math.min(bounds.max ?? Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
  };
}

/**
 * Any integer, for response schemas: the type is checked, the safe range (a bound) is not.
 * A fraction fails with `INVALID_TYPE` (`expected: 'int'`), like the request schema.
 */
export function anyInt(): z.ZodInt {
  const schema = z.number().check((ctx) => {
    if (!Number.isInteger(ctx.value)) ctx.issues.push({ code: 'invalid_type', expected: 'int', input: ctx.value });
  });
  return schema as unknown as z.ZodInt;
}

/**
 * Throws at declaration time for a bound that is not a number (or is `NaN`), and when `min` is
 * above `max`: no value could ever pass.
 *
 * @param decorator the decorator name, e.g. `'@Int'`
 */
export function assertMinMax(decorator: string, bounds: NumberBounds): void {
  for (const [name, bound] of [
    ['min', bounds.min],
    ['max', bounds.max],
  ] as const) {
    if (bound !== undefined && (typeof bound !== 'number' || Number.isNaN(bound))) {
      throw new Error(`nest-zod-kit: ${decorator}: ${name} must be a number, got ${String(bound)}.`);
    }
  }
  if (bounds.min !== undefined && bounds.max !== undefined && bounds.min > bounds.max) {
    throw new Error(
      `nest-zod-kit: ${decorator}: min (${String(bounds.min)}) is greater than max (${String(bounds.max)}).`,
    );
  }
}

/**
 * Throws at declaration time for length options that cannot work: a missing `max` (or no options
 * at all) when it is `required` (plain JavaScript can leave it out), a `max` that is not a whole number >= 1 (no
 * string or list is useful at length 0; `Infinity` is no bound), a `min` that is not a whole
 * number >= 0, or `min` above `max`.
 *
 * @param decorator the decorator name, e.g. `'@Str'`
 */
export function assertLengths(decorator: string, options: NumberBounds | undefined, required: boolean): void {
  // No options at all (`@Str()`, possible from plain JavaScript or a cast) is a missing `max`, not a TypeError.
  if (options === undefined) {
    if (required) throw new Error(`nest-zod-kit: ${decorator} needs { max }.`);
    return;
  }
  if (required && options.max === undefined) throw new Error(`nest-zod-kit: ${decorator} needs { max }.`);
  assertWhole(decorator, 'max', options.max);
  assertWhole(decorator, 'min', options.min);
  assertMinMax(decorator, options);
}

/** The least length each option takes: a `max` of 0 allows nothing at all. */
const LEAST_LENGTH = { min: 0, max: 1 } as const;

function assertWhole(decorator: string, name: keyof typeof LEAST_LENGTH, value: number | undefined): void {
  const least = LEAST_LENGTH[name];
  if (value === undefined || (Number.isInteger(value) && value >= least)) return;
  throw new Error(`nest-zod-kit: ${decorator}: ${name} must be a whole number >= ${String(least)}.`);
}

/**
 * Throws at declaration time for a `multipleOf` that is not a finite number above 0: zod would
 * accept every value for `0` and the sign of a step means nothing.
 *
 * @param decorator the decorator name, e.g. `'@Int'`
 */
export function assertMultipleOf(decorator: string, multipleOf: number | undefined): void {
  if (multipleOf === undefined || (Number.isFinite(multipleOf) && multipleOf > 0)) return;
  throw new Error(`nest-zod-kit: ${decorator}: multipleOf must be a finite number > 0.`);
}
