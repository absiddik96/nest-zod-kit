import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import {
  ArrayOf,
  Check,
  customField,
  Default,
  describeIssues,
  Dto,
  ErrorCode,
  Field,
  type IssueDetail,
  Nested,
  oneOf,
  Optional,
  RequiredIf,
  schemaOf,
  Str,
  toIssueDetails,
  type ToDetailsOptions,
  z,
} from '../../src/core/index.js';
import { describeIssue, firstPerField } from '../../src/core/errors.js';
import { fail, ok, uniqueName } from './helpers.js';

/** The details of `{ v: input }` parsed against `{ v: schema }` (every issue). */
function detailsOf(schema: z.ZodType, input: unknown, options: ToDetailsOptions = { errors: 'all' }): IssueDetail[] {
  const result = z.object({ v: schema }).safeParse({ v: input }, { reportInput: true });
  if (result.success) throw new Error('expected failure');
  return toIssueDetails(result.error.issues, options);
}

describe('toIssueDetails', () => {
  describe('required values', () => {
    @Dto('Err_RequiredChild')
    class Err_RequiredChild {
      @Str({ max: 3 }) label!: string;
    }

    @Dto('Err_Required')
    class Err_Required {
      @Str({ max: 5 }) text!: string;
      @Field(z.int()) count!: number;
      @Field(z.enum(['x', 'y'])) choice!: 'x' | 'y';
      @Field(z.literal('lit')) lit!: 'lit';
      @Nested(() => Err_RequiredChild) child!: Err_RequiredChild;
    }

    const valid = { text: 'a', count: 1, choice: 'x', lit: 'lit', child: { label: 'a' } };

    it('accepts a complete input', () => {
      expect(ok(Err_Required, valid)).toEqual(valid);
    });

    it.each<[string, unknown]>([
      ['missing', undefined],
      ['null', null],
      ['""', ''],
      ['"   "', '   '],
    ])('rejects %s as REQUIRED on every kind of field, never as a type error', (_title, value) => {
      const input = value === undefined ? {} : Object.fromEntries(Object.keys(valid).map((key) => [key, value]));
      expect(fail(Err_Required, input)).toEqual([
        { field: 'text', code: ErrorCode.REQUIRED },
        { field: 'count', code: ErrorCode.REQUIRED },
        { field: 'choice', code: ErrorCode.REQUIRED },
        { field: 'lit', code: ErrorCode.REQUIRED },
        { field: 'child', code: ErrorCode.REQUIRED },
      ]);
    });
  });

  describe('root-level issues (field null)', () => {
    @Dto('Err_Root')
    @Check((r: Err_Root) => r.a !== 'x', { error: 'ROOT_RULE' })
    class Err_Root {
      @Str({ max: 3 }) a!: string;
    }

    it.each<[string, unknown, IssueDetail[]]>([
      ['a string body', 'text', [{ field: null, code: ErrorCode.INVALID_TYPE, params: { expected: 'object' } }]],
      ['a number body', 1, [{ field: null, code: ErrorCode.INVALID_TYPE, params: { expected: 'object' } }]],
      ['an array body', [], [{ field: null, code: ErrorCode.INVALID_TYPE, params: { expected: 'object' } }]],
      ['a null body', null, [{ field: null, code: ErrorCode.REQUIRED }]],
      ['an undefined body', undefined, [{ field: null, code: ErrorCode.REQUIRED }]],
      ['a @Check without path', { a: 'x' }, [{ field: null, code: 'ROOT_RULE' }]],
    ])('%s', (_title, input, expected) => {
      expect(fail(Err_Root, input)).toEqual(expected);
    });
  });

  describe('errors mode', () => {
    @Dto('Err_Modes')
    @Check((m: Err_Modes) => m.n !== 1, { error: 'FIRST_ROOT' })
    @Check((m: Err_Modes) => m.n !== 1, { error: 'SECOND_ROOT' })
    class Err_Modes {
      @Str({ min: 5, max: 10 }, (s) => s.regex(/^[a-z]+$/)) word!: string;
      @Field(z.int()) n!: number;
    }

    it("'first' keeps one detail per field, the first one", () => {
      expect(fail(Err_Modes, { word: 'AB', n: 'x' }, 'first')).toEqual([
        { field: 'word', code: ErrorCode.TOO_SHORT, params: { min: 5 } },
        { field: 'n', code: ErrorCode.INVALID_TYPE, params: { expected: 'number' } },
      ]);
    });

    it("'all' keeps every detail", () => {
      expect(fail(Err_Modes, { word: 'AB', n: 'x' })).toEqual([
        { field: 'word', code: ErrorCode.TOO_SHORT, params: { min: 5 } },
        { field: 'word', code: ErrorCode.INVALID_FORMAT },
        { field: 'n', code: ErrorCode.INVALID_TYPE, params: { expected: 'number' } },
      ]);
    });

    it("'first' also keeps a single root detail", () => {
      // @Check issues are reported in source order: the upper decorator first.
      expect(fail(Err_Modes, { word: 'abcde', n: 1 })).toEqual([
        { field: null, code: 'FIRST_ROOT' },
        { field: null, code: 'SECOND_ROOT' },
      ]);
      expect(fail(Err_Modes, { word: 'abcde', n: 1 }, 'first')).toEqual([{ field: null, code: 'FIRST_ROOT' }]);
    });

    it.each<[string, z.ZodType]>([
      ['a union of literals', z.union([z.literal('a'), z.literal('b')])],
      ['an enum', z.enum(['a', 'b'])],
    ])('toIssueDetails without reportInput, given the input: %s that got nothing is REQUIRED', (_title, schema) => {
      const object = z.object({ v: schema });
      for (const input of [{}, { v: null }, { v: '  ' }]) {
        const issues = object.safeParse(input).error?.issues ?? [];
        expect(toIssueDetails(issues, { input })).toStrictEqual([{ field: 'v', code: ErrorCode.REQUIRED }]);
      }
    });

    it('toIssueDetails without reportInput: a wrong value keeps its code; without input nothing is known', () => {
      const object = z.object({ v: z.union([z.literal('a'), z.literal('b')]) });
      const wrong = object.safeParse({ v: 'c' }).error?.issues ?? [];
      expect(toIssueDetails(wrong, { input: { v: 'c' } })).toStrictEqual([
        { field: 'v', code: ErrorCode.INVALID_TYPE, params: { expected: 'union' } },
      ]);
      const missing = object.safeParse({}).error?.issues ?? [];
      expect(toIssueDetails(missing)).toStrictEqual([
        { field: 'v', code: ErrorCode.INVALID_TYPE, params: { expected: 'union' } },
      ]);
    });

    it("toIssueDetails defaults to 'first'", () => {
      const result = schemaOf(Err_Modes).safeParse({ word: 'AB', n: 2 }, { reportInput: true });
      if (result.success) throw new Error('expected failure');
      expect(toIssueDetails(result.error.issues)).toEqual([
        { field: 'word', code: ErrorCode.TOO_SHORT, params: { min: 5 } },
      ]);
      expect(toIssueDetails(result.error.issues, { errors: 'all' })).toEqual([
        { field: 'word', code: ErrorCode.TOO_SHORT, params: { min: 5 } },
        { field: 'word', code: ErrorCode.INVALID_FORMAT },
      ]);
    });
  });

  describe('field-level error override', () => {
    @Dto('Err_OverrideChild')
    class Err_OverrideChild {
      @Str({ max: 3 }) code!: string;
      @Optional() @Str({ max: 3, error: 'CHILD_OWN' }) own?: string | null;
    }

    @Dto('Err_Override')
    class Err_Override {
      @Str({ min: 3, max: 5, error: 'INVALID_USERNAME' }) username!: string;
      @Optional() @Field(z.string().regex(/^0/, { error: 'STARTS_WITH_ZERO' }), { error: 'INVALID_PHONE' }) phone?:
        string | null;
      @ArrayOf(Str({ max: 3 }), { max: 2, error: 'BAD_TAGS' }) tags!: string[];
      @Optional() @ArrayOf(Str({ max: 3, error: 'BAD_ITEM' }), { max: 2 }) items?: string[] | null;
      @Optional() @Nested(() => Err_OverrideChild, { error: 'BAD_CHILD' }) child?: Err_OverrideChild | null;
      @Optional() @ArrayOf(() => Err_OverrideChild, { max: 2, error: 'BAD_CHILDREN' }) children?:
        Err_OverrideChild[] | null;
    }

    const valid = { username: 'abc', tags: [] };

    describe('accepts', () => {
      it('a valid input is not affected', () => {
        expect(ok(Err_Override, valid)).toEqual(valid);
      });
    });

    describe("rejects: the field's own code replaces the issue code", () => {
      it.each<[string, Record<string, unknown>, IssueDetail[]]>([
        [
          'too long, params kept',
          { ...valid, username: 'abcdefg' },
          [{ field: 'username', code: 'INVALID_USERNAME', params: { max: 5 } }],
        ],
        [
          'wrong type, params kept',
          { ...valid, username: 12 },
          [{ field: 'username', code: 'INVALID_USERNAME', params: { expected: 'string' } }],
        ],
        [
          'wins over a code written as a zod message',
          { ...valid, phone: '1' },
          [{ field: 'phone', code: 'INVALID_PHONE' }],
        ],
        [
          'the array itself',
          { ...valid, tags: ['a', 'b', 'c'] },
          [{ field: 'tags', code: 'BAD_TAGS', params: { max: 2 } }],
        ],
        [
          'the array is not an array',
          { ...valid, tags: 'x' },
          [{ field: 'tags', code: 'BAD_TAGS', params: { expected: 'array' } }],
        ],
        ['an array item', { ...valid, tags: ['abcd'] }, [{ field: 'tags.0', code: 'BAD_TAGS', params: { max: 3 } }]],
        [
          "an item decorator's own error, on its items",
          { ...valid, items: ['abcd'] },
          [{ field: 'items.0', code: 'BAD_ITEM', params: { max: 3 } }],
        ],
        [
          "the array's own error on the array itself, even with item errors",
          { ...valid, items: ['a', 'b', 'c'] },
          [{ field: 'items', code: ErrorCode.TOO_MANY, params: { max: 2 } }],
        ],
        [
          'the nested object itself',
          { ...valid, child: 'x' },
          [{ field: 'child', code: 'BAD_CHILD', params: { expected: 'object' } }],
        ],
        [
          'an array-of-DTO item itself',
          { ...valid, children: ['x'] },
          [{ field: 'children.0', code: 'BAD_CHILDREN', params: { expected: 'object' } }],
        ],
        [
          "a nested field's own code",
          { ...valid, child: { code: 'a', own: 'abcd' } },
          [{ field: 'child.own', code: 'CHILD_OWN', params: { max: 3 } }],
        ],
        [
          "a field's own code inside array-of-DTO items",
          { ...valid, children: [{ code: 'a', own: 'abcd' }] },
          [{ field: 'children.0.own', code: 'CHILD_OWN', params: { max: 3 } }],
        ],
      ])('%s', (_title, input, expected) => {
        expect(fail(Err_Override, input)).toEqual(expected);
      });

      @Dto('Err_UniqueOverride')
      class Err_UniqueOverride {
        @ArrayOf(Str({ max: 3 }), { max: 5, unique: true, error: 'DUP_TAG' }) tags!: string[];
      }

      it('NOT_UNIQUE of the array items', () => {
        expect(fail(Err_UniqueOverride, { tags: ['a', 'a'] })).toStrictEqual([{ field: 'tags.1', code: 'DUP_TAG' }]);
      });
    });

    describe("NOT_UNIQUE: only the list's own error replaces it", () => {
      @Dto('Err_UniqueChild')
      class Err_UniqueChild {
        @Str({ max: 3, error: 'BAD_CODE' }) code!: string;
      }

      @Dto('Err_UniqueItems')
      class Err_UniqueItems {
        @Optional() @ArrayOf(Str({ max: 3, error: 'BAD_TAG' }), { max: 5, unique: true }) tags?: string[] | null;
        @Optional() @ArrayOf(() => Err_UniqueChild, { max: 5, uniqueBy: 'code' }) children?: Err_UniqueChild[] | null;
        @Optional() @ArrayOf(() => Err_UniqueChild, { max: 5, uniqueBy: 'code', error: 'DUP_CHILD' }) named?:
          Err_UniqueChild[] | null;
        @Optional() @ArrayOf(ArrayOf(Str({ max: 3, error: 'BAD_CELL' }), { max: 3, unique: true }), { max: 3 }) grid?:
          string[][] | null;
      }

      it.each<[string, Record<string, unknown>, IssueDetail[]]>([
        [
          "an item's own error does not replace it",
          { tags: ['a', 'a'] },
          [{ field: 'tags.1', code: ErrorCode.NOT_UNIQUE }],
        ],
        [
          "uniqueBy: the key field's own error does not replace it",
          { children: [{ code: 'a' }, { code: 'a' }] },
          [{ field: 'children.1.code', code: ErrorCode.NOT_UNIQUE }],
        ],
        [
          "uniqueBy: the list's own error replaces it",
          { named: [{ code: 'a' }, { code: 'a' }] },
          [{ field: 'named.1.code', code: 'DUP_CHILD' }],
        ],
        [
          "an inner list's items keep NOT_UNIQUE",
          { grid: [['a', 'a']] },
          [{ field: 'grid.0.1', code: ErrorCode.NOT_UNIQUE }],
        ],
      ])('%s', (_title, input, expected) => {
        expect(fail(Err_UniqueItems, input)).toStrictEqual(expected);
      });

      it('a NOT_UNIQUE that is not on an item is replaced by the field it is on', () => {
        @Dto(uniqueName('Err_UniqueField'))
        class Err_UniqueField {
          @Field(z.string().refine(() => false, { error: ErrorCode.NOT_UNIQUE }), { error: 'TAKEN' }) name!: string;
        }
        expect(fail(Err_UniqueField, { name: 'a' })).toStrictEqual([{ field: 'name', code: 'TAKEN' }]);
      });

      it('a NOT_UNIQUE raised as a message on a field that is no list is replaced by that field', () => {
        @Dto(uniqueName('Err_UniqueMessage'))
        class Err_UniqueMessage {
          @Field(
            z.string().superRefine((_value, ctx) => {
              ctx.addIssue({ code: 'custom', message: ErrorCode.NOT_UNIQUE });
            }),
            { error: 'TAKEN' },
          )
          name!: string;
        }
        expect(fail(Err_UniqueMessage, { name: 'a' })).toStrictEqual([{ field: 'name', code: 'TAKEN' }]);
      });

      it("the item's own error still replaces the item's other codes", () => {
        expect(fail(Err_UniqueItems, { tags: ['abcd'] })).toStrictEqual([
          { field: 'tags.0', code: 'BAD_TAG', params: { max: 3 } },
        ]);
      });
    });

    describe('edge cases: the code is kept', () => {
      it.each<[string, Record<string, unknown>, IssueDetail[]]>([
        ['REQUIRED (missing)', { tags: [] }, [{ field: 'username', code: ErrorCode.REQUIRED }]],
        ['REQUIRED (blank)', { username: '  ', tags: [] }, [{ field: 'username', code: ErrorCode.REQUIRED }]],
        ['REQUIRED (blank array item)', { ...valid, tags: ['  '] }, [{ field: 'tags.0', code: ErrorCode.REQUIRED }]],
        [
          'the children of an overridden nested object',
          { ...valid, child: { code: 'abcd' } },
          [{ field: 'child.code', code: ErrorCode.TOO_LONG, params: { max: 3 } }],
        ],
        [
          'the fields of overridden array-of-DTO items',
          { ...valid, children: [{ code: 'abcd' }] },
          [{ field: 'children.0.code', code: ErrorCode.TOO_LONG, params: { max: 3 } }],
        ],
        [
          'UNKNOWN_FIELD inside an overridden nested object',
          { ...valid, child: { code: 'a', extra: 1 } },
          [{ field: 'child.extra', code: ErrorCode.UNKNOWN_FIELD }],
        ],
        ['UNKNOWN_FIELD at the root', { ...valid, extra: 1 }, [{ field: 'extra', code: ErrorCode.UNKNOWN_FIELD }]],
      ])('%s', (_title, input, expected) => {
        expect(fail(Err_Override, input)).toEqual(expected);
      });

      // A @Check's code describes the object, so the field's own `error` must not replace it.
      @Dto('Err_CheckOverride')
      @Check((r: Err_CheckOverride) => r.max >= r.min, { error: 'SALARY_RANGE', path: ['max'] })
      class Err_CheckOverride {
        @Field(z.int()) min!: number;
        @Field(z.int(), { error: 'INVALID_SALARY' }) max!: number;
      }

      @Dto('Err_CheckOverrideParent')
      class Err_CheckOverrideParent {
        @Nested(() => Err_CheckOverride) range!: Err_CheckOverride;
      }

      it("a @Check's code on that field", () => {
        expect(fail(Err_CheckOverride, { min: 5, max: 1 })).toEqual([{ field: 'max', code: 'SALARY_RANGE' }]);
        expect(fail(Err_CheckOverride, { min: 5, max: 'x' })).toEqual([
          { field: 'max', code: 'INVALID_SALARY', params: { expected: 'number' } },
        ]);
      });

      it("a nested DTO's @Check code on its field", () => {
        expect(fail(Err_CheckOverrideParent, { range: { min: 5, max: 1 } })).toEqual([
          { field: 'range.max', code: 'SALARY_RANGE' },
        ]);
      });

      it('the schema applies the field error while parsing: toIssueDetails needs nothing more', () => {
        const result = schemaOf(Err_Override).safeParse({ ...valid, username: 'abcdefg' }, { reportInput: true });
        if (result.success) throw new Error('expected failure');
        expect(result.error.issues.map((item) => item.message)).toEqual(['INVALID_USERNAME']);
        expect(toIssueDetails(result.error.issues)).toEqual([
          { field: 'username', code: 'INVALID_USERNAME', params: { max: 5 } },
        ]);
        // @ts-expect-error toIssueDetails takes no dto any more: the schema stamps the codes itself.
        expect(toIssueDetails(result.error.issues, { dto: Err_Override })).toEqual(toIssueDetails(result.error.issues));
      });

      it('every parse of the cached schema applies it (zod replaces its parse after the first one)', () => {
        const schema = schemaOf(Err_Override);
        for (let parse = 0; parse < 3; parse += 1) {
          const result = schema.safeParse({ ...valid, username: 'abcdefg' });
          expect(result.error?.issues.map((item) => item.message)).toEqual(['INVALID_USERNAME']);
        }
      });

      it('an async parse applies it too', async () => {
        const result = await schemaOf(Err_Override).safeParseAsync({ ...valid, username: 'abcdefg' });
        expect(result.error?.issues.map((item) => item.message)).toEqual(['INVALID_USERNAME']);
      });
    });
  });

  describe('unknown keys', () => {
    @Dto('Err_DeepChild')
    class Err_DeepChild {
      @Str({ max: 3 }) label!: string;
    }

    @Dto('Err_Deep')
    class Err_Deep {
      @Nested(() => Err_DeepChild) one!: Err_DeepChild;
      @ArrayOf(() => Err_DeepChild, { max: 3 }) many!: Err_DeepChild[];
    }

    it('accepts declared keys only', () => {
      expect(ok(Err_Deep, { one: { label: 'a' }, many: [] })).toEqual({ one: { label: 'a' }, many: [] });
    });

    it('rejects them at every level, one detail per key', () => {
      expect(
        fail(Err_Deep, { one: { label: 'a', x: 1, y: 2 }, many: [{ label: 'a' }, { label: 'b', z: 3 }], top: true }),
      ).toEqual([
        { field: 'one.x', code: ErrorCode.UNKNOWN_FIELD },
        { field: 'one.y', code: ErrorCode.UNKNOWN_FIELD },
        { field: 'many.1.z', code: ErrorCode.UNKNOWN_FIELD },
        { field: 'top', code: ErrorCode.UNKNOWN_FIELD },
      ]);
    });

    it.each(['__proto__', 'constructor', 'toString'])('edge case: the prototype key %s is unknown', (key) => {
      const input = JSON.parse(`{"one":{"label":"a"},"many":[],"${key}":1}`) as unknown;
      expect(fail(Err_Deep, input)).toEqual([{ field: key, code: ErrorCode.UNKNOWN_FIELD }]);
    });
  });

  describe('discriminated unions (oneOf)', () => {
    @Dto('Err_Text')
    class Err_Text {
      @Field(z.literal('text')) type!: 'text';
      @Str({ max: 3 }) body!: string;
    }

    @Dto('Err_List')
    class Err_List {
      @Field(z.literal('list')) type!: 'list';
      @ArrayOf(Str({ max: 3 }), { max: 2 }) items!: string[];
    }

    @Dto('Err_Doc')
    class Err_Doc {
      @ArrayOf(oneOf('type', [Err_Text, Err_List]), { max: 5 }) sections!: (Err_Text | Err_List)[];
      @Optional() @Field(oneOf('type', [Err_Text, Err_List])) main?: Err_Text | Err_List | null;
    }

    it('accepts each variant', () => {
      const input = {
        sections: [
          { type: 'text', body: 'a' },
          { type: 'list', items: ['b'] },
        ],
        main: null,
      };
      expect(ok(Err_Doc, input)).toEqual(input);
    });

    describe('rejects', () => {
      const options = { options: ['text', 'list'] };

      it.each<[string, unknown, IssueDetail[]]>([
        [
          'a wrong discriminator: one INVALID_OPTION on the key, with the options',
          { type: 'video', body: 'x' },
          [{ field: 'sections.0.type', code: ErrorCode.INVALID_OPTION, params: options }],
        ],
        [
          'a discriminator of the wrong type',
          { type: 1 },
          [{ field: 'sections.0.type', code: ErrorCode.INVALID_OPTION, params: options }],
        ],
        ['a missing discriminator', { body: 'x' }, [{ field: 'sections.0.type', code: ErrorCode.REQUIRED }]],
        ['a null discriminator', { type: null }, [{ field: 'sections.0.type', code: ErrorCode.REQUIRED }]],
        [
          'a non-object item',
          'x',
          [{ field: 'sections.0', code: ErrorCode.INVALID_TYPE, params: { expected: 'object' } }],
        ],
      ])('%s', (_title, section, expected) => {
        expect(fail(Err_Doc, { sections: [section] })).toEqual(expected);
      });

      it('a matched variant reports its own fields', () => {
        expect(
          fail(Err_Doc, {
            sections: [
              { type: 'text', body: 'long' },
              { type: 'list', items: ['a', 'b', 'c'], x: 1 },
            ],
          }),
        ).toEqual([
          { field: 'sections.0.body', code: ErrorCode.TOO_LONG, params: { max: 3 } },
          { field: 'sections.1.items', code: ErrorCode.TOO_MANY, params: { max: 2 } },
          { field: 'sections.1.x', code: ErrorCode.UNKNOWN_FIELD },
        ]);
      });

      it('a oneOf field (not in an array)', () => {
        expect(fail(Err_Doc, { sections: [], main: { type: 'nope' } })).toEqual([
          { field: 'main.type', code: ErrorCode.INVALID_OPTION, params: options },
        ]);
      });
    });

    describe('edge cases', () => {
      it.each<[string, unknown]>([
        ['""', ''],
        ['a space', ' '],
        ['tabs and newlines', '\t\n'],
        ['a no-break space', '\u00A0'],
      ])('a blank discriminator (%s) is REQUIRED, like a missing one', (_title, type) => {
        expect(fail(Err_Doc, { sections: [{ type, body: 'x' }] })).toEqual([
          { field: 'sections.0.type', code: ErrorCode.REQUIRED },
        ]);
      });

      it('a discriminator with surrounding spaces is not trimmed: INVALID_OPTION', () => {
        expect(fail(Err_Doc, { sections: [{ type: ' text ', body: 'x' }] })).toEqual([
          { field: 'sections.0.type', code: ErrorCode.INVALID_OPTION, params: { options: ['text', 'list'] } },
        ]);
      });

      it('a blank discriminator of a oneOf field (not in an array) is REQUIRED', () => {
        expect(fail(Err_Doc, { sections: [], main: { type: '  ' } })).toEqual([
          { field: 'main.type', code: ErrorCode.REQUIRED },
        ]);
      });
    });
  });

  describe('@Check and @RequiredIf codes', () => {
    @Dto('Err_Point')
    @Check((p: Err_Point) => p.y >= p.x, { error: 'Y_BEFORE_X', path: ['y'], params: { gap: 0 } })
    @Check((p: Err_Point) => p.x !== 13, { error: 'UNLUCKY' })
    class Err_Point {
      @Field(z.int()) x!: number;
      @Field(z.int()) y!: number;
    }

    @Dto('Err_Plan')
    class Err_Plan {
      @Field(z.enum(['free', 'paid'])) kind!: 'free' | 'paid';
      @RequiredIf((o: Err_Plan) => o.kind === 'paid') @Field(z.int().min(1)) price?: number | null;
      @Default(1) @Field(z.int()) seats!: number;
      @Optional() @Nested(() => Err_Point) point?: Err_Point | null;
    }

    it.each<[string, unknown, IssueDetail[]]>([
      ['a check with path and params', { x: 5, y: 1 }, [{ field: 'y', code: 'Y_BEFORE_X', params: { gap: 0 } }]],
      ['a check without path', { x: 13, y: 14 }, [{ field: null, code: 'UNLUCKY' }]],
    ])('%s', (_title, input, expected) => {
      expect(fail(Err_Point, input)).toEqual(expected);
    });

    it('a check in a nested DTO: the path is prefixed', () => {
      expect(fail(Err_Plan, { kind: 'free', point: { x: 13, y: 1 } })).toEqual([
        { field: 'point.y', code: 'Y_BEFORE_X', params: { gap: 0 } },
        { field: 'point', code: 'UNLUCKY' },
      ]);
    });

    it.each<[string, Record<string, unknown>, IssueDetail[]]>([
      ['missing', { kind: 'paid' }, [{ field: 'price', code: ErrorCode.REQUIRED }]],
      ['blank', { kind: 'paid', price: '' }, [{ field: 'price', code: ErrorCode.REQUIRED }]],
      ['invalid', { kind: 'paid', price: 0 }, [{ field: 'price', code: ErrorCode.TOO_SMALL, params: { min: 1 } }]],
      [
        'with other field errors',
        { kind: 'paid', seats: 'x' },
        [
          { field: 'seats', code: ErrorCode.INVALID_TYPE, params: { expected: 'number' } },
          { field: 'price', code: ErrorCode.REQUIRED },
        ],
      ],
    ])('RequiredIf when the condition holds: %s', (_title, input, expected) => {
      expect(fail(Err_Plan, input)).toEqual(expected);
    });

    it('RequiredIf when the condition does not hold', () => {
      expect(ok(Err_Plan, { kind: 'free' })).toEqual({ kind: 'free', seats: 1 });
    });
  });
});

/** An object with `count` keys `k0`, `k1`, … */
function keys(count: number, prefix = 'k'): Record<string, number> {
  return Object.fromEntries(Array.from({ length: count }, (_, index) => [`${prefix}${String(index)}`, 1]));
}

/** `UNKNOWN_FIELD` details for keys `k0` … `k<count - 1>` under `path`. */
function unknownFields(count: number, path = 'v', prefix = 'k'): IssueDetail[] {
  return Array.from({ length: count }, (_, index) => ({
    field: `${path}.${prefix}${String(index)}`,
    code: ErrorCode.UNKNOWN_FIELD,
  }));
}

describe('toIssueDetails: unknown keys', () => {
  describe('accepts: up to 20 UNKNOWN_FIELD details as they are', () => {
    it.each([1, 19, 20])('%i unknown keys', (count) => {
      expect(detailsOf(z.strictObject({}), keys(count))).toEqual(unknownFields(count));
    });
  });

  describe('rejects: after 20, one TOO_MANY_UNKNOWN_FIELDS stands for the rest', () => {
    it.each<[string, ToDetailsOptions]>([
      ["errors 'all'", { errors: 'all' }],
      ["errors 'first'", { errors: 'first' }],
    ])('21 unknown keys, %s', (_title, options) => {
      expect(detailsOf(z.strictObject({}), keys(21), options)).toEqual([
        ...unknownFields(20),
        { field: null, code: ErrorCode.TOO_MANY_UNKNOWN_FIELDS, params: { max: 20, count: 21 } },
      ]);
    });

    it('other details keep their place', () => {
      const schema = z.strictObject({ a: z.string() });
      expect(detailsOf(schema, { a: 1, ...keys(25) })).toEqual([
        { field: 'v.a', code: ErrorCode.INVALID_TYPE, params: { expected: 'string' } },
        ...unknownFields(20),
        { field: null, code: ErrorCode.TOO_MANY_UNKNOWN_FIELDS, params: { max: 20, count: 25 } },
      ]);
    });

    it('unknown keys of every level count together', () => {
      const schema = z.strictObject({ inner: z.strictObject({}) });
      expect(detailsOf(schema, { inner: keys(15, 'i'), ...keys(10) })).toEqual([
        ...unknownFields(15, 'v.inner', 'i'),
        ...unknownFields(5),
        { field: null, code: ErrorCode.TOO_MANY_UNKNOWN_FIELDS, params: { max: 20, count: 25 } },
      ]);
    });
  });

  describe('edge cases: keys from the client are echoed safely', () => {
    it.each<[string, string, string]>([
      ['a newline', 'a\nb', 'v.a\\u000ab'],
      ['a tab', '\t', 'v.\\u0009'],
      ['DEL', '\u007f', 'v.\\u007f'],
      ['a line separator', 'a\u2028b', 'v.a\\u2028b'],
      ['a bidi override', '\u202eevil', 'v.\\u202eevil'],
      ['Bangla and emoji (kept)', 'নাম😀', 'v.নাম😀'],
      ['a 100-character key (kept)', 'x'.repeat(100), `v.${'x'.repeat(100)}`],
      ['a 101-character key (cut)', 'x'.repeat(101), `v.${'x'.repeat(99)}…`],
      ['a huge key (cut)', 'y'.repeat(100_000), `v.${'y'.repeat(99)}…`],
    ])('%s', (_title, key, field) => {
      expect(detailsOf(z.strictObject({}), { [key]: 1 })).toEqual([{ field, code: ErrorCode.UNKNOWN_FIELD }]);
    });

    it('a body with 10 000 long unknown keys gives a small answer', () => {
      const body = Object.fromEntries(
        Array.from({ length: 10_000 }, (_, index) => [`${'k'.repeat(200)}${String(index)}`, 1]),
      );
      const details = detailsOf(z.strictObject({}), body);
      expect(details).toHaveLength(21);
      expect(details.at(-1)).toEqual({
        field: null,
        code: ErrorCode.TOO_MANY_UNKNOWN_FIELDS,
        params: { max: 20, count: 10_000 },
      });
      expect(JSON.stringify(details).length).toBeLessThan(3_000);
    });
  });
});

describe('toIssueDetails: where the caps go', () => {
  @Dto('Err_CapInner')
  class Err_CapInner {
    @Str({ max: 3 }) a!: string;
  }

  @Dto('Err_CapOuter')
  class Err_CapOuter {
    @Nested(() => Err_CapInner) inner!: Err_CapInner;
    @Str({ max: 3 }) later!: string;
  }

  @Dto('Err_CapList')
  class Err_CapList {
    @ArrayOf(Str({ max: 1 }), { max: 500 }) items!: string[];
  }

  describe('accepts', () => {
    it('100 details are all reported', () => {
      const details = fail(Err_CapList, { items: Array.from({ length: 100 }, () => 'ab') });
      expect(details).toHaveLength(100);
      expect(details.at(-1)).toStrictEqual({ field: 'items.99', code: ErrorCode.TOO_LONG, params: { max: 1 } });
    });
  });

  describe('rejects', () => {
    it('nested unknown keys and a later field error: the summary follows the 20th unknown key', () => {
      const inner = { a: 'x', ...keys(22) };
      expect(fail(Err_CapOuter, { inner, later: 'abcd' })).toStrictEqual([
        ...unknownFields(20, 'inner'),
        { field: null, code: ErrorCode.TOO_MANY_UNKNOWN_FIELDS, params: { max: 20, count: 22 } },
        { field: 'later', code: ErrorCode.TOO_LONG, params: { max: 3 } },
      ]);
    });

    it.each<['first' | 'all']>([['first'], ['all']])(
      'past 100 details, one TOO_MANY_ISSUES stands for the rest (%s)',
      (errors) => {
        const details = fail(Err_CapList, { items: Array.from({ length: 250 }, () => 'ab') }, errors);
        expect(details).toHaveLength(101);
        expect(details.slice(-2)).toStrictEqual([
          { field: 'items.99', code: ErrorCode.TOO_LONG, params: { max: 1 } },
          { field: null, code: ErrorCode.TOO_MANY_ISSUES, params: { max: 100, count: 250 } },
        ]);
      },
    );
  });

  describe('edge cases', () => {
    it("'first' runs before the caps: a root detail does not swallow the unknown-field summary", () => {
      const root = { code: 'custom', path: [], message: 'ROOT_RULE', input: {} };
      const extra = { code: 'unrecognized_keys', path: [], keys: Object.keys(keys(25)), input: {}, message: '' };
      const issues = [root, extra] as unknown as z.core.$ZodIssue[];
      expect(toIssueDetails(issues, { errors: 'first' })).toStrictEqual([
        { field: null, code: 'ROOT_RULE' },
        ...Object.keys(keys(20)).map((key) => ({ field: key, code: ErrorCode.UNKNOWN_FIELD })),
        { field: null, code: ErrorCode.TOO_MANY_UNKNOWN_FIELDS, params: { max: 20, count: 25 } },
      ]);
    });

    it("'first' runs before the caps: the issue count is of the details kept", () => {
      const details = fail(Err_CapList, { items: Array.from({ length: 101 }, () => 'ab') }, 'first');
      expect(details.at(-1)).toStrictEqual({
        field: null,
        code: ErrorCode.TOO_MANY_ISSUES,
        params: { max: 100, count: 101 },
      });
    });

    it('the caps are never replaced by a field-level error', () => {
      @Dto(uniqueName('Err_CapOverride'))
      class Err_CapOverride {
        @ArrayOf(Str({ max: 1 }), { max: 500, error: 'BAD_ITEMS' }) items!: string[];
      }
      const details = fail(Err_CapOverride, { items: Array.from({ length: 101 }, () => 'ab') });
      expect(details.slice(-2)).toStrictEqual([
        { field: 'items.99', code: 'BAD_ITEMS', params: { max: 1 } },
        { field: null, code: ErrorCode.TOO_MANY_ISSUES, params: { max: 100, count: 101 } },
      ]);
    });
  });
});

describe('toIssueDetails: field-level errors', () => {
  @Dto('Err_VarA')
  @Check((a: Err_VarA) => a.name !== 'zz', { error: 'A_RULE' })
  class Err_VarA {
    @Field(z.literal('a')) kind!: 'a';
    @Str({ max: 2, error: 'A_NAME' }) name!: string;
    @Optional() @Str({ max: 2, error: 'SHARED' }) common?: string | null;
    @Optional() @Str({ max: 2 }) note?: string | null;
  }

  @Dto('Err_VarB')
  class Err_VarB {
    @Field(z.literal('b')) kind!: 'b';
    @Str({ max: 2, error: 'B_NAME' }) name!: string;
    @Optional() @Str({ max: 2, error: 'SHARED' }) common?: string | null;
    @Optional() @Str({ max: 2, error: 'B_ONLY' }) only?: string | null;
  }

  @Dto('Err_Range')
  @Check((r: Err_Range) => r.max >= r.min, { error: 'RANGE_ORDER' })
  class Err_Range {
    @Field(z.int()) min!: number;
    @Field(z.int()) max!: number;
  }

  const Err_Phone = () => customField<string>(z.string().regex(/^01\d{9}$/), { error: 'INVALID_PHONE' });

  @Dto('Err_Fields')
  class Err_Fields {
    @Optional() @Field(oneOf('kind', [Err_VarA, Err_VarB])) main?: Err_VarA | Err_VarB | null;
    @Optional() @ArrayOf(oneOf('kind', [Err_VarA, Err_VarB]), { max: 3 }) list?: (Err_VarA | Err_VarB)[] | null;
    @Optional() @Field(oneOf('kind', [Err_VarA, Err_VarB]), { error: 'BAD_OTHER' }) other?: Err_VarA | Err_VarB | null;
    @Optional() @Nested(() => Err_Range, { error: 'BAD_RANGE' }) range?: Err_Range | null;
    @Optional() @ArrayOf(() => Err_Range, { max: 3, error: 'BAD_RANGES' }) ranges?: Err_Range[] | null;
    @Optional() @ArrayOf(ArrayOf(Str({ max: 1, error: 'BAD_CELL' }), { max: 2 }), { max: 2 }) grid?: string[][] | null;
    @Optional() @ArrayOf(Err_Phone(), { max: 3 }) phones?: string[] | null;
    @Optional() @Field(Str({ max: 2, error: 'CARRIED' })) carried?: string | null;
    @Optional() @Field(Str({ max: 2, error: 'CARRIED' }), { error: 'OWN' }) own?: string | null;
    @Optional() @Field(z.record(z.string().max(3), z.string().max(2)), { error: 'BAD_LABELS' }) labels?: Record<
      string,
      string
    > | null;
    @Optional() @Field(z.object({ q: z.string().max(2) }), { error: 'BAD_RAW' }) raw?: { q: string } | null;
  }

  describe('rejects: the error of the field the issue is on', () => {
    it.each<[string, Record<string, unknown>, IssueDetail[]]>([
      [
        'a oneOf field, first variant',
        { main: { kind: 'a', name: 'xyz' } },
        [{ field: 'main.name', code: 'A_NAME', params: { max: 2 } }],
      ],
      [
        'a oneOf field, second variant',
        { main: { kind: 'b', name: 'xyz', only: 'xyz' } },
        [
          { field: 'main.name', code: 'B_NAME', params: { max: 2 } },
          { field: 'main.only', code: 'B_ONLY', params: { max: 2 } },
        ],
      ],
      [
        'oneOf array items, each by its own variant',
        {
          list: [
            { kind: 'a', name: 'xyz' },
            { kind: 'b', name: 'xyz' },
          ],
        },
        [
          { field: 'list.0.name', code: 'A_NAME', params: { max: 2 } },
          { field: 'list.1.name', code: 'B_NAME', params: { max: 2 } },
        ],
      ],
      [
        'a oneOf field with an error of its own, not an object',
        { other: 5 },
        [{ field: 'other', code: 'BAD_OTHER', params: { expected: 'object' } }],
      ],
      [
        'a nested DTO that is not an object',
        { range: 'x' },
        [{ field: 'range', code: 'BAD_RANGE', params: { expected: 'object' } }],
      ],
      [
        'an array-of-DTO item that is not an object',
        { ranges: [1] },
        [{ field: 'ranges.0', code: 'BAD_RANGES', params: { expected: 'object' } }],
      ],
      ['an item of an inner array', { grid: [['ab']] }, [{ field: 'grid.0.0', code: 'BAD_CELL', params: { max: 1 } }]],
      ['a customField item (README)', { phones: ['123'] }, [{ field: 'phones.0', code: 'INVALID_PHONE' }]],
      [
        'a decorator given to @Field keeps its error',
        { carried: 'xyz' },
        [{ field: 'carried', code: 'CARRIED', params: { max: 2 } }],
      ],
      [
        "@Field's own error wins over the decorator's",
        { own: 'xyz' },
        [{ field: 'own', code: 'OWN', params: { max: 2 } }],
      ],
      ['a record value', { labels: { a: 'xyz' } }, [{ field: 'labels.a', code: 'BAD_LABELS', params: { max: 2 } }]],
      ['a record key', { labels: { abcd: 'x' } }, [{ field: 'labels.abcd', code: 'BAD_LABELS' }]],
      [
        'a record that is not one',
        { labels: 5 },
        [{ field: 'labels', code: 'BAD_LABELS', params: { expected: 'record' } }],
      ],
      ['a key of a raw zod object', { raw: { q: 'xyz' } }, [{ field: 'raw.q', code: 'BAD_RAW', params: { max: 2 } }]],
    ])('%s', (_title, input, expected) => {
      expect(fail(Err_Fields, input)).toEqual(expected);
    });
  });

  describe('edge cases: the code is kept', () => {
    it.each<[string, Record<string, unknown>, IssueDetail[]]>([
      [
        'a variant field without an error',
        { main: { kind: 'a', name: 'a', note: 'xyz' } },
        [{ field: 'main.note', code: ErrorCode.TOO_LONG, params: { max: 2 } }],
      ],
      [
        'an inner array without an error of its own',
        { grid: [['a', 'b', 'c']] },
        [{ field: 'grid.0', code: ErrorCode.TOO_MANY, params: { max: 2 } }],
      ],
      ['a blank customField item', { phones: [' '] }, [{ field: 'phones.0', code: ErrorCode.REQUIRED }]],
      [
        'an unknown key of a raw zod object',
        { raw: { q: 'a', z: 1 } },
        [{ field: 'raw.z', code: ErrorCode.UNKNOWN_FIELD }],
      ],
    ])('%s', (_title, input, expected) => {
      expect(fail(Err_Fields, input)).toEqual(expected);
    });

    it("a nested DTO's @Check at one of its fields, on a field with an error", () => {
      @Dto('Err_RangeAtMax')
      @Check((r: Err_RangeAtMax) => r.max >= r.min, { error: 'RANGE_AT_MAX', path: ['max'] })
      class Err_RangeAtMax {
        @Field(z.int()) min!: number;
        @Field(z.int()) max!: number;
      }
      @Dto('Err_RangeAtMaxHolder')
      class Err_RangeAtMaxHolder {
        @Nested(() => Err_RangeAtMax, { error: 'BAD_RANGE' }) range!: Err_RangeAtMax;
      }
      expect(fail(Err_RangeAtMaxHolder, { range: { min: 5, max: 1 } })).toEqual([
        { field: 'range.max', code: 'RANGE_AT_MAX' },
      ]);
    });

    // A nested DTO's root @Check is raised at the parent's field path: it keeps its code (M1).
    it.each<[string, Record<string, unknown>, IssueDetail[]]>([
      [
        "a variant's root @Check, on a oneOf field with an error",
        { other: { kind: 'a', name: 'zz' } },
        [{ field: 'other', code: 'A_RULE' }],
      ],
      [
        "a nested DTO's root @Check, on a field with an error",
        { range: { min: 5, max: 1 } },
        [{ field: 'range', code: 'RANGE_ORDER' }],
      ],
      [
        "an array item DTO's root @Check",
        { ranges: [{ min: 5, max: 1 }] },
        [{ field: 'ranges.0', code: 'RANGE_ORDER' }],
      ],
    ])('%s keeps its code (M1)', (_title, input, expected) => {
      expect(fail(Err_Fields, input)).toEqual(expected);
    });
  });

  describe('edge cases: a oneOf variant, by the variant parsed', () => {
    it.each<[string, Record<string, unknown>, IssueDetail[]]>([
      [
        'a field the variants agree on (first variant)',
        { main: { kind: 'a', name: 'a', common: 'xyz' } },
        [{ field: 'main.common', code: 'SHARED', params: { max: 2 } }],
      ],
      [
        'an array item field the variants agree on',
        { list: [{ kind: 'b', name: 'b', common: 'xyz' }] },
        [{ field: 'list.0.common', code: 'SHARED', params: { max: 2 } }],
      ],
      [
        'a field the variants disagree on: each its own',
        { main: { kind: 'a', name: 'xyz' }, list: [{ kind: 'b', name: 'xyz' }] },
        [
          { field: 'main.name', code: 'A_NAME', params: { max: 2 } },
          { field: 'list.0.name', code: 'B_NAME', params: { max: 2 } },
        ],
      ],
      [
        'a field of the other variant is an unknown key',
        { main: { kind: 'a', name: 'a', only: 'x' } },
        [{ field: 'main.only', code: ErrorCode.UNKNOWN_FIELD }],
      ],
      [
        'a discriminator of no variant: INVALID_OPTION, the field error not applied to it',
        { main: { kind: 'zzz' } },
        [{ field: 'main.kind', code: ErrorCode.INVALID_OPTION, params: { options: ['a', 'b'] } }],
      ],
      [
        'a blank discriminator: REQUIRED',
        { other: { kind: '  ' } },
        [{ field: 'other.kind', code: ErrorCode.REQUIRED }],
      ],
    ])('%s', (_title, input, expected) => {
      expect(fail(Err_Fields, input)).toEqual(expected);
    });
  });
});

describe('describeIssues', () => {
  /** `count` details `f0 CODE`, `f1 CODE`, … */
  function many(count: number): IssueDetail[] {
    return Array.from({ length: count }, (_, index) => ({ field: `f${String(index)}`, code: 'CODE' }));
  }

  describe('accepts', () => {
    it.each<[string, IssueDetail[], string]>([
      ['no details', [], ''],
      ['one detail', [{ field: 'a', code: ErrorCode.REQUIRED }], 'a REQUIRED'],
      [
        'a root detail',
        [
          { field: 'a.0.b', code: ErrorCode.TOO_LONG, params: { max: 1 } },
          { field: null, code: 'RULE' },
        ],
        'a.0.b TOO_LONG, (root) RULE',
      ],
      [
        'exactly the limit',
        many(10),
        many(10)
          .map((detail) => `${String(detail.field)} CODE`)
          .join(', '),
      ],
    ])('%s', (_title, details, text) => {
      expect(describeIssues(details)).toBe(text);
    });
  });

  describe('rejects: more than the limit', () => {
    it.each<[string, number, number | undefined, string]>([
      [
        'the default limit of 10',
        12,
        undefined,
        `${many(10)
          .map((d) => `${String(d.field)} CODE`)
          .join(', ')} … and 2 more`,
      ],
      ['a limit of 2', 3, 2, 'f0 CODE, f1 CODE … and 1 more'],
      ['a limit of 0', 3, 0, '… and 3 more'],
      ['a negative limit: none shown (not all but the last)', 3, -1, '… and 3 more'],
    ])('%s', (_title, count, limit, text) => {
      expect(describeIssues(many(count), limit)).toBe(text);
    });
  });

  describe('edge cases: never forges a log line', () => {
    it.each<[string, IssueDetail, string]>([
      ['a newline in a field', { field: 'a\nINFO forged', code: 'X' }, 'a\\u000aINFO forged X'],
      ['a carriage return in a code', { field: 'a', code: 'X\rY' }, 'a X\\u000dY'],
      ['a 150-character field', { field: 'x'.repeat(150), code: 'X' }, `${'x'.repeat(99)}… X`],
    ])('%s', (_title, detail, text) => {
      expect(describeIssues([detail])).toBe(text);
    });
  });
});

describe('describeIssue', () => {
  describe('accepts', () => {
    it.each<[string, string | null, string, string]>([
      ['a field', 'tags.0', ErrorCode.TOO_LONG, 'tags.0 TOO_LONG'],
      ['the root', null, 'SALARY_RANGE', '(root) SALARY_RANGE'],
    ])('%s → %s', (_title, field, code, text) => {
      expect(describeIssue(field, code)).toBe(text);
    });
  });

  describe('edge cases', () => {
    it.each<[string, string | null, string, string]>([
      ['an empty field', '', 'X', ' X'],
      ['a tab in a field', 'a\tb', 'X', 'a\\u0009b X'],
      ['a bidi override in a code', 'a', 'X\u202eY', 'a X\\u202eY'],
      ['a 101-character code', 'a', 'C'.repeat(101), `a ${'C'.repeat(99)}…`],
    ])('%s', (_title, field, code, text) => {
      expect(describeIssue(field, code)).toBe(text);
    });
  });
});

describe('firstPerField', () => {
  describe('accepts', () => {
    it.each<[string, IssueDetail[], IssueDetail[]]>([
      ['no details', [], []],
      [
        'one detail per field',
        [
          { field: 'a', code: 'A' },
          { field: 'b', code: 'B' },
        ],
        [
          { field: 'a', code: 'A' },
          { field: 'b', code: 'B' },
        ],
      ],
    ])('%s → unchanged', (_title, details, expected) => {
      expect(firstPerField(details)).toEqual(expected);
    });
  });

  describe('rejects', () => {
    it('later details of a field are dropped, in order', () => {
      expect(
        firstPerField([
          { field: 'a', code: 'A1' },
          { field: 'b', code: 'B1' },
          { field: 'a', code: 'A2' },
          { field: null, code: 'R1' },
          { field: null, code: 'R2' },
        ]),
      ).toEqual([
        { field: 'a', code: 'A1' },
        { field: 'b', code: 'B1' },
        { field: null, code: 'R1' },
      ]);
    });
  });

  describe('edge cases', () => {
    it('the root (null) and a field named "null" are different fields', () => {
      const details = [
        { field: null, code: 'ROOT' },
        { field: 'null', code: 'NAMED' },
      ];
      expect(firstPerField(details)).toEqual(details);
    });

    it('does not change the array it is given', () => {
      const details = [
        { field: 'a', code: 'A1' },
        { field: 'a', code: 'A2' },
      ];
      firstPerField(details);
      expect(details).toHaveLength(2);
    });
  });
});
