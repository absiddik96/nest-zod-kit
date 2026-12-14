import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { Dto, schemaOf, Str, z } from '../../src/core/index.js';
import { toParseResult } from '../../src/core/parse-result.js';

@Dto('ParseResult_Person')
class ParseResult_Person {
  @Str({ max: 3, error: 'BAD_NAME' }) name!: string;
}

const schema = z.strictObject({
  name: z
    .string()
    .max(3)
    .regex(/^[a-z]+$/),
});
const parse = (input: unknown) => schema.safeParse(input, { reportInput: true });

describe('toParseResult', () => {
  describe('accepts', () => {
    it('a success → the parsed data', () => {
      expect(toParseResult(parse({ name: 'ada' }), {})).toEqual({ success: true, data: { name: 'ada' } });
    });
  });

  describe('rejects', () => {
    it.each<[string, Parameters<typeof toParseResult>[1], unknown[]]>([
      [
        "errors: 'all'",
        { errors: 'all' },
        [
          { field: 'name', code: 'TOO_LONG', params: { max: 3 } },
          { field: 'name', code: 'INVALID_FORMAT' },
        ],
      ],
      ["errors: 'first'", { errors: 'first' }, [{ field: 'name', code: 'TOO_LONG', params: { max: 3 } }]],
    ])('a failure with %s → its details', (_title, options, details) => {
      expect(toParseResult(parse({ name: 'LONG' }), options)).toEqual({ success: false, details });
    });

    it("a DTO schema's failure: the field code the schema applied while parsing", () => {
      const result = schemaOf(ParseResult_Person).safeParse({ name: 'LONG' }, { reportInput: true });
      expect(toParseResult(result, { errors: 'first' })).toEqual({
        success: false,
        details: [{ field: 'name', code: 'BAD_NAME', params: { max: 3 } }],
      });
    });
  });

  describe('edge cases', () => {
    it.each<[string, unknown, unknown[]]>([
      ['a missing key', {}, [{ field: 'name', code: 'REQUIRED' }]],
      ['null', null, [{ field: null, code: 'REQUIRED' }]],
      ['an unknown key', { name: 'ada', __proto__x: 1 }, [{ field: '__proto__x', code: 'UNKNOWN_FIELD' }]],
    ])('%s', (_title, input, details) => {
      expect(toParseResult(parse(input), { errors: 'all' })).toEqual({ success: false, details });
    });
  });
});
