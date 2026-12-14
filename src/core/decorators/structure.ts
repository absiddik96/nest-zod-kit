import { z } from 'zod';
import { ErrorCode } from '../error-codes.js';
import {
  blankAsNull,
  type Extend,
  extend,
  extendedResponse,
  type FieldDecorator,
  fieldDecorator,
  isCarrier,
  type ItemSpec,
  itemInfoOf,
  SCHEMA,
  type SchemaCarrier,
  toSchema,
} from '../field.js';
import { lazySchema } from '../lazy-schema.js';
import { type ClassTarget, collectMeta, isDto, type SchemaMode } from '../metadata.js';
import { FieldSchemaError } from '../raw-schema.js';
import { schemaOf } from '../schema.js';
import type { ErrorOptions, FieldOptions } from '../types.js';
import { isBlank, isRecord } from '../values.js';
import { isZodSchema, objectShape, outputKind } from '../zod-internals.js';
import { assertLengths } from './number-bounds.js';
import { assertDiscriminator } from './one-of.js';

/** Options of `@Nested`. */
export type NestedOptions = ErrorOptions;

/**
 * A nested object, validated against another DTO (strict at every level).
 * The thunk lets classes refer to each other in any order, or to themselves. How deep a request
 * may nest is the root DTO's limit (`@Dto(name, { maxDepth })`, default 32 levels).
 *
 * @example
 * @Nested(() => SalaryRange) salary!: SalaryRange;
 * @Optional() @Nested(() => Category) parent?: Category | null;
 */
export function Nested<T>(dto: () => ClassTarget<T>, options: NestedOptions = {}): FieldDecorator<T> {
  assertThunk('Nested', dto);
  return fieldDecorator<T>('Nested', (mode) => lazySchema(() => schemaOf(resolveDto('Nested', dto), mode)), options);
}

/** Options of `@ArrayOf`, for items of type `T`. Checked when the decorator is created. */
export interface ArrayOptions<T = unknown> extends FieldOptions {
  /**
   * Most items allowed, a whole number >= 1. Required: an unbounded array is a denial-of-service
   * risk. Failure code: `TOO_MANY`.
   */
  readonly max: number;
  /** Fewest items allowed, a whole number >= 0 and at most `max`. Failure code: `TOO_FEW`. */
  readonly min?: number;
  /**
   * Items must all differ (compared by value: by their JSON, whatever the order of an object's
   * keys). Failure code: `NOT_UNIQUE`, on each repeat. Not with `uniqueBy`.
   */
  readonly unique?: boolean;
  /**
   * Items (objects) must differ in this field, compared after the items are parsed (a `@Default`
   * fills it first). Items without it (missing, `null`, blank) are not compared. Failure code:
   * `NOT_UNIQUE`, at `<index>.<uniqueBy>` of each repeat. Not with `unique`.
   */
  readonly uniqueBy?: T extends object ? keyof T & string : never;
}

/**
 * An array. `item` can be a field decorator (`Str({ max: 30 })`), a DTO thunk
 * (`() => ExperienceItem`), `oneOf(...)`, or a zod schema. Blank items are errors, not `null`.
 * A decorator item keeps its own `error`: `ArrayOf(Str({ max: 3, error: 'BAD_TAG' }), …)`.
 * An extend callback that changes the type needs `options.response`.
 *
 * @example
 * @ArrayOf(Str({ min: 1, max: 300 }), { max: 20 }) bullets!: string[];
 * @ArrayOf(() => ExperienceItem, { max: 50 })      experience!: ExperienceItem[];
 */
export function ArrayOf<T, R extends z.ZodType = z.ZodArray<z.ZodType<T>>>(
  item: ItemSpec<T>,
  options: ArrayOptions<NoInfer<T>>,
  extendFn?: Extend<z.ZodArray<z.ZodType<T>>, R>,
): FieldDecorator<z.output<R>> {
  assertArrayOptions(item, options);
  const request = (): z.ZodArray<z.ZodType<T>> => {
    const items = itemSchema(item, 'request');
    assertUniqueBy(item, options.uniqueBy, items);
    let schema = z.array(blankAsNull(items)).max(options.max);
    if (options.min !== undefined) schema = schema.min(options.min);
    return withUnique(schema, options);
  };
  const build = (mode: SchemaMode): z.ZodType<z.output<R>> => {
    if (mode === 'request') return extend(request(), extendFn) as z.ZodType<z.output<R>>;
    // A response checks the shape only (no size bounds or uniqueness), with the items' own response schemas.
    const shape = z.array(itemSchema(item, mode));
    return extendedResponse(shape, request, extendFn) as z.ZodType<z.output<R>>;
  };
  return fieldDecorator<z.output<R>>('ArrayOf', build, { ...options, item: itemInfoOf(item) });
}

/**
 * A discriminated union of DTOs, for `@Field` or `@ArrayOf`. `key` must be a required `@Literal`
 * or `@Enum` in every variant, and no two variants may accept the same value (checked when the
 * schema is built). A wrong discriminator gives one `INVALID_OPTION` error on `key`, not one per
 * variant. A variant may hold the union itself (a tree of branches and leaves): the variants'
 * schemas are built on first use.
 *
 * @example
 * @ArrayOf(oneOf('type', [TextSection, ListSection]), { max: 30 }) sections!: (TextSection | ListSection)[];
 */
export function oneOf<const C extends readonly ClassTarget[]>(
  key: keyof C[number]['prototype'] & string,
  variants: C,
): SchemaCarrier<C[number]['prototype']> {
  return {
    [SCHEMA]: (mode: SchemaMode) => {
      assertDiscriminator(key, variants, mode);
      // Lazy, so a variant that holds this union is not built again while it is being built.
      return lazySchema(() => z.discriminatedUnion(key, variants.map((cls) => schemaOf(cls, mode)) as never));
    },
  };
}

function itemSchema<T>(item: ItemSpec<T>, mode: SchemaMode): z.ZodType<T> {
  if (isCarrier(item) || isZodSchema(item)) return toSchema(item, mode);
  return lazySchema(() => schemaOf(resolveDto('ArrayOf', item), mode));
}

function isThunk<T>(item: ItemSpec<T>): item is () => ClassTarget<T> {
  return !isCarrier(item) && !isZodSchema(item);
}

function assertArrayOptions<T>(item: ItemSpec<T>, options: ArrayOptions<T>): void {
  if (isThunk(item)) assertThunk('ArrayOf', item);
  // First: it also catches no options at all (`@ArrayOf(item)` from plain JavaScript).
  assertLengths('@ArrayOf', options, true);
  if (options.unique && options.uniqueBy !== undefined) {
    throw new Error("nest-zod-kit: @ArrayOf: use 'unique' or 'uniqueBy', not both.");
  }
}

/**
 * Throws when `uniqueBy` names no field of the items (of a DTO thunk, or of a zod object, raw or
 * in `@Field`), or the items are no objects (`Str(…)`, `QueryInt()`). A thunk that gives no class
 * yet is left to the item's own error, on first use; the fields of `@Nested`/`oneOf` items are not checked.
 *
 * @param items the item schema built from `item`
 */
function assertUniqueBy<T>(item: ItemSpec<T>, by: string | undefined, items: z.ZodType): void {
  if (by === undefined) return;
  const fields = isThunk(item) ? dtoFields(item) : objectFields(items);
  if (fields === null)
    throw new FieldSchemaError(`uniqueBy '${by}' needs items that are objects (a DTO or a zod object).`);
  if (fields !== undefined && !fields.includes(by)) {
    throw new FieldSchemaError(`uniqueBy '${by}' is not a field of the items (${fields.join(', ')}).`);
  }
}

function dtoFields(thunk: () => ClassTarget): readonly string[] | undefined {
  const cls = thunk() as ClassTarget | undefined;
  return typeof cls === 'function' ? [...collectMeta(cls).fields.keys()] : undefined;
}

/** The keys of object items; `null` for items that are no objects; `undefined` when it cannot be told (a lazy, a union, …). */
function objectFields(items: z.ZodType): readonly string[] | null | undefined {
  const shape = objectShape(items);
  if (shape) return Object.keys(shape);
  return SCALAR_KINDS.has(outputKind(items)) ? null : undefined;
}

/** Kinds of values that have no fields. */
const SCALAR_KINDS: ReadonlySet<string> = new Set([
  'string',
  'number',
  'int',
  'boolean',
  'bigint',
  'date',
  'literal',
  'enum',
  'template_literal',
  'null',
  'array',
  'tuple',
  'set',
  'map',
  'file',
]);

/**
 * Catches what a DTO thunk is often confused with, when the decorator is applied: a class
 * (`Item` for `() => Item`) and an uncalled decorator factory (`Str` for `Str({ … })`).
 */
function assertThunk(decorator: string, thunk: () => unknown): void {
  const name = thunk.name || 'the item';
  if (isDto(thunk)) {
    throw new Error(
      `nest-zod-kit: @${decorator}(${name}): pass a thunk, () => ${name}, so the class may be declared later.`,
    );
  }
  if (thunk.length > 0 || isFactoryResult(thunk)) {
    throw new Error(`nest-zod-kit: @${decorator}(${name}): ${name} makes a decorator; call it: ${name}({ … }).`);
  }
}

/** True when calling the function gives a decorator: it is a decorator factory, not a DTO thunk. */
function isFactoryResult(thunk: () => unknown): boolean {
  try {
    return isCarrier(thunk());
  } catch {
    // A thunk whose class is not declared yet may throw here; it is checked again on first use.
    return false;
  }
}

/** Calls a DTO thunk, with a clear error when it gives no class (a circular import, most often). */
function resolveDto<T>(decorator: string, thunk: () => ClassTarget<T>): ClassTarget<T> {
  const cls = thunk() as ClassTarget<T> | undefined;
  if (typeof cls === 'function') return cls;
  throw new Error(
    `nest-zod-kit: @${decorator}(() => …): the thunk returned ${typeof cls === 'object' ? 'null' : String(cls)} (a circular import? The class is not defined yet when the thunk runs).`,
  );
}

/**
 * Adds `NOT_UNIQUE` on every item equal to an earlier one (at `index.uniqueBy` with `uniqueBy`).
 * `unique` is documented as `uniqueItems`; `uniqueBy` is not: items without the key may be equal.
 */
function withUnique<S extends z.ZodArray>(schema: S, options: ArrayOptions): S {
  const by = options.uniqueBy as string | undefined;
  if (by === undefined && !options.unique) return schema;
  const at = (index: number): PropertyKey[] => (by === undefined ? [index] : [index, by]);
  const unique = schema.superRefine((items, ctx) => {
    const keyOf = comparable();
    const seen = new Set<string>();
    items.forEach((value, index) => {
      const itemKey = by === undefined ? keyOf(value) : byKey(value, by, keyOf);
      if (itemKey === undefined) return;
      if (seen.has(itemKey)) ctx.addIssue({ code: 'custom', message: ErrorCode.NOT_UNIQUE, path: at(index) });
      seen.add(itemKey);
    });
  });
  return by === undefined ? unique.meta({ uniqueItems: true }) : unique;
}

/** The `uniqueBy` key of an item; items without one (missing, `null`, blank) are not duplicates of each other. */
function byKey(value: unknown, by: string, keyOf: (value: unknown) => string | undefined): string | undefined {
  const key = isRecord(value) ? value[by] : undefined;
  return isBlank(key) ? undefined : keyOf(key);
}

/**
 * How values are compared for `unique` / `uniqueBy`, for one array: by their JSON, with the keys
 * of plain objects sorted (`{ a: 1, b: 2 }` equals `{ b: 2, a: 1 }`: records, loose and catchall
 * items) and bigints written out (`1n` equals `1n`, not `1` or `"1"`). A value JSON cannot write
 * (a cycle, a `toJSON` that throws) equals only itself, so the check never throws.
 */
function comparable(): (value: unknown) => string | undefined {
  const opaque = new Map<unknown, string>();
  return (value) => {
    try {
      return JSON.stringify(value, canonical);
    } catch {
      let key = opaque.get(value);
      if (key === undefined) {
        key = `\u0000same:${String(opaque.size)}`;
        opaque.set(value, key);
      }
      return key;
    }
  };
}

/**
 * The `JSON.stringify` replacer of `comparable`. Strings and bigints are both written as strings,
 * told apart by their first character (`s…`, `n…`), so no string can pass for a bigint.
 */
function canonical(_key: string, item: unknown): unknown {
  if (typeof item === 'string') return `s${item}`;
  if (typeof item === 'bigint') return `n${String(item)}`;
  // `fromEntries` defines each key, so a `__proto__` key stays a key.
  return isPlainObject(item)
    ? Object.fromEntries(
        Object.keys(item)
          .sort()
          .map((key) => [key, item[key]]),
      )
    : item;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
