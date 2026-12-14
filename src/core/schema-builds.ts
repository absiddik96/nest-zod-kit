import type { SchemaMode } from './metadata.js';

/**
 * Thrown by `schemaOf` when a class's schema is asked for while it is being built. A raw `z.lazy`
 * that refers back to a DTO still being built catches it and stays lazy; anywhere else it is a
 * `@Default` or a `oneOf` that refers to its own class.
 */
export class SchemaReentryError extends Error {
  /**
   * @param cls the class whose schema was asked for
   * @param mode the mode it was asked for in
   */
  constructor(
    message: string,
    readonly cls: object,
    readonly mode: SchemaMode,
  ) {
    super(message);
  }
}

/** Classes whose schema is being built, per mode. */
const building: Record<SchemaMode, Set<object>> = { request: new Set(), response: new Set() };

/**
 * True while the schema of `cls` is being built in `mode`. Builds nest, so a build that started
 * after a given point has ended (and is no longer listed) by the time an error thrown in it is caught there.
 */
export function isBeingBuilt(cls: object, mode: SchemaMode): boolean {
  return building[mode].has(cls);
}

/**
 * Runs `build` for `cls`, refusing to re-enter it: asking for the schema of a class while it is
 * being built throws `SchemaReentryError`. Nested DTOs and raw `z.lazy`s that refer back are
 * lazy, so only checking a `@Default` that holds a value of the class itself (or a `oneOf`
 * listing it) gets here.
 *
 * @example
 * buildingOnce(cls, mode, () => buildSchema(cls, mode));
 */
export function buildingOnce<T>(cls: { readonly name: string }, mode: SchemaMode, build: () => T): T {
  if (building[mode].has(cls)) {
    throw new SchemaReentryError(
      `nest-zod-kit: ${cls.name} needs its own schema while it is built: a @Default holding a ${cls.name}, or a oneOf listing it, refers to itself.`,
      cls,
      mode,
    );
  }
  building[mode].add(cls);
  try {
    return build();
  } finally {
    building[mode].delete(cls);
  }
}

/** The class of each schema `schemaOf` built, per mode. */
const owners: Record<SchemaMode, WeakMap<object, object>> = { request: new WeakMap(), response: new WeakMap() };

/** Records that `schema` is the `mode` schema of `cls` (see `dtoOfSchema`). */
export function recordDtoSchema(schema: object, cls: object, mode: SchemaMode): void {
  owners[mode].set(schema, cls);
}

/**
 * The DTO class whose own `mode` schema (`schemaOf(cls, mode)`) is exactly `schema`, else
 * `undefined`. A copy (`.extend()`, `.optional()`, `.clone()`) is not that schema.
 */
export function dtoOfSchema(schema: unknown, mode: SchemaMode): object | undefined {
  return typeof schema === 'object' && schema !== null ? owners[mode].get(schema) : undefined;
}
