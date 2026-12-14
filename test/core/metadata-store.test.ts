/* eslint-disable @typescript-eslint/no-extraneous-class -- empty classes are what the metadata store is keyed by */
import { describe, expect, it, vi } from 'vitest';
import { hasOwnMeta, ownMeta } from '../../src/core/metadata.js';
import { metadataVersion, store } from '../../src/core/metadata-store.js';

const STORE_KEY = Symbol.for('nest-zod-kit.store.v1');
const holder = globalThis as Record<symbol, unknown>;

/** Imports a fresh copy of the store module (another install of the package) with `found` at the store key. */
async function copyWith(found: unknown): Promise<typeof store> {
  holder[STORE_KEY] = found;
  try {
    vi.resetModules();
    return (await import('../../src/core/metadata-store.js')).store;
  } finally {
    holder[STORE_KEY] = store;
  }
}

describe('the metadata store', () => {
  describe('accepts', () => {
    it('lives on globalThis, so the package evaluated again (a hot reload) shares it (diff L13: title)', () => {
      expect(holder[STORE_KEY]).toBe(store);
      expect(Object.keys(store).sort()).toStrictEqual([
        'classes',
        'codeMessages',
        'dtoNames',
        'origin',
        'pages',
        'redeclared',
        'version',
      ]);
      expect(store.origin).toBe(new URL('../../src/core/metadata-store.ts', import.meta.url).href);
      expect(store.classes).toBeInstanceOf(WeakMap);
      expect(store.dtoNames).toBeInstanceOf(Map);
      expect(store.codeMessages).toBeInstanceOf(Map);
      expect(store.pages).toBeInstanceOf(WeakMap);
      expect(store.redeclared).toBeInstanceOf(Set);
      expect(store.version).toBe(metadataVersion());
    });

    it('metadataVersion changes on every write', () => {
      const before = metadataVersion();
      class Written {}
      ownMeta(Written);
      expect(metadataVersion()).toBe(before + 1);
    });
  });

  describe('rejects', () => {
    it('metadata written for one class is not seen on another', () => {
      class Written {}
      class Untouched {}
      ownMeta(Written);
      expect(hasOwnMeta(Written)).toBe(true);
      expect(hasOwnMeta(Untouched)).toBe(false);
    });
  });

  describe('edge cases', () => {
    it('the same module evaluated again (a hot reload, vi.resetModules) takes the store that is there', async () => {
      expect(await copyWith(store)).toBe(store);
    });

    it.each(['?bust=1', '#hmr', '?t=2#x'])(
      'a store made by the same file loaded with %s (a cache-busting loader): taken, not two copies (lifecycle L3)',
      async (suffix) => {
        const found = { ...store, origin: `${String(store.origin)}${suffix}` };
        expect(await copyWith(found)).toBe(found);
      },
    );

    const TWO_COPIES = (other: string): string =>
      `nest-zod-kit: two copies of nest-zod-kit are loaded (${other} and ${String(store.origin)}). ` +
      'Install one copy (npm dedupe / pnpm dedupe), and check that no two bundles each include it.';

    it.each<[string, unknown, string]>([
      [
        'another install of the package',
        { ...store, origin: 'file:///other/node_modules/nest-zod-kit/dist/index.js' },
        'file:///other/node_modules/nest-zod-kit/dist/index.js',
      ],
      ['a CommonJS bundle (no module URL)', { ...store, origin: undefined }, 'undefined'],
      [
        'an older copy, whose store has no origin',
        { classes: new WeakMap(), dtoNames: new Map(), codeMessages: new Map(), version: 7 },
        'undefined',
      ],
    ])('a store made by %s: loading throws, naming both copies', async (_label, found, other) => {
      await expect(copyWith(found)).rejects.toThrow(TWO_COPIES(other));
    });

    it('nothing at the store key: a new, empty store', async () => {
      const copy = await copyWith(undefined);
      expect(copy).not.toBe(store);
      expect(copy.dtoNames.size).toBe(0);
      expect(copy.version).toBe(0);
    });

    it('reading the version does not change it', () => {
      expect(metadataVersion()).toBe(metadataVersion());
    });
  });
});
