import { z } from 'zod';
import { extend, type Extend, extendedResponse, type FieldDecorator, fieldDecorator } from '../field.js';
import type { SchemaMode } from '../metadata.js';
import type { FieldOptions } from '../types.js';

/** A request schema is extended by `extendFn`; a response schema checks its output type (see `extendedResponse`). */
function forMode<S extends z.ZodType>(mode: SchemaMode, schema: S, extendFn?: (schema: S) => z.ZodType): z.ZodType {
  return mode === 'response' ? extendedResponse(schema, () => schema, extendFn) : extend(schema, extendFn);
}

/**
 * A JSON boolean. Strings such as `"true"` are rejected (`INVALID_TYPE`); use `@QueryBool` for query strings.
 *
 * @example
 * @Bool() remote!: boolean;
 * @Default(false) @Bool() archived!: boolean;
 */
export function Bool<R extends z.ZodType = z.ZodBoolean>(
  options: FieldOptions = {},
  extendFn?: Extend<z.ZodBoolean, R>,
): FieldDecorator<z.output<R>> {
  return fieldDecorator<z.output<R>>(
    'Bool',
    (mode) => forMode(mode, z.boolean(), extendFn) as z.ZodType<z.output<R>>,
    options,
  );
}

/** Values of a TypeScript enum or an `as const` object: `{ Remote: 'remote', Onsite: 'onsite' }`. */
export type EnumLike = Readonly<Record<string, string | number>>;

/**
 * One of a fixed set of values: a tuple of strings, a TypeScript enum, or an `as const` object.
 * The property type is inferred (`'draft' | 'published'`). Values are matched exactly (no trimming).
 * Failure code: `INVALID_OPTION` with `params: { options }`. A response schema checks membership
 * only (the extend callback is for requests).
 *
 * @example
 * @Enum(['draft', 'published']) status!: 'draft' | 'published';
 * @Enum(WorkMode) mode!: WorkMode;
 */
export function Enum<
  const T extends readonly [string, ...string[]],
  R extends z.ZodType = z.ZodEnum<{ [K in T[number]]: K }>,
>(
  values: T,
  options?: FieldOptions,
  extendFn?: Extend<z.ZodEnum<{ [K in T[number]]: K }>, R>,
): FieldDecorator<z.output<R>>;
export function Enum<const T extends EnumLike, R extends z.ZodType = z.ZodEnum<T>>(
  values: T,
  options?: FieldOptions,
  extendFn?: Extend<z.ZodEnum<T>, R>,
): FieldDecorator<z.output<R>>;
export function Enum(
  values: readonly string[] | EnumLike,
  options: FieldOptions = {},
  extendFn?: (schema: never) => z.ZodType,
): FieldDecorator<unknown> {
  // Object.keys counts the items of a tuple and the members of an enum alike.
  if (Object.keys(values).length === 0) {
    throw new Error('nest-zod-kit: @Enum: values must not be empty.');
  }
  return fieldDecorator<unknown>('Enum', (mode) => forMode(mode, z.enum(values as never) as never, extendFn), options);
}

/**
 * Exactly one value. Useful as the discriminator of a `oneOf(...)` variant.
 * Failure code: `INVALID_OPTION` with `params: { options: [value] }`.
 *
 * @example
 * @Literal('text') type!: 'text';
 */
export function Literal<const V extends string | number | boolean, R extends z.ZodType = z.ZodLiteral<V>>(
  value: V,
  options: FieldOptions = {},
  extendFn?: Extend<z.ZodLiteral<V>, R>,
): FieldDecorator<z.output<R>> {
  return fieldDecorator<z.output<R>>(
    'Literal',
    (mode) => forMode(mode, z.literal(value), extendFn) as z.ZodType<z.output<R>>,
    options,
  );
}
