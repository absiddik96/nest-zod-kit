import { z } from 'zod';

/**
 * One of the two modules that read zod's internals (with `standard-schema-internals.ts`): `_zod`,
 * defs, `instanceof` against zod's classes, parse state and undocumented issue fields. The rest of
 * the package uses zod's public API and these functions, so a zod release that changes its
 * internals is patched here only. Written against zod 4.6; test/core/zod-internals.test.ts pins
 * every behaviour relied on. Not exported from the package entries.
 */

/** A zod def read generically: its `type`, and children under keys that depend on the type. */
type Def = Readonly<Record<string, unknown>> & { readonly type: string; readonly checks?: readonly unknown[] };

type Schema = z.core.$ZodType;

/** Keys of a def that hold one child schema, and those that hold a list of them. */
const CHILD_KEYS = ['element', 'innerType', 'keyType', 'valueType', 'left', 'right', 'in', 'out', 'rest'] as const;
const LIST_KEYS = ['options', 'items'] as const;

function defOf(schema: Schema): Def {
  return schema._zod.def as Def;
}

/** True for a zod schema, classic or core (zod 4 marks every schema with `_zod`). */
export function isZodSchema(value: unknown): value is z.ZodType {
  return typeof value === 'object' && value !== null && '_zod' in value;
}

/** True for a zod schema with the classic API (`.safeParse`), not a look-alike that only has `_zod`. */
export function isClassicZodSchema(value: unknown): value is z.ZodType {
  return isZodSchema(value) && typeof (value as { safeParse?: unknown }).safeParse === 'function';
}

/** The kind of a schema: zod 4's def `type` tag (`'string'`, `'object'`, `'pipe'`, `'lazy'`, …). */
export function schemaKind(schema: Schema): string {
  return defOf(schema).type;
}

/** True for a `ZodPipe` (`.pipe()`, `z.preprocess`, `.transform()`, codecs): zod 4 classes answer `instanceof` by trait. */
export function isPipe(schema: Schema): schema is z.ZodPipe {
  return schema instanceof z.ZodPipe;
}

/** True for a `z.codec(...)` (zod 4.1+; a codec is also a pipe). */
export function isCodec(schema: Schema): boolean {
  return schema instanceof z.ZodCodec;
}

/** True for a `ZodTransform`: the input side of `z.preprocess` and the output side of `.transform()`. */
export function isTransform(schema: Schema): boolean {
  return schema instanceof z.ZodTransform;
}

/** The getter of a `z.lazy(...)` (its def's `getter`); `undefined` for other kinds. */
export function lazyGetter(schema: Schema): (() => Schema) | undefined {
  const def = defOf(schema);
  return def.type === 'lazy' ? (def.getter as () => Schema) : undefined;
}

/** Makes the next read of a `z.lazy`'s inner schema call its getter again (after a throw, zod answers `undefined`). */
export function resetLazy(schema: z.ZodLazy): void {
  const internals = schema._zod;
  Object.defineProperty(internals, 'innerType', {
    configurable: true,
    get() {
      const inner = internals.def.getter();
      Object.defineProperty(internals, 'innerType', { value: inner });
      return inner;
    },
  });
}

/** The shape of a `ZodObject` (`instanceof`, then the public `.shape`); `undefined` for anything else. */
export function objectShape(schema: Schema | undefined): Readonly<Record<string, Schema>> | undefined {
  return schema instanceof z.ZodObject ? schema.shape : undefined;
}

/** The `catchall` of an object schema (`z.never()` when strict, `z.unknown()` when loose); `undefined` when it strips, and for other kinds. */
export function objectCatchall(schema: Schema): Schema | undefined {
  const def = defOf(schema);
  return def.type === 'object' ? (def as unknown as z.core.$ZodObjectDef).catchall : undefined;
}

/** True for an object that keeps unknown keys: a catchall other than `z.never()` (`looseObject`, `passthrough`, `catchall`). */
export function isLooseObject(schema: Schema): boolean {
  const catchall = objectCatchall(schema);
  return catchall !== undefined && schemaKind(catchall) !== 'never';
}

/**
 * True for a record whose keys are a closed set (`z.enum`, `z.literal` or a union of them, also in
 * `z.partialRecord`): zod rejects any other key. A `z.looseRecord` passes other keys on.
 */
export function hasClosedKeys(schema: Schema): boolean {
  const def = defOf(schema) as Partial<z.core.$ZodRecordDef>;
  return def.keyType?._zod.values !== undefined && def.mode !== 'loose';
}

/** The output side of a pipe (`.pipe()`, `.transform()`, `z.preprocess`, codecs); `undefined` for other kinds. */
export function pipeOutput(schema: Schema): Schema | undefined {
  const def = defOf(schema);
  return def.type === 'pipe' ? (def.out as Schema) : undefined;
}

/** New child schemas of a schema, built by `childChanges`; only `rebuildWith` reads them. */
type ChildChanges = Readonly<Record<string, unknown>>;

/**
 * What `rebuildWith` changes in a schema: children (from `childChanges`), the object catchall
 * (`null` removes it: the object strips), checks, and whether the copy keeps the `id` of the
 * metadata (the rest is always kept; two schemas with one `id` cannot be converted together).
 */
export interface SchemaChanges {
  readonly children?: ChildChanges;
  readonly catchall?: Schema | null;
  readonly checks?: readonly z.core.$ZodCheck[];
  readonly keepId?: boolean;
}

/**
 * Runs `adapt` on every child schema (wrapped type, items, options, pipe sides, object shape and
 * catchall, …) and returns those that changed, for `rebuildWith`. A strict or loose catchall is a
 * policy for unknown keys, not a child.
 */
export function childChanges(schema: Schema, adapt: (child: Schema) => Schema): ChildChanges {
  const def = defOf(schema);
  const changes: Record<string, unknown> = {};
  for (const key of CHILD_KEYS) {
    const child = def[key] as Schema | undefined;
    const next = child ? adapt(child) : child;
    if (next !== child) changes[key] = next;
  }
  for (const key of LIST_KEYS) {
    const list = def[key] as readonly Schema[] | undefined;
    const next = list?.map((child) => adapt(child));
    if (next?.some((child, index) => child !== list?.[index])) changes[key] = next;
  }
  if (def.type === 'object') Object.assign(changes, objectChanges(def as unknown as z.core.$ZodObjectDef, adapt));
  return changes;
}

/** Kinds of catchall that are a policy for unknown keys, not a schema for their values. */
const POLICY_CATCHALLS = new Set(['never', 'unknown']);

function objectChanges(def: z.core.$ZodObjectDef, adapt: (child: Schema) => Schema): Record<string, unknown> {
  const changes = shapeChanges(def, adapt);
  const { catchall } = def;
  if (catchall === undefined || POLICY_CATCHALLS.has(schemaKind(catchall))) return changes;
  const next = adapt(catchall);
  return next === catchall ? changes : { ...changes, catchall: next };
}

function shapeChanges(def: z.core.$ZodObjectDef, adapt: (child: Schema) => Schema): Record<string, unknown> {
  const entries = Object.entries(def.shape).map(([key, child]) => [key, adapt(child)] as const);
  return entries.some(([key, child]) => child !== def.shape[key]) ? { shape: Object.fromEntries(entries) } : {};
}

/**
 * A copy of `schema` with `changes` applied, or `schema` itself when nothing changes: a clone of
 * its def with its metadata copied, not one with a `parent` (JSON Schema would write a `$ref` to
 * the original next to the copy's keys, and `additionalProperties: false` would forbid every key).
 */
export function rebuildWith(schema: Schema, changes: SchemaChanges): z.ZodType {
  const patch: Record<string, unknown> = { ...changes.children };
  if (changes.catchall !== undefined) patch.catchall = changes.catchall ?? undefined;
  if (changes.checks) patch.checks = changes.checks;
  if (Object.keys(patch).length === 0) return schema as z.ZodType;
  const copy = (schema as z.ZodType).clone({ ...defOf(schema), ...patch } as never);
  copyMeta(schema, copy, changes.keepId === true);
  return copy;
}

/** Registers the metadata of `from` (inherited from its clone parents too) for `to`; its `id` only with `keepId`. */
function copyMeta(from: Schema, to: Schema, keepId: boolean): void {
  const { id, ...rest } = z.globalRegistry.get(from) ?? {};
  const meta = keepId && id !== undefined ? { ...rest, id } : rest;
  if (Object.keys(meta).length > 0) z.globalRegistry.add(to, meta);
}

/** The values a literal or enum schema accepts (zod 4 keeps them in `_zod.values`); `[]` for other kinds. */
export function literalValues(schema: Schema): readonly unknown[] {
  return [...(schema._zod.values ?? [])];
}

/** The regexes of a string schema's own checks (`.regex()`, `startsWith`, formats); `[]` for other kinds. */
export function regexesOf(schema: Schema): readonly RegExp[] {
  const { checks = [] } = schema._zod.def as { readonly checks?: readonly z.core.$ZodCheck[] };
  // A format schema (`z.email()`) is its own first check, as zod's JSON Schema converter reads it.
  const own = schema._zod.traits.has('$ZodCheck') ? [schema as unknown as z.core.$ZodCheck, ...checks] : checks;
  const bag = (schema._zod.bag as { readonly patterns?: Iterable<RegExp> }).patterns ?? [];
  const patterns = own.map((check) => (check._zod.def as { readonly pattern?: unknown }).pattern);
  return [...patterns.filter((pattern): pattern is RegExp => pattern instanceof RegExp), ...bag];
}

/**
 * Marks the issues whose code a field `error` around them must not replace: a `@Check`'s, and every
 * issue a DTO schema has finished with. zod copies a symbol key while parsing, and leaves it out of finished issues.
 */
const KEEPS_CODE = Symbol('nest-zod-kit.keeps-code');

/** `issue`, marked as raised by a `@Check` (see `keepsCode`). */
export function markCheckIssue<I extends object>(issue: I): I {
  return { ...issue, [KEEPS_CODE]: true };
}

/** Marks a raw issue (in place) as finished by a DTO: a field `error` of an enclosing DTO leaves it as it is. */
export function keepCode(issue: RawIssue): void {
  (issue as { [KEEPS_CODE]?: true })[KEEPS_CODE] = true;
}

/** True for a raw issue `markCheckIssue` or `keepCode` marked. */
export function keepsCode(issue: object): boolean {
  return (issue as { readonly [KEEPS_CODE]?: true })[KEEPS_CODE] === true;
}

/** An issue as zod holds it while parsing: its path relative to the schema being parsed (or missing), no message yet. */
export type RawIssue = z.core.$ZodRawIssue & { path?: PropertyKey[]; message?: string; continue?: boolean };

/**
 * Calls `hook` with the issues so far (it may change them) each time `object` has parsed a value's
 * keys, before its checks run. This instance only; it must have a check (zod reads `parse` on each
 * run only then). A `parse` zod puts in place later (its memoizer does) is wrapped too.
 */
export function afterKeysParsed(object: z.ZodType, hook: (issues: RawIssue[]) => void): void {
  type Parse = z.core.$ZodTypeInternals['parse'];
  const internals = object._zod;
  let parse: Parse = internals.parse.bind(internals);
  const parseThenHook: Parse = (payload, ctx) => {
    const result = parse(payload, ctx);
    if (result instanceof Promise) {
      return result.then((settled) => {
        hook(settled.issues);
        return settled;
      });
    }
    hook(result.issues);
    return result;
  };
  Object.defineProperty(internals, 'parse', {
    configurable: true,
    enumerable: true,
    get: () => parseThenHook,
    set: (next: Parse) => {
      parse = next;
    },
  });
}

/** Kinds of length and size checks, and what they measure. */
const SIZE_CHECKS: Readonly<Record<string, 'length' | 'size' | undefined>> = {
  min_length: 'length',
  max_length: 'length',
  length_equals: 'length',
  min_size: 'size',
  max_size: 'size',
  size_equals: 'size',
};

type When = (payload: z.core.ParsePayload) => boolean;

const isString: When = ({ value }) => typeof value === 'string';
const isArray: When = ({ value }) => Array.isArray(value);
const isSet: When = ({ value }) => value instanceof Set;
const isMap: When = ({ value }) => value instanceof Map;
const isBlob: When = ({ value }) => typeof Blob === 'function' && value instanceof Blob;

/**
 * The `when` of guarded length / size checks, by the kind of schema they are on: they run on a value
 * of that kind only. zod's own runs them on any value with a `length` / `size`, also after a failed
 * type check (a string's `max` on an array). On another kind of schema, any real string or array /
 * set, map or file.
 */
const REAL_SIZE: Readonly<Partial<Record<string, When>>> = {
  string: isString,
  array: isArray,
  set: isSet,
  map: isMap,
  file: isBlob,
};

/** The `when` of a guarded length / size check on a schema of another kind (see `REAL_SIZE`). */
const ANY_REAL_SIZE: Readonly<Record<'length' | 'size', When>> = {
  length: (payload) => isString(payload) || isArray(payload),
  size: (payload) => isSet(payload) || isMap(payload) || isBlob(payload),
};

/** The checks of `schema` with every length and size check guarded (see `REAL_SIZE`); `undefined` when none changes. */
export function guardedSizeChecks(schema: Schema): z.core.$ZodCheck[] | undefined {
  const checks = (defOf(schema).checks ?? []) as z.core.$ZodCheck[];
  const kind = schemaKind(schema);
  const guarded = checks.map((check) => {
    const def = check._zod.def;
    const size = SIZE_CHECKS[def.check];
    if (size === undefined) return check;
    const when = REAL_SIZE[kind] ?? ANY_REAL_SIZE[size];
    if (def.when === when) return check;
    const Check = check.constructor as new (def: z.core.$ZodCheckDef) => z.core.$ZodCheck;
    return new Check({ ...def, when });
  });
  return guarded.some((check, index) => check !== checks[index]) ? guarded : undefined;
}

/** `schema` with `guardedSizeChecks` at every depth (not behind a `z.lazy`; a schema met again inside itself is kept). */
export function withGuardedSizes<S extends Schema>(schema: S): S {
  const seen = new Map<Schema, Schema>();
  const guard = (current: Schema): Schema => {
    const known = seen.get(current);
    if (known) return known;
    seen.set(current, current);
    const checks = guardedSizeChecks(current);
    const result = rebuildWith(current, { children: childChanges(current, guard), checks, keepId: true });
    seen.set(current, result);
    return result;
  };
  return guard(schema) as S;
}

/** The schema that gives a value its final type: the output side of a pipe, at any depth. */
function finalOutput(schema: Schema): Schema {
  let current = schema;
  for (let out = pipeOutput(current); out; out = pipeOutput(current)) current = out;
  return current;
}

/** The kind of the values a schema gives: of the output side of a pipe, at any depth (`'number'` for `@QueryInt`). */
export function outputKind(schema: Schema): string {
  return schemaKind(finalOutput(schema));
}

/**
 * True when `b` gives values of the type `a` gives: the same kind (after pipes), literal or enum
 * values among those of `a` (`.exclude()` narrows, it does not change the type), and, inside, the
 * same item, option, wrapped and object-field types. Checks and refinements do not count. A schema
 * met again inside itself counts as the same.
 */
export function sameValueType(a: Schema, b: Schema, seen = new Set<Schema>()): boolean {
  const x = finalOutput(a);
  const y = finalOutput(b);
  if (x === y || seen.has(x)) return true;
  if (schemaKind(x) !== schemaKind(y) || !valuesAmong(literalValues(y), literalValues(x))) return false;
  seen.add(x);
  const children = childList(x);
  const others = new Map(childList(y));
  return (
    children.length === others.size &&
    children.every(([key, child]) => {
      const other = others.get(key);
      return other !== undefined && sameValueType(child, other, seen);
    })
  );
}

function valuesAmong(values: readonly unknown[], allowed: readonly unknown[]): boolean {
  return values.every((value) => allowed.includes(value));
}

/** The child schemas of a schema that is no pipe, with where they are (`element`, `options.1`, `shape.name`, …). */
function childList(schema: Schema): [string, Schema][] {
  const def = defOf(schema);
  const children: [string, Schema][] = [];
  for (const key of CHILD_KEYS) {
    const child = def[key] as Schema | undefined;
    if (child) children.push([key, child]);
  }
  for (const key of LIST_KEYS) {
    const list = (def[key] ?? []) as readonly Schema[];
    list.forEach((child, index) => children.push([`${key}.${String(index)}`, child]));
  }
  for (const [key, child] of Object.entries(objectShape(schema) ?? {})) children.push([`shape.${key}`, child]);
  return children;
}

/** `check` (one just made: changed in place), kept for what JSON Schema reads from it, but never run. */
export function docOnly<C extends z.core.$ZodCheck>(check: C): C {
  check._zod.def.when = () => false;
  return check;
}

type UnionIssue = Extract<z.core.$ZodIssue, { code: 'invalid_union' }>;

/** The discriminator key of a failed `z.discriminatedUnion`; `undefined` for a plain union. */
export function unionIssueDiscriminator(issue: UnionIssue): string | undefined {
  return issue.discriminator;
}

/** The discriminator values a failed discriminated union allows (issue field `options`, zod 4.3+). */
export function unionIssueOptions(issue: UnionIssue): readonly unknown[] | undefined {
  return 'options' in issue ? issue.options : undefined;
}

/** True when zod's default English `invalid_type` message says nothing (`undefined` / `null`) was received. */
export function messageSaysNothingReceived(message: string): boolean {
  return /received (?:undefined|null)$/.test(message);
}
