import { z } from 'zod';
import { lazySchema } from './lazy-schema.js';
import type { SchemaMode } from './metadata.js';
import { dtoOfSchema, isBeingBuilt, SchemaReentryError } from './schema-builds.js';
import {
  childChanges,
  guardedSizeChecks,
  hasClosedKeys,
  isLooseObject,
  isPipe,
  lazyGetter,
  objectCatchall,
  rebuildWith,
  schemaKind,
} from './zod-internals.js';

/**
 * A zod schema given to `@Field`, `customField`, `@ArrayOf` or `@QueryArray`, adapted to a schema mode:
 *
 * - `request`: every object that would strip unknown keys rejects them instead (`UNKNOWN_FIELD`),
 *   like DTOs, also inside a `catchall` schema; an object with an explicit `catchall` or
 *   `looseObject` keeps what it was given. Length and size checks run on real strings, arrays,
 *   sets and files only (zod would run them on any value with a `length`, and throw on some).
 *   `z.lazy` getters run when the schema is adapted, so a mistake behind one throws when the DTO
 *   schema is built; one that refers back to a DTO being built (`z.lazy(() => schemaOf(Node))`
 *   inside `Node`) runs when a value is parsed instead.
 * - `response`: as written, except that objects strip unknown keys. What a response cannot use
 *   as written throws when the schema is built: what changes a value on the way in (a pipe,
 *   `.transform()`, `z.preprocess`, `z.codec`, `.default()`, `.catch()`, `z.lazy`, a recursive
 *   object) or holds a bigint needs an explicit response schema (`{ response }`), and what allows
 *   anything (`z.any`, `z.unknown`, a `z.record` with open keys, `looseObject`/`catchall`, `z.custom`/`z.instanceof`)
 *   cannot be a response allowlist.
 *
 * A DTO's own schema (`schemaOf(Dto)` in a request, `schemaOf(Dto, 'response')` in a response) is
 * used as it is: it is already adapted, and keeps its field `error` codes. Metadata (`describe`,
 * `meta`, `meta({ id })`) is kept. Built once per schema and mode.
 */
export function adaptRawSchema<T>(schema: z.ZodType<T>, mode: SchemaMode): z.ZodType<T> {
  const result = mode === 'request' ? new RequestAdapter().adapt(schema) : responseOf(schema, new Set());
  return result as z.ZodType<T>;
}

/** A mistake in how a field is declared, found when its schema is built; `schemaOf` adds which DTO field it is. */
export class FieldSchemaError extends Error {}

/** Adapted schemas, per mode. */
const adapted: Record<SchemaMode, WeakMap<z.core.$ZodType, z.ZodType>> = {
  request: new WeakMap(),
  response: new WeakMap(),
};

class RequestAdapter {
  /** Schemas being adapted, for cycles (getter-based recursive objects, `z.lazy`). */
  private readonly inProgress = new Set<z.core.$ZodType>();

  adapt(schema: z.core.$ZodType): z.ZodType {
    if (dtoOfSchema(schema, 'request')) return schema as z.ZodType;
    const known = adapted.request.get(schema);
    if (known) return known;
    if (this.inProgress.has(schema)) return finished(lazySchema(() => this.adapt(schema)));
    this.inProgress.add(schema);
    try {
      const result = this.rebuild(schema);
      adapted.request.set(schema, result);
      return result;
    } finally {
      this.inProgress.delete(schema);
    }
  }

  private rebuild(schema: z.core.$ZodType): z.ZodType {
    const getter = lazyGetter(schema);
    if (getter) return this.resolveLazy(getter);
    const strict = schemaKind(schema) === 'object' && !objectCatchall(schema) ? { catchall: z.never() } : {};
    const children = childChanges(schema, (child) => this.adapt(child));
    return rebuildWith(schema, { children, ...strict, checks: guardedSizeChecks(schema), keepId: true });
  }

  /**
   * The schema a `z.lazy` stands for, adapted. When it refers back to a DTO that is being built
   * (`z.lazy(() => schemaOf(Node))` inside `Node`), it is resolved when a value is parsed. A DTO
   * whose build starts inside the getter and refers to itself (a `@Default` holding it) throws now.
   */
  private resolveLazy(getter: () => z.core.$ZodType): z.ZodType {
    try {
      return this.adapt(getter());
    } catch (error) {
      if (!(error instanceof SchemaReentryError) || !isBeingBuilt(error.cls, error.mode)) throw error;
      return finished(lazySchema(() => this.adapt(getter())));
    }
  }
}

/** A lazy schema the adapter made: adapting it again gives it back (it would wrap itself forever). */
function finished(schema: z.ZodType): z.ZodType {
  adapted.request.set(schema, schema);
  return schema;
}

/** What a response cannot use as written, by kind: what changes a value on the way in, and bigints. */
const NEEDS_RESPONSE: ReadonlyMap<string, string> = new Map([
  ['pipe', 'a .pipe(), .transform(), z.preprocess() or z.codec()'],
  ['transform', 'z.transform()'],
  ['default', '.default()'],
  ['prefault', '.prefault()'],
  ['catch', '.catch()'],
  ['lazy', 'z.lazy() (z.json() too)'],
  ['bigint', 'a bigint, which JSON cannot carry,'],
]);

/** Types a response cannot describe: anything goes (a record unless its keys are closed, see `hasClosedKeys`). */
const OPEN_ENDED = new Set(['any', 'unknown', 'record']);

/** Why `what` needs an explicit response schema. */
function needsResponse(what: string): FieldSchemaError {
  return new FieldSchemaError(
    `a response cannot use ${what} as written: give the field { response: z.… }, the schema of what a handler returns ` +
      "(for a DTO inside it, schemaOf(Dto, 'response')).",
  );
}

/** A raw schema as a response uses it (see `adaptRawSchema`). */
function responseOf(schema: z.core.$ZodType, inProgress: Set<z.core.$ZodType>): z.ZodType {
  if (dtoOfSchema(schema, 'response')) return schema as z.ZodType;
  const known = adapted.response.get(schema);
  if (known) return known;
  if (inProgress.has(schema)) throw needsResponse('a recursive schema');
  assertResponseKind(schema);
  inProgress.add(schema);
  // Only a strict object has a catchall here (an open one was refused): it strips instead.
  const strip = objectCatchall(schema) ? { catchall: null } : {};
  const children = childChanges(schema, (child) => responseOf(child, inProgress));
  const result = rebuildWith(schema, { children, ...strip, keepId: true });
  inProgress.delete(schema);
  adapted.response.set(schema, result);
  return result;
}

/** Throws for a kind of schema a response cannot use as written. */
function assertResponseKind(schema: z.core.$ZodType): void {
  assertNoRequestDto(schema);
  const what = NEEDS_RESPONSE.get(schemaKind(schema));
  if (what !== undefined) throw needsResponse(what);
  assertClosedKind(schema);
}

/** Throws for a DTO's request schema (`schemaOf(Dto)`) in a response. */
function assertNoRequestDto(schema: z.core.$ZodType): void {
  const dto = dtoOfSchema(schema, 'request') as { readonly name: string } | undefined;
  if (dto === undefined) return;
  throw new FieldSchemaError(
    `a response cannot hold schemaOf(${dto.name}), the request schema (strict, normalizing): use schemaOf(${dto.name}, 'response').`,
  );
}

/**
 * Checks a field's explicit response schema (`{ response }`): it is used as written (a transform
 * or a pipe is fine there), but it is still the allowlist of what is sent, so it cannot allow
 * anything (`z.any`, `z.unknown`, a `z.record` with open keys, open objects, `z.custom`), at any
 * depth of what it gives (the input side of a pipe is not sent), nor hold a DTO's request schema. A DTO's response schema inside it is closed already. Throws `FieldSchemaError`.
 */
export function assertClosedResponse(schema: z.core.$ZodType, seen = new Set<z.core.$ZodType>()): void {
  if (seen.has(schema) || dtoOfSchema(schema, 'response')) return;
  seen.add(schema);
  assertNoRequestDto(schema);
  assertClosedKind(schema);
  const getter = lazyGetter(schema);
  const inner = getter ? lazyTarget(getter) : undefined;
  if (inner) assertClosedResponse(inner, seen);
  // What a pipe (a transform, preprocess, codec) sends is its output: its input side never is.
  if (isPipe(schema)) {
    assertClosedResponse(schema.out, seen);
    return;
  }
  childChanges(schema, (child) => {
    assertClosedResponse(child, seen);
    return child;
  });
}

/** What a `z.lazy` stands for; `undefined` when it refers back to a DTO being built (that DTO is checked by its own build). */
function lazyTarget(getter: () => z.core.$ZodType): z.core.$ZodType | undefined {
  try {
    return getter();
  } catch (error) {
    if (error instanceof SchemaReentryError) return undefined;
    throw error;
  }
}

/** Throws for a schema that allows any value or any key. */
function assertClosedKind(schema: z.core.$ZodType): void {
  const kind = schemaKind(schema);
  if (OPEN_ENDED.has(kind) && !hasClosedKeys(schema))
    throw new FieldSchemaError(`a response cannot hold z.${kind}(): it allows anything.`);
  if (kind === 'custom') {
    throw new FieldSchemaError('a response cannot hold z.custom() or z.instanceof(): its shape cannot be checked.');
  }
  if (isLooseObject(schema)) {
    throw new FieldSchemaError(
      'a response cannot hold an object with catchall/passthrough/looseObject: it allows any key.',
    );
  }
}
