import { describe, expect, it } from 'vitest';
import { z } from '../../src/core/index.js';
import { documentedArgSchema, originalArgSchema } from '../../src/nest/arg-schema.js';
import { docSourceOf } from '../../src/nest/openapi-schema.js';
import { uniqueName } from '../core/helpers.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- walking a JSON Schema
type Json = Record<string, any>;

/** The Standard JSON Schema converters of a schema. */
function convertersOf(schema: unknown): Record<'input' | 'output', (options: { target: string }) => Json> {
  return (schema as { '~standard': { jsonSchema: Record<'input' | 'output', (options: { target: string }) => Json> } })[
    '~standard'
  ].jsonSchema;
}

describe('documentedArgSchema', () => {
  describe('accepts', () => {
    it('a copy that validates like the original and is documented strict (regression: documented as written)', () => {
      const id = uniqueName('OpenApiSchema_Arg');
      const original = z.object({ x: z.string(), at: z.date() }).meta({ id });
      const copy = documentedArgSchema(original, '@Body() of C.m');
      expect(copy).not.toBe(original);
      expect(documentedArgSchema(original, 'another')).toBe(copy);
      expect(originalArgSchema(copy)).toBe(original);
      expect(copy.safeParse({ x: 'a', at: new Date(0) }).success).toBe(true);
      const converter = convertersOf(copy);
      expect(converter.input({ target: 'openapi-3.0' })).toStrictEqual({
        $ref: `#/definitions/${id}`,
        definitions: {
          [id]: {
            type: 'object',
            properties: { x: { type: 'string' }, at: {} },
            required: ['x', 'at'],
            additionalProperties: false,
          },
        },
      });
    });

    it("its doc source is the adapted schema (strict, as the request checks it), built once, with the argument's origin", () => {
      const original = z.object({ x: z.string() });
      const source = docSourceOf(documentedArgSchema(original, '@Body() of C.source'));
      expect(source?.origin).toBe('@Body() of C.source');
      const adapted = source?.schema('input');
      expect(adapted).not.toBe(original);
      expect(source?.schema('output')).toBe(adapted);
      expect(adapted?.safeParse({ x: 'a' }).success).toBe(true);
      expect(adapted?.safeParse({ x: 'a', extra: 1 }).success).toBe(false);
      expect(original.safeParse({ x: 'a', extra: 1 }).success).toBe(true);
    });

    it('an id-less recursive root is moved into a named definition', () => {
      const tree = (() => {
        const schema: z.ZodType = z.object({
          get kids() {
            return z.array(schema);
          },
        });
        return schema;
      })();
      const copy = documentedArgSchema(tree, '@Body() of C.tree');
      const json = convertersOf(copy).input({ target: 'openapi-3.0' });
      const [name] = Object.keys(json.definitions as Json);
      expect(name).toMatch(/^Recursive_[0-9a-f]{12}$/);
      expect(JSON.stringify(json)).not.toContain('"$ref":"#"');
    });
  });

  describe('rejects', () => {
    it('a schema that cannot be adapted or documented → an error naming the argument', () => {
      const broken = z.object({
        a: z.lazy((): z.ZodString => {
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- the case under test: a thrown string
          throw 'boom';
        }),
      });
      const copy = documentedArgSchema(broken, '@Body() (index 0, typed Object) of C.broken');
      const converter = convertersOf(copy);
      expect(() => converter.input({ target: 'openapi-3.0' })).toThrow(
        'nest-zod-kit: the request schema of @Body() (index 0, typed Object) of C.broken cannot be documented: boom',
      );
    });
  });

  describe('edge cases', () => {
    it.each([
      ['a schema that is no copy', z.string()],
      ['null', null],
      ['a number', 1],
    ])('originalArgSchema(%s) → itself', (_label, value) => {
      expect(originalArgSchema(value)).toBe(value);
    });
  });
});
