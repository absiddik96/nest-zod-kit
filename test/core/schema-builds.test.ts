import { describe, expect, it } from 'vitest';
import { buildingOnce, isBeingBuilt, SchemaReentryError } from '../../src/core/schema-builds.js';
import { thrown } from './helpers.js';

describe('buildingOnce', () => {
  describe('accepts', () => {
    it('runs the build and gives its result; the class is listed while it runs, per mode', () => {
      const cls = { name: 'Seen' };
      const seen = buildingOnce(cls, 'request', () => [isBeingBuilt(cls, 'request'), isBeingBuilt(cls, 'response')]);
      expect(seen).toStrictEqual([true, false]);
      expect(isBeingBuilt(cls, 'request')).toBe(false);
    });

    it('the same class in the other mode, and another class, may be built inside', () => {
      const [a, b] = [{ name: 'A' }, { name: 'B' }];
      const result = buildingOnce(a, 'request', () =>
        buildingOnce(a, 'response', () => buildingOnce(b, 'request', () => 'built')),
      );
      expect(result).toBe('built');
    });
  });

  describe('rejects', () => {
    it('re-entering the same class in the same mode: SchemaReentryError with the message, class and mode', () => {
      const cls = { name: 'Again' };
      const error = thrown(
        () => buildingOnce(cls, 'response', () => buildingOnce(cls, 'response', () => 1)),
        SchemaReentryError,
      );
      expect([error.message, error.cls, error.mode]).toStrictEqual([
        'nest-zod-kit: Again needs its own schema while it is built: a @Default holding a Again, or a oneOf listing it, refers to itself.',
        cls,
        'response',
      ]);
    });
  });

  describe('edge cases', () => {
    it('a build that throws is no longer listed', () => {
      const cls = { name: 'Broken' };
      expect(() =>
        buildingOnce(cls, 'request', () => {
          throw new Error('broken');
        }),
      ).toThrow('broken');
      expect(isBeingBuilt(cls, 'request')).toBe(false);
    });
  });
});
