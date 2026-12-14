/**
 * Contract of src/core/standard-schema-internals.ts: the Standard Schema property (`~standard`) of
 * zod schemas, and the Standard Schemas the package builds. A zod release that changes them fails here.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  documentedJsonSchema,
  replaceJsonSchema,
  schemaIdOf,
  standardJsonSchema,
  standardSchema,
  standardValidate,
  withJsonSchema,
} from '../../src/core/standard-schema-internals.js';

const str = z.string();

describe('standard-schema-internals', () => {
  describe('accepts', () => {
    it('standardValidate runs ~standard.validate of zod and of any Standard Schema', () => {
      expect(standardValidate(str, 'a')).toEqual({ value: 'a' });
      expect(standardValidate({ '~standard': { validate: (value: unknown) => ({ value: [value] }) } }, 1)).toEqual({
        value: [1],
      });
    });

    it.each<['input' | 'output', string[] | undefined]>([
      ['input', undefined],
      ['output', ['a']],
    ])('standardJsonSchema(z.object({ a: default }), %s) → required %j', (io, required) => {
      const json = standardJsonSchema(z.object({ a: str.default('x') }), io, { target: 'draft-2020-12' });
      expect(json.properties).toEqual({ a: { default: 'x', type: 'string' } });
      expect(json.required).toEqual(required);
    });

    it('standardSchema builds a Standard Schema (version 1, vendor nest-zod-kit) from its parts', () => {
      const validate = (value: unknown): { value: unknown } => ({ value });
      const jsonSchema = { input: () => ({ a: 1 }), output: () => ({ b: 2 }) };
      expect(standardSchema({ validate, jsonSchema })).toStrictEqual({
        '~standard': { version: 1, vendor: 'nest-zod-kit', validate, jsonSchema },
      });
    });
  });

  describe('accepts: documenting', () => {
    const converter = { input: () => ({ mine: 'in' }), output: () => ({ mine: 'out' }) };

    it('standardJsonSchema passes libraryOptions on to zod (zod 4.6.6+)', () => {
      expect(() => standardJsonSchema(z.date(), 'input', { target: 'openapi-3.0' })).toThrow(
        'Date cannot be represented',
      );
      expect(
        standardJsonSchema(z.date(), 'input', { target: 'openapi-3.0', libraryOptions: { unrepresentable: 'any' } }),
      ).toStrictEqual({});
    });

    it('replaceJsonSchema swaps the converters and keeps validation', () => {
      const schema = z.object({ a: z.string() });
      replaceJsonSchema(schema, converter);
      expect(standardJsonSchema(schema, 'input', { target: 'openapi-3.0' })).toStrictEqual({ mine: 'in' });
      expect(standardJsonSchema(schema, 'output', { target: 'openapi-3.0' })).toStrictEqual({ mine: 'out' });
      expect(standardValidate(schema, { a: 'x' })).toStrictEqual({ value: { a: 'x' } });
      expect(schema.safeParse({ a: 1 }).success).toBe(false);
    });

    it("withJsonSchema returns a copy with the converters; the original keeps zod's", () => {
      const original = z.object({ a: z.string() });
      const copy = withJsonSchema(original, converter);
      expect(copy).not.toBe(original);
      expect(standardJsonSchema(copy, 'input', { target: 'openapi-3.0' })).toStrictEqual({ mine: 'in' });
      expect(standardJsonSchema(original, 'input', { target: 'openapi-3.0' })).toMatchObject({ type: 'object' });
      expect(standardValidate(copy, { a: 'x' })).toStrictEqual({ value: { a: 'x' } });
      expect(copy.safeParse({ a: 1 }).success).toBe(false);
    });

    it('schemaIdOf reads meta({ id })', () => {
      expect(schemaIdOf(z.string().meta({ id: 'StdInternals_Id' }))).toBe('StdInternals_Id');
    });

    it.each<[string, z.ZodType, 'input' | 'output', unknown]>([
      ['a date, output', z.date(), 'output', { type: 'string', format: 'date-time' }],
      ['a coerced date, input', z.coerce.date(), 'input', { type: 'string', format: 'date-time' }],
      ['a bigint, output', z.bigint(), 'output', { type: 'integer', format: 'int64' }],
      ['z.int64(), output', z.int64(), 'output', { type: 'integer', format: 'int64' }],
      ['a coerced bigint, input', z.coerce.bigint(), 'input', { type: 'integer', format: 'int64' }],
      ['a date, input (JSON cannot send one)', z.date(), 'input', {}],
      ['a bigint, input', z.bigint(), 'input', {}],
      ['a transform, output', z.string().transform((value) => value.length), 'output', {}],
      ['a map', z.map(z.string(), z.number()), 'input', {}],
      ['a set', z.set(z.string()), 'output', {}],
      ['z.nan()', z.nan(), 'input', {}],
      ['z.symbol()', z.symbol(), 'input', {}],
      ['z.custom()', z.custom(() => true), 'input', {}],
      ['z.undefined()', z.undefined(), 'output', {}],
    ])('documentedJsonSchema: %s → %j (never throws)', (_label, schema, io, expected) => {
      expect(documentedJsonSchema(schema, io, { target: 'openapi-3.0' })).toStrictEqual(expected);
    });

    it('documentedJsonSchema shows every schema with its JSON Schema to visit', () => {
      const seen: unknown[] = [];
      documentedJsonSchema(z.object({ d: z.date() }), 'output', {
        target: 'draft-2020-12',
        visit: (_schema, json) => seen.push(json),
      });
      expect(seen).toContainEqual({ type: 'string', format: 'date-time' });
    });

    it('documentedJsonSchema reads zod itself, not a replaced converter', () => {
      const schema = z.string();
      replaceJsonSchema(schema, converter);
      expect(documentedJsonSchema(schema, 'input', { target: 'openapi-3.0' })).toStrictEqual({ type: 'string' });
    });
  });

  describe('rejects', () => {
    it('standardValidate reports zod issues as Standard Schema issues', () => {
      expect(standardValidate(str, 1)).toEqual({
        issues: [expect.objectContaining({ code: 'invalid_type', expected: 'string', path: [] })],
      });
    });
  });

  describe('edge cases', () => {
    it.each([
      ['no meta', z.string()],
      ['meta without id', z.string().meta({ description: 'x' })],
    ])('schemaIdOf: %s → undefined', (_label, schema) => {
      expect(schemaIdOf(schema)).toBeUndefined();
    });

    it.each(['draft-2020-12', 'draft-07', 'openapi-3.0'])('standardJsonSchema accepts the %s target', (target) => {
      expect(standardJsonSchema(str, 'input', { target })).toMatchObject({ type: 'string' });
    });
  });
});
