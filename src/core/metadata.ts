import type { z } from 'zod';
import { store } from './metadata-store.js';
import type { DocOptions } from './types.js';

/** A class decorated with `@Dto`, or produced by `PartialDto`/`PickDto`/`OmitDto`/`IntersectDto`. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- `any[]` lets `InstanceType<>` resolve
export type DtoClass<T = unknown> = (abstract new (...args: any[]) => T) & { readonly prototype: T };

/** Any class, abstract or not, whatever its constructor takes. What class decorators receive. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- `any[]` accepts every constructor signature
export type AnyClass = abstract new (...args: any[]) => unknown;

/**
 * A class, as the package's functions and decorators take it: any class, also one with a
 * `protected` or `private` constructor (which no construct signature, `AnyClass` included,
 * accepts), since the package never constructs it. `T` is what the class makes, read from its `prototype`.
 *
 * @example
 * export function schemaOf<T>(cls: ClassTarget<T>): z.ZodType<T> { … }
 */
export interface ClassTarget<T = unknown> {
  readonly prototype: T;
  readonly name: string;
}

/** The prototype of a class, typed (a constructor type's `prototype` is `any`). */
export function prototypeOf(cls: AnyClass): object {
  return (cls as { readonly prototype: object }).prototype;
}

/**
 * `request`: strict objects, blank values normalized, used for input and for OpenAPI.
 * `response`: objects that strip unknown keys, used by `@Returns` at runtime.
 */
export type SchemaMode = 'request' | 'response';

/** Builds the bare schema of a field, before presence (optional, nullable, default) is applied. */
export type SchemaBuilder = (mode: SchemaMode) => z.ZodType;

/** What the field-level `error` lookup knows about a value: its own code, its items. */
export interface ValueInfo {
  /** Field-level code override (`ErrorOptions.error`). */
  readonly error?: string;
  /** What the items of an array are. */
  readonly item?: ValueInfo;
}

/** What the decorators of one property recorded. */
export interface FieldMeta {
  readonly key: string;
  /** Set by exactly one type decorator (`@Str`, `@Int`, `@Nested`, `@Field`, …). */
  build?: SchemaBuilder;
  /** Name of the decorator that set `build`, for error messages. */
  buildBy?: string;
  /** The type decorator's `{ response }` schema, if any (a `@Default` of a field that transforms is checked against it). */
  response?: z.ZodType;
  optional?: boolean;
  nullable?: boolean;
  default?: { readonly value: unknown };
  requiredIf?: (obj: never) => boolean;
  doc?: DocOptions;
  /** Field-level code override (`ErrorOptions.error`). */
  error?: string;
  /** What the items of an array field are. */
  item?: ValueInfo;
}

/** One `@Check` of a DTO. */
export interface CheckMeta {
  readonly fn: (obj: never) => boolean;
  readonly error: string;
  readonly path?: readonly PropertyKey[];
  readonly params?: Readonly<Record<string, unknown>>;
}

/** What the decorators of one class (and its properties) recorded. */
export interface ClassMeta {
  name?: string;
  doc?: DocOptions;
  /** `@Dto(name, { maxDepth })`: the depth limit of a parse whose root is this DTO. */
  maxDepth?: number;
  readonly fields: Map<string, FieldMeta>;
  readonly checks: CheckMeta[];
}

/** The metadata declared on this class itself (not inherited), created on first use. Callers write to it. */
export function ownMeta(cls: object): ClassMeta {
  store.version += 1;
  let meta = store.classes.get(cls);
  if (!meta) {
    meta = { fields: new Map(), checks: [] };
    store.classes.set(cls, meta);
  }
  return meta;
}

/** True when any decorator of this package was applied to the class itself. */
export function hasOwnMeta(cls: object): boolean {
  return store.classes.has(cls);
}

/** The field entry of `key` on this class itself, created on first use. Callers write to it. */
export function ownField(cls: object, key: string): FieldMeta {
  const fields = ownMeta(cls).fields;
  let field = fields.get(key);
  if (!field) {
    field = { key };
    fields.set(key, field);
  }
  return field;
}

/**
 * The field entry a property decorator writes to: `ownField` of the decorated class. A static
 * property is refused: its `target` is the class itself, whose `constructor` is `Function`, so
 * every class would share one entry. So is a name of an `Object.prototype` member (`toString`,
 * `valueOf`, …): every object inherits it, so a missing key would read as the inherited function.
 */
export function decoratedField(target: object, key: string, decorator: string): FieldMeta {
  if (typeof target === 'function') {
    throw new Error(
      `nest-zod-kit: @${decorator} cannot decorate a static property ('${classNameOf(target)}.${key}'). Decorate an instance property.`,
    );
  }
  // `__proto__` too: it would set the prototype of the shape the field is written to.
  if (Object.hasOwn(Object.prototype, key)) {
    throw new Error(
      `nest-zod-kit: '${classNameOf(target.constructor)}.${key}': a field cannot be named after a member of Object.prototype (every object inherits '${key}'). Rename it.`,
    );
  }
  return ownField(target.constructor, key);
}

const collected = new WeakMap<object, { readonly version: number; readonly meta: ClassMeta }>();

/**
 * Metadata of a class with everything it inherits: fields of parent classes come first. A child
 * that decorates an inherited field again replaces what that kind of decorator set: a type
 * decorator replaces the type (with its `error`), a presence decorator replaces the presence, and
 * a field re-declared with only a type decorator keeps the presence it inherits.
 * Memoized until the next metadata write; treat the result as read-only.
 */
export function collectMeta(cls: object): ClassMeta {
  const known = collected.get(cls);
  if (known?.version === store.version) return known.meta;
  const meta = mergeChain(cls);
  collected.set(cls, { version: store.version, meta });
  return meta;
}

function mergeChain(cls: object): ClassMeta {
  const fields = new Map<string, FieldMeta>();
  const checks: CheckMeta[] = [];
  for (const ancestor of inheritanceChain(cls)) {
    const meta = store.classes.get(ancestor);
    if (!meta) continue;
    for (const [key, field] of meta.fields) fields.set(key, mergeField(fields.get(key), field));
    checks.push(...meta.checks);
  }
  const own = store.classes.get(cls);
  return { name: own?.name, doc: own?.doc, maxDepth: own?.maxDepth, fields, checks };
}

/** Keys a type decorator sets: a child's type decorator replaces them all. */
const TYPE_KEYS = ['build', 'buildBy', 'response', 'error', 'item'] as const;

/** Keys a presence decorator sets: a child's presence decorator replaces them all. */
const PRESENCE_KEYS = ['optional', 'nullable', 'default', 'requiredIf'] as const;

/** An inherited field overridden by a child's own decorators, one group of keys at a time. */
function mergeField(parent: FieldMeta | undefined, child: FieldMeta): FieldMeta {
  const merged: Record<string, unknown> = { key: child.key };
  copyKeys(merged, child.build || !parent ? child : parent, TYPE_KEYS);
  copyKeys(merged, hasPresence(child) || !parent ? child : parent, PRESENCE_KEYS);
  // `@Doc` merges: a child documents an inherited field further.
  if (parent?.doc || child.doc) merged.doc = { ...parent?.doc, ...child.doc };
  return merged as unknown as FieldMeta;
}

function copyKeys(target: Record<string, unknown>, source: FieldMeta, keys: readonly (keyof FieldMeta)[]): void {
  for (const key of keys) if (source[key] !== undefined) target[key] = source[key];
}

function hasPresence(field: FieldMeta): boolean {
  return PRESENCE_KEYS.some((key) => field[key] !== undefined);
}

/** The class and its parent classes, the root first. */
function inheritanceChain(cls: object): object[] {
  const chain: object[] = [];
  // `Function.prototype` ends the chain too; it carries no metadata, so the lookup skips it.
  for (let current: unknown = cls; typeof current === 'function'; current = Object.getPrototypeOf(current)) {
    chain.unshift(current);
  }
  return chain;
}

/** True when the class itself carries `@Dto(name)`. Inheriting from a DTO is not enough. */
export function isDto(cls: unknown): cls is DtoClass {
  return typeof cls === 'function' && store.classes.get(cls)?.name !== undefined;
}

/** The public name of a DTO: its `@Dto` name, else the class name. */
export function dtoName(cls: object): string {
  return store.classes.get(cls)?.name ?? classNameOf(cls);
}

/** The `name` of a class (a constructor type's `name` is typed loosely). */
export function classNameOf(cls: object): string {
  return (cls as { readonly name: string }).name;
}
