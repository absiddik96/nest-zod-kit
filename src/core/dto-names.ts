import { type ClassTarget, classNameOf, ownMeta } from './metadata.js';
import { forgetSchemas, hasSchemas } from './schema.js';
import { type NameOwner, store } from './metadata-store.js';

/** Options of `registerDtoName`. */
interface RegisterDtoNameOptions {
  /** A DTO the package declares (`PaginationQuery`): a project DTO with the same name takes the name over. */
  readonly builtin?: boolean;
}

/**
 * Reserves a DTO name; the same name on two different classes would clash in OpenAPI. Returns
 * whether `cls` holds the name now.
 * - A built-in DTO gives its name to a project DTO that asks for it and loses it: it is no `@Dto`
 *   from then on, so no two schemas carry the same id. A built-in declared after a project DTO
 *   with its name never takes it (returns `false`).
 * - A built-in declared again (its module evaluated again: `vi.resetModules()`, a hot reload)
 *   takes the name from the earlier one.
 * - Two project classes: always an error in production. Outside production, a class with the
 *   same class name is the same module evaluated again (hot reload): the new class wins, with a warning.
 */
export function registerDtoName(name: string, cls: object, options: RegisterDtoNameOptions = {}): boolean {
  const builtin = options.builtin === true;
  const taken = store.dtoNames.get(name);
  if (taken && taken.cls !== cls) {
    if (taken.builtin) {
      yieldName(name, taken.cls, builtin ? undefined : cls);
    } else if (builtin) {
      return false;
    } else {
      assertHotReload(name, taken, cls);
    }
  }
  store.dtoNames.set(name, { cls, builtin });
  return true;
}

/**
 * A built-in DTO that gave its name away no longer carries it. A project DTO cannot take the name
 * once a schema of the built-in one was built: DTOs built with it (and their schemas, cached)
 * carry the name as an OpenAPI id. The same built-in declared again (its module evaluated again)
 * replaces the earlier one, whose schemas are built again on next use, without the name.
 *
 * @param project the project DTO taking the name; `undefined` for the built-in declared again
 */
function yieldName(name: string, cls: object, project: object | undefined): void {
  if (project !== undefined && hasSchemas(cls)) {
    throw new Error(
      `nest-zod-kit: @Dto('${name}') (class ${classNameOf(project)}) is declared after the built-in ${name} was used. ` +
        `Declare your ${name} first: import its module before any DTO that uses the built-in one is built.`,
    );
  }
  const meta = ownMeta(cls);
  if (meta.name === name) delete meta.name;
  forgetSchemas(cls);
}

/** Throws unless `cls` replaces `taken` as a hot reload: outside production, with the same class name. */
function assertHotReload(name: string, taken: NameOwner, cls: object): void {
  if (isProduction() || classNameOf(taken.cls) !== classNameOf(cls)) {
    throw new Error(`nest-zod-kit: two classes use @Dto('${name}'). DTO names must be unique.`);
  }
  console.warn(`nest-zod-kit: @Dto class ${classNameOf(cls)} was declared again (hot reload?); the new one is used.`);
  store.redeclared.add(name);
}

/**
 * True when a second class took the DTO name as a hot reload: the earlier class (and its schema)
 * may still be in use, under the same name.
 */
export function wasRedeclared(name: string): boolean {
  return store.redeclared.has(name);
}

/**
 * `NODE_ENV=production`, read without assuming Node (core also runs in browsers). Written so
 * bundlers fold it: they replace `process.env.NODE_ENV` with its value at build time, and the
 * comparison becomes a constant. Without that replacement, a browser has no `process`: not production.
 */
export function isProduction(): boolean {
  // No existence check on `process` first: bundlers do not fold one, so it would stay `false` in every browser bundle.
  try {
    return process.env.NODE_ENV === 'production';
  } catch {
    return false;
  }
}

/** The OpenAPI component of the validation error body, which the package documents itself. */
export const VALIDATION_FAILED_COMPONENT = 'ValidationFailedResponse';

/** The OpenAPI component names the package documents itself: no `@Dto` may take them. */
export const RESERVED_DTO_NAMES: ReadonlySet<string> = new Set([VALIDATION_FAILED_COMPONENT]);

/** What OpenAPI 3.0 allows as a component name (the key under `components.schemas`). */
const COMPONENT_NAME = /^[A-Za-z0-9._-]+$/;

/** True when `name` can be an OpenAPI component name: letters, digits, `.`, `_` and `-`. */
export function isComponentName(name: string): boolean {
  return COMPONENT_NAME.test(name);
}

/** True when a built-in DTO (`PaginationQuery`) holds the name. */
export function isBuiltinName(name: string): boolean {
  return store.dtoNames.get(name)?.builtin === true;
}

/**
 * How many DTO names are taken. Names are never given back (a hot reload or a built-in that
 * yields keeps the name taken), so a new count means a new name: caches that depend on which
 * names are free (OpenAPI's `<Name>Input_2`) are worked out again.
 */
export function dtoNameCount(): number {
  return store.dtoNames.size;
}

/** The class that holds a DTO name now, if any. */
export function dtoClassNamed(name: string): object | undefined {
  return store.dtoNames.get(name)?.cls;
}

/**
 * `@Dto(name)` for a DTO the package itself declares (`PaginationQuery`): a project DTO with the
 * same name takes the name over instead of clashing with it, and the built-in one is no `@Dto` then.
 */
export function BuiltinDto(name: string) {
  return (target: ClassTarget): void => {
    if (registerDtoName(name, target, { builtin: true })) ownMeta(target).name = name;
  };
}
