import { z } from 'zod';
import { registerCodeMessage } from './code-messages.js';
import { ErrorCode, isErrorCode } from './error-codes.js';
import { type ClassTarget, decoratedField, type SchemaMode, type ValueInfo } from './metadata.js';
import { adaptRawSchema, assertClosedResponse, FieldSchemaError } from './raw-schema.js';
import type { ErrorOptions, FieldOptions } from './types.js';
import { blankToNull } from './values.js';
import { isZodSchema, sameValueType, withGuardedSizes } from './zod-internals.js';

/** Where a decorator keeps the schema it builds, so it can also be used as an array item. */
export const SCHEMA: unique symbol = Symbol.for('nest-zod-kit.schema');

/** Where a decorator keeps its `error` (and nested DTOs), so they apply wherever it is used. */
export const VALUE_INFO: unique symbol = Symbol.for('nest-zod-kit.value-info');

/**
 * Anything that can build a schema: field decorators, `oneOf(...)`. Exported as a type only, for
 * signatures (`ItemSpec`, `FieldDecorator`); only the package makes carriers.
 */
export interface SchemaCarrier<T> {
  /** Builds the value's schema for a mode. */
  readonly [SCHEMA]: (mode: SchemaMode) => z.ZodType<T>;
  /** For error lookup: the carrier's own `error`, its items. */
  readonly [VALUE_INFO]?: ValueInfo;
}

/**
 * A property decorator for a field whose value is `T`. The property's type must accept `T`
 * (it may be wider, e.g. `string` for an enum); it may also be `T | null` and optional, for `@Optional()`.
 */
export type FieldDecorator<T> = (<O extends object, K extends keyof O & string>(
  target: O,
  key: K & ValueFits<T, O[K], K>,
) => void) &
  SchemaCarrier<T>;

/**
 * `K` when a value of type `T` can be stored in a property typed `P`, else `never`, which makes the
 * decorator a compile error. `null` and `undefined` in `P` are left to presence decorators, unless
 * the value itself may be `null` (an extend callback's `.nullable()`): then `P` must allow it.
 */
export type ValueFits<T, P, K> = [T] extends [P] ? K : [T] extends [Exclude<P, null | undefined>] ? K : never;

/** Callback that adds zod rules to the schema a decorator builds. */
export type Extend<S extends z.ZodType, R extends z.ZodType> = (schema: S) => R;

/** Something an array or a union item can be: a decorator, a DTO thunk, or a zod schema. */
export type ItemSpec<T> = SchemaCarrier<T> | (() => ClassTarget<T>) | z.ZodType<T>;

/** What `fieldDecorator` records besides the schema: the field's own error code, and its items. */
interface FieldDecoratorOptions extends FieldOptions {
  /** What the items of an array are, for error lookup by path (`itemInfoOf(item)`). */
  readonly item?: ValueInfo;
}

/**
 * The building block of every field decorator: records how to build the field's schema. With
 * `options.response`, that schema is the field's response schema, as written; building it throws
 * when it allows anything or holds a DTO's request schema (see `assertClosedResponse`).
 *
 * @param name decorator name, used in error messages
 * @param build builds the bare schema (no presence handling)
 * @param options field-level error code and its message, the response schema, and what the value holds
 */
export function fieldDecorator<T>(
  name: string,
  build: (mode: SchemaMode) => z.ZodType<T>,
  options: FieldDecoratorOptions = {},
): FieldDecorator<T> {
  assertErrorOptions(name, options);
  const { response } = options;
  if (response !== undefined && !isZodSchema(response)) {
    throw new Error(`nest-zod-kit: @${name}: 'response' must be a zod schema.`);
  }
  const responseSchema = (): z.ZodType<T> => {
    assertClosedResponse(response as z.ZodType<T>);
    return response as z.ZodType<T>;
  };
  const schemaFor = response ? (mode: SchemaMode) => (mode === 'response' ? responseSchema() : build(mode)) : build;
  const info = valueInfo(options);
  const decorator = ((target: object, key: string) => {
    const field = decoratedField(target, key, name);
    if (field.buildBy !== undefined) {
      throw new Error(
        `nest-zod-kit: '${target.constructor.name}.${key}' has two type decorators (@${field.buildBy} and @${name}). Use one.`,
      );
    }
    Object.assign(field, { build: schemaFor, buildBy: name, ...(response ? { response } : {}) }, info);
  }) as FieldDecorator<T>;
  Object.defineProperty(decorator, SCHEMA, { value: schemaFor });
  Object.defineProperty(decorator, VALUE_INFO, { value: info });
  return decorator;
}

/** The lookup info of decorator options, without the keys left out. */
function valueInfo(options: FieldDecoratorOptions): ValueInfo {
  const { error, item } = options;
  return { ...(error ? { error } : {}), ...(item ? { item } : {}) };
}

/** Codes the package reports itself: a field's `message` cannot reword them (it would for every field). */
const BUILT_IN_CODES: ReadonlySet<string> = new Set(Object.values(ErrorCode));

/**
 * Checks a field's own `error` (an UPPER_SNAKE_CASE code) and registers the `message` given with
 * it. A code's message is app-wide, so a message needs a code of the project's own: a message
 * without a code, or with a built-in one, is a mistake.
 */
function assertErrorOptions(name: string, options: ErrorOptions): void {
  const { error, message } = options;
  if (error !== undefined && !isErrorCode(error)) {
    throw new Error(`nest-zod-kit: @${name}: error '${error}' must be an UPPER_SNAKE_CASE code, e.g. 'INVALID_PHONE'.`);
  }
  if (message === undefined) return;
  if (error === undefined) throw new Error(`nest-zod-kit: @${name}: 'message' needs 'error'.`);
  if (BUILT_IN_CODES.has(error)) {
    throw new Error(
      `nest-zod-kit: @${name}: 'message' needs a code of your own: '${error}' is built in and its message is app-wide. Reword built-in codes in messages.catalog.`,
    );
  }
  registerCodeMessage(error, message);
}

/**
 * What error lookup needs to know about an array item: a decorator's own `error` and items;
 * `undefined` for a DTO thunk or a zod schema. For decorators that take an item (`@ArrayOf`,
 * `@QueryArray`): `fieldDecorator(name, build, { ...options, item: itemInfoOf(item) })`.
 */
export function itemInfoOf(item: ItemSpec<unknown>): ValueInfo | undefined {
  return isCarrier(item) ? item[VALUE_INFO] : undefined;
}

/**
 * Builds a project-specific decorator from a zod schema, used like the schema of `Field`.
 *
 * @example
 * export const MongoId = () => customField<string>(z.string().regex(/^[a-f\d]{24}$/i, { error: 'INVALID_ID' }));
 */
export function customField<T>(schema: z.ZodType<T>, options?: FieldOptions): FieldDecorator<T> {
  return fieldDecorator<T>('customField', (mode) => adaptRawSchema(schema, mode), options);
}

/**
 * Any zod schema, or `oneOf(...)` / a decorator, as a field. For one-off rules.
 *
 * A zod schema is used like a DTO: in a request its objects reject unknown keys
 * (`UNKNOWN_FIELD`; an explicit `catchall`/`looseObject` is kept). In a response (`@Returns`) it
 * is used as written, except that its objects strip unknown keys; one that changes the value on
 * the way in (a transform, pipe, preprocess, codec, default, `catch`, `z.lazy`) or holds a bigint
 * needs `options.response`, and one that allows anything (`z.any`, `z.unknown`, an open-keyed `z.record`, open
 * objects, `z.custom`) is refused: both throw when the response schema is built.
 * A decorator's own `error` applies unless `options.error` is given.
 */
export function Field<T>(schema: z.ZodType<T> | SchemaCarrier<T>, options: FieldOptions = {}): FieldDecorator<T> {
  const info = isCarrier(schema) ? schema[VALUE_INFO] : undefined;
  const error = options.error ?? info?.error;
  return fieldDecorator<T>('Field', (mode) => toSchema(schema, mode), { ...info, ...options, error });
}

/** Why a type-changing extend callback cannot use the decorator's own response schema. */
const CALLBACK_RESPONSE =
  "its extend callback changes the value's type, so a response cannot check it with the decorator's own rules: " +
  'give the decorator { response: z.… }, the schema of what a handler returns (e.g. { response: z.number().nullable() }).';

/**
 * The response schema of a decorator that may have an extend callback: the decorator's own
 * response schema `shape` when there is no callback, or when the callback keeps the type of the
 * request schema it extends (checks, refinements, `.overwrite()`). A callback that changes the type
 * (`.nullable()`, `.or(…)`, `.transform()`, `.pipe()`, a default) throws: the decorator then needs `{ response }`.
 *
 * @param shape the decorator's response schema
 * @param request builds the request schema the callback extends
 * @param fn the extend callback, if any
 */
export function extendedResponse<S extends z.ZodType>(
  shape: z.ZodType,
  request: () => S,
  fn?: (schema: S) => z.ZodType,
): z.ZodType {
  if (!fn) return shape;
  const base = request();
  if (keepsType(base, fn(base))) return shape;
  throw new FieldSchemaError(CALLBACK_RESPONSE);
}

/** True when `extended` outputs what `base` does (see `sameValueType`): `.pipe(z.number().max(5))` on a number does. */
function keepsType(base: z.ZodType, extended: z.ZodType): boolean {
  return sameValueType(base, extended);
}

/**
 * A decorator's request schema with its extend callback applied, when there is one. Length and
 * size checks (the decorator's own and the callback's, at any depth) run on real strings, arrays,
 * sets and files only: zod would run them on any value with a `length` after a failed type check,
 * and throw on some (`{ length: { toString: null } }`).
 */
export function extend<S extends z.ZodType, R extends z.ZodType = S>(schema: S, fn?: Extend<S, R>): R {
  return withGuardedSizes(fn ? fn(schema) : schema) as R;
}

/** The schema of a carrier, or a zod schema adapted to the mode (see `Field`). */
export function toSchema<T>(spec: z.ZodType<T> | SchemaCarrier<T>, mode: SchemaMode): z.ZodType<T> {
  return isCarrier(spec) ? spec[SCHEMA](mode) : adaptRawSchema(spec, mode);
}

/** True for a field decorator or `oneOf(...)`: something that carries a schema builder. */
export function isCarrier(value: unknown): value is SchemaCarrier<unknown> {
  return (typeof value === 'function' || typeof value === 'object') && value !== null && SCHEMA in value;
}

/**
 * `schema`, after blank strings became `null`: a required value or array item reports them as
 * `REQUIRED`, a nullable one keeps `null`.
 */
export function blankAsNull<S extends z.ZodType>(schema: S): z.ZodType<z.output<S>> {
  return z.preprocess(blankToNull, schema);
}
