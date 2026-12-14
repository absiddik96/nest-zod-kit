import type { ClassMeta } from './metadata.js';
import type { LocalizedMessage } from './types.js';

/** Who holds a DTO name, and whether the package itself declared it (a project DTO may take it). */
export interface NameOwner {
  readonly cls: object;
  readonly builtin: boolean;
}

/** The page DTO `Paginated(item)` made for an item DTO, and the `max` it was made with. */
export interface PageEntry {
  readonly max: number;
  readonly page: object;
}

/** Everything decorators record, and which module made the store. */
interface MetadataStore {
  /** The URL of this module in the copy of the package that made the store. */
  readonly origin: string | undefined;
  readonly classes: WeakMap<object, ClassMeta>;
  readonly dtoNames: Map<string, NameOwner>;
  /** The DTO names a hot reload gave to a new class (`wasRedeclared`). */
  readonly redeclared: Set<string>;
  readonly codeMessages: Map<string, LocalizedMessage>;
  readonly pages: WeakMap<object, PageEntry>;
  /** Bumped on every metadata write, so memoized lookups know when to recompute. */
  version: number;
}

const STORE_KEY = Symbol.for('nest-zod-kit.store.v1');

/**
 * The store, made on first use. It lives on `globalThis`, so this module evaluated again (a hot
 * reload, `vi.resetModules()`, a loader that adds a query to the URL) keeps the DTOs declared so
 * far. Another installed copy of the package (another module file) is refused: DTOs, names and
 * errors of two copies do not mix. A CommonJS bundle without `import.meta.url` cannot be told apart.
 */
function sharedStore(): MetadataStore {
  const holder = globalThis as { [STORE_KEY]?: MetadataStore };
  const origin = moduleUrl();
  const found = holder[STORE_KEY];
  if (found) {
    // A loader that adds a query or a hash (cache busting, HMR) loads the same file again.
    if (fileOf(found.origin) === fileOf(origin)) return found;
    throw new Error(
      `nest-zod-kit: two copies of nest-zod-kit are loaded (${String(found.origin)} and ${String(origin)}). ` +
        'Install one copy (npm dedupe / pnpm dedupe), and check that no two bundles each include it.',
    );
  }
  const made: MetadataStore = {
    origin,
    classes: new WeakMap(),
    dtoNames: new Map(),
    redeclared: new Set(),
    codeMessages: new Map(),
    pages: new WeakMap(),
    version: 0,
  };
  holder[STORE_KEY] = made;
  return made;
}

/** A module URL without its query and hash: the file it names. */
function fileOf(url: string | undefined): string | undefined {
  return url?.replace(/[?#].*$/s, '');
}

/** This module's URL; `undefined` in a CommonJS bundle, where bundlers leave `import.meta` empty. */
function moduleUrl(): string | undefined {
  return (import.meta as { readonly url?: string }).url;
}

/**
 * The process-wide store: class metadata (`metadata.ts`), DTO names (`dto-names.ts`), code
 * messages (`code-messages.ts`), page DTOs (`mapped.ts`).
 */
export const store: MetadataStore = sharedStore();

/** A number that changes whenever a decorator records something: a cache key for derived data. */
export function metadataVersion(): number {
  return store.version;
}
