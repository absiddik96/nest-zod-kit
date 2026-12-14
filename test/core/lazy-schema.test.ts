import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { ArrayOf, Doc, Dto, Nested, safeParseDto, Str, z } from '../../src/core/index.js';
import { lazySchema } from '../../src/core/lazy-schema.js';
import { ownField } from '../../src/core/metadata.js';
import { uniqueName } from './helpers.js';

@Dto('LazySchema_Broken')
class LazySchema_Broken {
  // A field with no type decorator: the schema cannot be built.
  @Doc({ description: 'x' }) a!: string;
}

@Dto('LazySchema_NestedHolder')
class LazySchema_NestedHolder {
  @Nested(() => LazySchema_Broken) one!: LazySchema_Broken;
}

@Dto('LazySchema_ArrayHolder')
class LazySchema_ArrayHolder {
  @ArrayOf(() => LazySchema_Broken, { max: 3 }) many!: LazySchema_Broken[];
}

const brokenMessage = "nest-zod-kit: 'LazySchema_Broken.a' has no type decorator (@Str, @Int, @Nested, @Field, …).";

describe('lazySchema', () => {
  describe('accepts', () => {
    it('resolves the inner schema once, on first use', () => {
      let calls = 0;
      const schema = lazySchema(() => {
        calls += 1;
        return z.string();
      });
      expect(calls).toBe(0);
      expect(schema.parse('a')).toBe('a');
      expect(schema.parse('b')).toBe('b');
      expect(calls).toBe(1);
    });
  });

  describe('rejects', () => {
    it.each<[string, () => unknown]>([
      ['@Nested', () => safeParseDto(LazySchema_NestedHolder, { one: { a: 'x' } })],
      ['@ArrayOf(() => Dto)', () => safeParseDto(LazySchema_ArrayHolder, { many: [{ a: 'x' }] })],
    ])('a DTO that cannot be built behind %s throws the same clear error on every parse', (_label, parse) => {
      expect(parse).toThrow(brokenMessage);
      expect(parse).toThrow(brokenMessage);
      expect(parse).toThrow(brokenMessage);
    });
  });

  describe('edge cases', () => {
    it('a resolver that failed is called again, and its schema kept once it works', () => {
      let calls = 0;
      const schema = lazySchema(() => {
        calls += 1;
        if (calls < 3) throw new Error(`not ready ${String(calls)}`);
        return z.number();
      });
      expect(() => schema.parse(1)).toThrow('not ready 1');
      expect(() => schema.parse(1)).toThrow('not ready 2');
      expect(schema.parse(1)).toBe(1);
      expect(schema.parse(2)).toBe(2);
      expect(calls).toBe(3);
    });

    it('a nested DTO fixed after a failed parse builds on the next one', () => {
      class LazySchema_Late {
        @Doc({ description: 'x' }) a!: string;
      }
      Dto(uniqueName('LazySchema_Late'))(LazySchema_Late);
      class LazySchema_LateHolder {
        @Nested(() => LazySchema_Late) one!: LazySchema_Late;
      }
      Dto(uniqueName('LazySchema_LateHolder'))(LazySchema_LateHolder);
      expect(() => safeParseDto(LazySchema_LateHolder, { one: { a: 'x' } })).toThrow(
        "nest-zod-kit: 'LazySchema_Late.a' has no type decorator (@Str, @Int, @Nested, @Field, …).",
      );
      // The type decorator arrives later (as a module evaluated later would add it).
      Str({ max: 5 })(LazySchema_Late.prototype, 'a');
      expect(ownField(LazySchema_Late, 'a').buildBy).toBe('Str');
      expect(safeParseDto(LazySchema_LateHolder, { one: { a: 'x' } })).toStrictEqual({
        success: true,
        data: { one: { a: 'x' } },
      });
    });
  });
});
