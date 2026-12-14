import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import {
  ArrayOf,
  DateTime,
  Default,
  Dto,
  Enum,
  Optional,
  PaginationQuery,
  QueryArray,
  QueryBool,
  QueryInt,
  schemaOf,
  Str,
  z,
} from '../../../src/core/index.js';
import { fail, jsonSchema, ok, prop, respond, respondFail, uniqueName } from '../helpers.js';

const NUMBER = { code: 'INVALID_TYPE', params: { expected: 'number' } };
const STRING = { code: 'INVALID_TYPE', params: { expected: 'string' } };
const DIGITS_400 = '1'.padEnd(400, '0');
const DEFAULT_BOOL_OPTIONS = ['true', '1', 'yes', 'on', 'y', 'enabled', 'false', '0', 'no', 'off', 'n', 'disabled'];

describe('@QueryInt', () => {
  @Dto('Q_Int')
  class Q_Int {
    @QueryInt({ min: -5, max: 100 }) n!: number;
    @Optional() @QueryInt() any?: number | null;
    @Optional() @QueryInt({}, (i) => i.multipleOf(10)) tens?: number | null;
    @Optional() @QueryInt({}, (i) => i.transform((v) => v * 2)) doubled?: number | null;
    @Optional() @QueryInt({ error: 'Q_BAD_INT' }) custom?: number | null;
    @Default(7) @QueryInt() withDefault!: number;
    @Optional() @QueryInt({ min: -(2 ** 60), max: 2 ** 60 }) huge?: number | null;
  }
  const valid = { n: '1' };

  describe('accepts', () => {
    it.each<[string, number]>([
      ['42', 42],
      ['0', 0],
      ['-5', -5],
      ['100', 100],
      [' 12 ', 12],
      ['\t7\n', 7],
      ['0020', 20],
    ])('n %j → %j', (n, expected) => {
      expect(ok(Q_Int, { n }).n).toBe(expected);
    });
    it.each<[string, number]>([
      ['9007199254740991', Number.MAX_SAFE_INTEGER],
      ['-9007199254740991', Number.MIN_SAFE_INTEGER],
    ])('any %j → %j', (any, expected) => {
      expect(ok(Q_Int, { ...valid, any }).any).toBe(expected);
    });
  });

  describe('rejects', () => {
    it.each([
      '0x10',
      '1e3',
      '1.5',
      '1.0',
      '+5',
      '+1',
      '1_000',
      '1,000',
      'abc',
      'Infinity',
      'NaN',
      '１２',
      '- 1',
      '--1',
    ])('%j → INVALID_TYPE', (any) => {
      expect(fail(Q_Int, { ...valid, any })).toEqual([{ field: 'any', ...NUMBER }]);
    });
    it.each<[unknown]>([[5], [0], [-1], [1.5], [Number.NaN], [true], [false], [['1', '2']], [['1']], [[]], [{}]])(
      'not a string: %j → INVALID_TYPE (expected string)',
      (any) => {
        expect(fail(Q_Int, { ...valid, any })).toEqual([{ field: 'any', ...STRING }]);
      },
    );
    it.each<[unknown]>([[5], [true], [['1']], [{ page: '1' }]])('required, not a string: %j → INVALID_TYPE', (n) => {
      expect(fail(Q_Int, { n })).toEqual([{ field: 'n', ...STRING }]);
    });
    it.each<[string, object]>([
      ['-6', { code: 'TOO_SMALL', params: { min: -5 } }],
      ['101', { code: 'TOO_BIG', params: { max: 100 } }],
    ])('n %j → %j', (n, detail) => {
      expect(fail(Q_Int, { n })).toEqual([{ field: 'n', ...detail }]);
    });
    it.each<[string, object]>([
      ['9007199254740992', { code: 'TOO_BIG', params: { max: Number.MAX_SAFE_INTEGER } }],
      ['-9007199254740992', { code: 'TOO_SMALL', params: { min: Number.MIN_SAFE_INTEGER } }],
      ['99999999999999999999', { code: 'TOO_BIG', params: { max: Number.MAX_SAFE_INTEGER } }],
      [DIGITS_400, { code: 'TOO_BIG', params: { max: Number.MAX_SAFE_INTEGER } }],
      [`-${DIGITS_400}`, { code: 'TOO_SMALL', params: { min: Number.MIN_SAFE_INTEGER } }],
      [` ${DIGITS_400} `, { code: 'TOO_BIG', params: { max: Number.MAX_SAFE_INTEGER } }],
    ])('huge, no bounds: %j → %j', (any, detail) => {
      expect(fail(Q_Int, { ...valid, any })).toEqual([{ field: 'any', ...detail }]);
    });
    it.each<[string, object]>([
      ['9007199254740992', { code: 'TOO_BIG', params: { max: 100 } }],
      ['99999999999999999999', { code: 'TOO_BIG', params: { max: 100 } }],
      [DIGITS_400, { code: 'TOO_BIG', params: { max: 100 } }],
      ['-9007199254740992', { code: 'TOO_SMALL', params: { min: -5 } }],
      [`-${DIGITS_400}`, { code: 'TOO_SMALL', params: { min: -5 } }],
    ])('huge, with bounds: %j → %j (the configured bound)', (n, detail) => {
      expect(fail(Q_Int, { n })).toEqual([{ field: 'n', ...detail }]);
    });
    it.each<[string, object]>([
      ['9007199254740992', { code: 'TOO_BIG', params: { max: Number.MAX_SAFE_INTEGER } }],
      [DIGITS_400, { code: 'TOO_BIG', params: { max: Number.MAX_SAFE_INTEGER } }],
      ['-9007199254740992', { code: 'TOO_SMALL', params: { min: Number.MIN_SAFE_INTEGER } }],
      [`-${DIGITS_400}`, { code: 'TOO_SMALL', params: { min: Number.MIN_SAFE_INTEGER } }],
    ])('huge, bounds beyond the safe range: %j → %j (the clamped bound, like @Int)', (huge, detail) => {
      expect(fail(Q_Int, { ...valid, huge })).toStrictEqual([{ field: 'huge', ...detail }]);
    });
    it.each<[unknown, object]>([
      ['x', { expected: 'number' }],
      [5, { expected: 'string' }],
      [DIGITS_400, { max: Number.MAX_SAFE_INTEGER }],
    ])('a custom error replaces the code: %j', (custom, params) => {
      expect(fail(Q_Int, { ...valid, custom })).toEqual([{ field: 'custom', code: 'Q_BAD_INT', params }]);
    });
  });

  describe('edge cases', () => {
    it.each(['-0', ' -0 ', '-000'])('%j → 0, never -0', (any) => {
      expect(Object.is(ok(Q_Int, { ...valid, any }).any, 0)).toBe(true);
    });
    it('the extend callback narrows', () => {
      expect(fail(Q_Int, { ...valid, tens: '15' })).toEqual([
        { field: 'tens', code: 'NOT_MULTIPLE_OF', params: { multipleOf: 10 } },
      ]);
      expect(ok(Q_Int, { ...valid, tens: '20' }).tens).toBe(20);
    });
    it('the extend callback can transform', () => {
      expect(ok(Q_Int, { ...valid, doubled: '21' }).doubled).toBe(42);
    });
    it.each<[string, unknown]>([
      ['missing', undefined],
      ['null', null],
      ['""', ''],
      ['whitespace', '  '],
    ])('required: %s → REQUIRED', (_, n) => {
      expect(fail(Q_Int, { n })).toEqual([{ field: 'n', code: 'REQUIRED' }]);
    });
    it.each([null, '', ' '])('optional: %j → null', (any) => {
      expect(ok(Q_Int, { ...valid, any }).any).toBeNull();
    });
    it.each([undefined, null, ''])('default: %j → 7', (withDefault) => {
      expect(ok(Q_Int, { ...valid, withDefault }).withDefault).toBe(7);
    });
  });

  describe('declaration errors', () => {
    it('min above max throws when the decorator is created', () => {
      expect(() => QueryInt({ min: 2, max: 1 })).toThrow('nest-zod-kit: @QueryInt: min (2) is greater than max (1).');
    });

    it.each<[string, object, string]>([
      ['min NaN', { min: Number.NaN }, 'min must be a number, got NaN'],
      ['max NaN', { max: Number.NaN }, 'max must be a number, got NaN'],
      ['min a string (plain JavaScript)', { min: '1' }, 'min must be a number, got 1'],
    ])('%s throws when the decorator is created', (_label, options, message) => {
      expect(() => QueryInt(options as { min?: number })).toThrow(`nest-zod-kit: @QueryInt: ${message}.`);
    });
  });

  describe('response', () => {
    @Dto('Q_IntResponse')
    class Q_IntResponse {
      @QueryInt({ min: 1, max: 5 }, (i) => i.multipleOf(2)) n!: number;
    }

    it.each([0, 7, 2 ** 60])('checks for an integer only: %j passes', (n) => {
      expect(respond(Q_IntResponse, { n })).toEqual({ n });
    });

    it.each<[unknown, object]>([
      ['3', NUMBER],
      [1.5, { code: 'INVALID_TYPE', params: { expected: 'int' } }],
    ])('%j → %j', (n, detail) => {
      expect(respondFail(Q_IntResponse, { n })).toEqual([{ field: 'n', ...detail }]);
    });
  });

  describe('OpenAPI', () => {
    it('shows an integer', () => {
      expect(prop(Q_Int, 'Q_Int', 'n')).toEqual({ type: 'integer', minimum: -5, maximum: 100 });
    });
  });
});

describe('@QueryBool', () => {
  @Dto('Q_Bool')
  class Q_Bool {
    @QueryBool() remote!: boolean;
    @Default(false) @QueryBool({ truthy: ['true'], falsy: ['false'] }) archived!: boolean;
    @Optional() @QueryBool({ truthy: ['ja'], falsy: ['nein'] }) german?: boolean | null;
    @Optional() @QueryBool({}, (b) => b.refine((v) => v, 'MUST_BE_TRUE')) mustBeTrue?: boolean | null;
    @Optional() @QueryBool({ error: 'Q_BAD_BOOL' }) custom?: boolean | null;
  }
  const valid = { remote: 'true' };

  describe('accepts', () => {
    it.each(['true', 'TRUE', 'True', '1', 'yes', 'YES', 'Yes', 'on', 'ON', 'y', 'Y', 'enabled', 'Enabled'])(
      '%j → true',
      (remote) => {
        expect(ok(Q_Bool, { remote }).remote).toBe(true);
      },
    );
    it.each(['false', 'FALSE', 'False', '0', 'no', 'NO', 'off', 'Off', 'n', 'N', 'disabled', 'DISABLED'])(
      '%j → false',
      (remote) => {
        expect(ok(Q_Bool, { remote }).remote).toBe(false);
      },
    );
    it.each<[string, boolean]>([
      ['ja', true],
      ['JA', true],
      ['nein', false],
      [' ja ', true],
      ['\tnein\n', false],
    ])('custom lists: %j → %j', (german, expected) => {
      expect(ok(Q_Bool, { ...valid, german }).german).toBe(expected);
    });
    it.each<[string, boolean]>([
      [' yes ', true],
      [' true ', true],
      ['true ', true],
      ['\tTRUE\n', true],
      [' 0', false],
      ['  off  ', false],
      ['\u00A0no\u00A0', false],
    ])('surrounding whitespace is trimmed: %j → %j', (remote, expected) => {
      expect(ok(Q_Bool, { remote }).remote).toBe(expected);
    });
    it.each<[string, boolean]>([
      [' true ', true],
      [' false', false],
    ])('trimmed with a @Default: %j → %j', (archived, expected) => {
      expect(ok(Q_Bool, { ...valid, archived }).archived).toBe(expected);
    });
  });

  describe('rejects', () => {
    it.each(['maybe', '2', '-1', 'tru', 'yess', 't', 'f', 'null', 'undefined'])('%j → INVALID_OPTION', (remote) => {
      expect(fail(Q_Bool, { remote })).toEqual([
        { field: 'remote', code: 'INVALID_OPTION', params: { options: DEFAULT_BOOL_OPTIONS } },
      ]);
    });
    it.each(['yes', '1', 'TRUEE'])('custom lists replace the defaults: %j', (archived) => {
      expect(fail(Q_Bool, { ...valid, archived })).toEqual([
        { field: 'archived', code: 'INVALID_OPTION', params: { options: ['true', 'false'] } },
      ]);
    });
    it.each<[unknown]>([[true], [false], [1], [0], [['true']], [{}]])('%j → INVALID_TYPE', (remote) => {
      expect(fail(Q_Bool, { remote })).toEqual([
        { field: 'remote', code: 'INVALID_TYPE', params: { expected: 'string' } },
      ]);
    });
    it('a custom error replaces INVALID_OPTION', () => {
      expect(fail(Q_Bool, { ...valid, custom: 'maybe' })).toEqual([
        { field: 'custom', code: 'Q_BAD_BOOL', params: { options: DEFAULT_BOOL_OPTIONS } },
      ]);
    });
  });

  describe('edge cases', () => {
    it.each([' maybe ', 'y es', 't rue', ' 1 0 '])('only the ends are trimmed: %j → INVALID_OPTION', (remote) => {
      expect(fail(Q_Bool, { remote })).toEqual([
        { field: 'remote', code: 'INVALID_OPTION', params: { options: DEFAULT_BOOL_OPTIONS } },
      ]);
    });
    it('the extend callback narrows', () => {
      expect(fail(Q_Bool, { ...valid, mustBeTrue: 'false' })).toEqual([{ field: 'mustBeTrue', code: 'MUST_BE_TRUE' }]);
    });
    it.each<[string, unknown]>([
      ['missing', undefined],
      ['null', null],
      ['""', ''],
      ['whitespace', ' '],
    ])('required: %s → REQUIRED', (_, remote) => {
      expect(fail(Q_Bool, { remote })).toEqual([{ field: 'remote', code: 'REQUIRED' }]);
    });
    it.each([undefined, null, ''])('default: %j → false', (archived) => {
      expect(ok(Q_Bool, { ...valid, archived }).archived).toBe(false);
    });
    it.each([null, '', '  '])('optional: %j → null', (mustBeTrue) => {
      expect(ok(Q_Bool, { ...valid, mustBeTrue }).mustBeTrue).toBeNull();
    });
    it.each([' ', '\t\n'])('default: whitespace %j → false', (archived) => {
      expect(ok(Q_Bool, { ...valid, archived }).archived).toBe(false);
    });
    it('the extend callback sees the trimmed value', () => {
      expect(ok(Q_Bool, { ...valid, mustBeTrue: ' true ' }).mustBeTrue).toBe(true);
    });

    it.each<[string, object, string]>([
      ['an empty truthy list', { truthy: [] }, "'truthy' must list at least one string."],
      ['an empty falsy list', { falsy: [] }, "'falsy' must list at least one string."],
      [
        'an entry with spaces at the ends',
        { truthy: [' yes '] },
        `'truthy' has " yes ": give non-blank strings without spaces at the ends.`,
      ],
      ['a blank entry', { falsy: ['no', ''] }, `'falsy' has "": give non-blank strings without spaces at the ends.`],
      ['a string in both lists', { truthy: ['yes', 'X'], falsy: ['x'] }, "'X' is in both 'truthy' and 'falsy'."],
      ['a default string in a custom list', { falsy: ['true'] }, "'true' is in both 'truthy' and 'falsy'."],
    ])('%s throws when the decorator is created', (_label, options, message) => {
      expect(() => QueryBool(options)).toThrow(`nest-zod-kit: @QueryBool: ${message}`);
    });
  });

  describe('OpenAPI', () => {
    const DEFAULTS = ['true', '1', 'yes', 'on', 'y', 'enabled', 'false', '0', 'no', 'off', 'n', 'disabled'];

    it.each<[keyof Q_Bool, string[]]>([
      ['remote', DEFAULTS],
      ['mustBeTrue', DEFAULTS],
      ['german', ['ja', 'nein']],
    ])('%s: a string, one of the accepted strings (what the query carries)', (key, accepted) => {
      expect(prop(Q_Bool, 'Q_Bool', key)).toMatchObject({ type: 'string', enum: accepted });
    });

    it('the default list is what zod accepts (in its own letter case)', () => {
      for (const value of DEFAULTS) expect(ok(Q_Bool, { remote: value }).remote).toBe(DEFAULTS.indexOf(value) < 6);
    });

    it('with @Default: the accepted strings', () => {
      expect(prop(Q_Bool, 'Q_Bool', 'archived')).toEqual({ type: 'string', enum: ['true', 'false'] });
    });

    it('the output side is a boolean, without the strings', () => {
      const output = z.toJSONSchema(schemaOf(Q_Bool), { io: 'output', target: 'openapi-3.0' }) as unknown as {
        definitions: Record<string, { properties: Record<string, unknown> }>;
      };
      expect(output.definitions.Q_Bool?.properties.remote).toEqual({ type: 'boolean' });
    });
  });
});

describe('@QueryBool in a response', () => {
  @Dto('Q_BoolResponse')
  class Q_BoolResponse {
    @QueryBool({ truthy: ['y'], falsy: ['n'] }) on!: boolean;
  }

  it.each([true, false])('checks for a boolean only: %j passes', (on) => {
    expect(respond(Q_BoolResponse, { on })).toEqual({ on });
  });

  it.each(['y', 'true', 1])('%j → INVALID_TYPE', (on) => {
    expect(respondFail(Q_BoolResponse, { on })).toEqual([
      { field: 'on', code: 'INVALID_TYPE', params: { expected: 'boolean' } },
    ]);
  });
});

describe('@QueryArray', () => {
  @Dto('Q_Array')
  class Q_Array {
    @QueryArray(Str({ max: 5 }), { max: 3 }) tags!: string[];
    @Optional() @QueryArray(QueryInt({ min: 1 }), { min: 2, max: 4, separator: '|' }) ids?: number[] | null;
    @Optional() @QueryArray(Enum(['a', 'b']), { max: 2 }) modes?: ('a' | 'b')[] | null;
    @Optional() @QueryArray(Str({ max: 5 }), { max: 5, separator: '.' }) dotted?: string[] | null;
    @Optional() @QueryArray(Str({ max: 5 }), { max: 5, separator: '::' }) pairs?: string[] | null;
    @Optional()
    @QueryArray(z.string().length(2), { max: 5 }, (a) => a.refine((v) => new Set(v).size === v.length, 'NOT_UNIQUE'))
    codes?: string[] | null;
    @Optional() @QueryArray(Str({ max: 5 }), { max: 2, error: 'Q_BAD_LIST' }) custom?: string[] | null;
    @Optional() @QueryArray(Str({ max: 3, error: 'Q_BAD_TAG' }), { max: 2 }) itemError?: string[] | null;
  }
  const valid = { tags: 'a' };

  /** What the array schema of `Q_ArraySeen` was given, after splitting. */
  const seen: unknown[] = [];
  @Dto('Q_ArraySeen')
  class Q_ArraySeen {
    @QueryArray(Str({ max: 5 }), { max: 3 }, (a) =>
      z.preprocess((value) => {
        seen.push(value);
        return value;
      }, a),
    )
    tags!: string[];
  }

  describe('accepts', () => {
    it.each<[unknown, string[]]>([
      [
        ['a', ' b '],
        ['a', 'b'],
      ],
      ['a, b,c', ['a', 'b', 'c']],
      ['one', ['one']],
      [['a,b'], ['a', 'b']],
      [
        ['a,b', 'c'],
        ['a', 'b', 'c'],
      ],
      [
        [' a , b ', ' c '],
        ['a', 'b', 'c'],
      ],
      [[], []],
      [
        ['x', 'y', 'z'],
        ['x', 'y', 'z'],
      ],
    ])('tags %j → %j', (tags, expected) => {
      expect(ok(Q_Array, { tags }).tags).toEqual(expected);
    });
    it.each<[keyof Q_Array, unknown, unknown[]]>([
      ['ids', '1|20', [1, 20]],
      ['ids', ['3', '4', '5', '6'], [3, 4, 5, 6]],
      ['dotted', 'a.b.c', ['a', 'b', 'c']],
      ['pairs', 'a::b', ['a', 'b']],
      ['pairs', 'a:b', ['a:b']],
      ['modes', 'b', ['b']],
      ['modes', 'a, b', ['a', 'b']],
      ['modes', [' a ', 'b '], ['a', 'b']],
      ['ids', ['1|2', ' 3 '], [1, 2, 3]],
      ['codes', 'bd,in', ['bd', 'in']],
    ])('%s %j → %j', (key, value, expected) => {
      expect(ok(Q_Array, { ...valid, [key]: value })[key]).toEqual(expected);
    });
  });

  describe('rejects', () => {
    it('item errors carry their index (all mode)', () => {
      expect(fail(Q_Array, { tags: 'a,,b', ids: '1|x|0', modes: 'c' })).toEqual([
        { field: 'tags.1', code: 'REQUIRED' },
        { field: 'ids.1', ...NUMBER },
        { field: 'ids.2', code: 'TOO_SMALL', params: { min: 1 } },
        { field: 'modes.0', code: 'INVALID_OPTION', params: { options: ['a', 'b'] } },
      ]);
    });
    it.each<[keyof Q_Array, unknown, object[]]>([
      ['tags', 'a,b,c,d', [{ field: 'tags', code: 'TOO_MANY', params: { max: 3 } }]],
      ['tags', ['toolong'], [{ field: 'tags.0', code: 'TOO_LONG', params: { max: 5 } }]],
      ['tags', 'a,', [{ field: 'tags.1', code: 'REQUIRED' }]],
      ['tags', ',a', [{ field: 'tags.0', code: 'REQUIRED' }]],
      ['tags', 'a, ,b', [{ field: 'tags.1', code: 'REQUIRED' }]],
      ['tags', ['a', null], [{ field: 'tags.1', code: 'REQUIRED' }]],
      ['tags', [1], [{ field: 'tags.0', code: 'INVALID_TYPE', params: { expected: 'string' } }]],
      ['tags', 5, [{ field: 'tags', code: 'INVALID_TYPE', params: { expected: 'array' } }]],
      ['tags', { 0: 'a' }, [{ field: 'tags', code: 'INVALID_TYPE', params: { expected: 'array' } }]],
      ['tags', true, [{ field: 'tags', code: 'INVALID_TYPE', params: { expected: 'array' } }]],
      ['ids', '1', [{ field: 'ids', code: 'TOO_FEW', params: { min: 2 } }]],
      [
        'ids',
        [1, 2],
        [
          { field: 'ids.0', ...STRING },
          { field: 'ids.1', ...STRING },
        ],
      ],
      ['ids', '1|2|3|4|5', [{ field: 'ids', code: 'TOO_MANY', params: { max: 4 } }]],
      [
        'ids',
        '1,2',
        [
          { field: 'ids.0', ...NUMBER },
          { field: 'ids', code: 'TOO_FEW', params: { min: 2 } },
        ],
      ],
      ['codes', 'bd,bd', [{ field: 'codes', code: 'NOT_UNIQUE' }]],
      ['codes', 'bgd', [{ field: 'codes.0', code: 'TOO_LONG', params: { max: 2 } }]],
    ])('%s %j → %j', (key, value, details) => {
      expect(fail(Q_Array, { ...valid, [key]: value })).toEqual(details);
    });
    it("an item decorator's own error replaces the item codes, not the list's", () => {
      expect(fail(Q_Array, { ...valid, itemError: 'ok,toolong' })).toEqual([
        { field: 'itemError.1', code: 'Q_BAD_TAG', params: { max: 3 } },
      ]);
      expect(fail(Q_Array, { ...valid, itemError: 'a,b,c' })).toEqual([
        { field: 'itemError', code: 'TOO_MANY', params: { max: 2 } },
      ]);
      expect(fail(Q_Array, { ...valid, itemError: 'a,' })).toEqual([{ field: 'itemError.1', code: 'REQUIRED' }]);
    });
    it('a custom error replaces the codes of the list and of its items', () => {
      expect(fail(Q_Array, { ...valid, custom: 'a,b,c' })).toEqual([
        { field: 'custom', code: 'Q_BAD_LIST', params: { max: 2 } },
      ]);
      expect(fail(Q_Array, { ...valid, custom: 'toolong' })).toEqual([
        { field: 'custom.0', code: 'Q_BAD_LIST', params: { max: 5 } },
      ]);
    });
  });

  describe('edge cases', () => {
    it('max is inclusive: exactly 3 tags pass, 4 fail', () => {
      expect(ok(Q_Array, { tags: 'a,b,c' }).tags).toEqual(['a', 'b', 'c']);
    });
    it('min is inclusive: exactly 2 ids pass', () => {
      expect(ok(Q_Array, { ...valid, ids: '1|2' }).ids).toEqual([1, 2]);
    });
    it.each<[string, unknown]>([
      ['missing', undefined],
      ['null', null],
      ['""', ''],
      ['whitespace', '  '],
    ])('required: %s → REQUIRED', (_, tags) => {
      expect(fail(Q_Array, { tags })).toEqual([{ field: 'tags', code: 'REQUIRED' }]);
    });
    it.each([null, '', ' '])('optional: %j → null', (ids) => {
      expect(ok(Q_Array, { ...valid, ids }).ids).toBeNull();
    });
    it.each<[string, () => unknown, unknown]>([
      ['QueryArray(QueryInt())', () => QueryArray(QueryInt({ max: 9 }), { max: 3 }), [1]],
      ['QueryArray(QueryBool())', () => QueryArray(QueryBool(), { max: 3 }), [true, false]],
      ['ArrayOf(QueryInt())', () => ArrayOf(QueryInt(), { max: 3 }), [2]],
    ])('@Default on %s takes the parsed value (an array of numbers / booleans)', (_label, make, value) => {
      class Q_ItemDefault {
        value!: unknown;
      }
      (make() as (target: object, key: string) => void)(Q_ItemDefault.prototype, 'value');
      Default(value)(Q_ItemDefault.prototype as never, 'value' as never);
      Dto(uniqueName('Q_ItemDefault'))(Q_ItemDefault);
      expect(ok(Q_ItemDefault, {})).toEqual({ value });
    });

    it.each<[string, unknown, unknown]>([
      ['.or()', QueryBool({}, (b) => b.or(z.literal('unknown'))), false],
      ['.nullable()', QueryBool({}, (b) => b.nullable()), false],
      ['.pipe(z.boolean())', QueryBool({}, (b) => b.pipe(z.boolean())), true],
      ['.transform(String).pipe(z.string())', QueryInt({}, (n) => n.transform(String).pipe(z.string())), '5'],
    ])('@Default with a type-changing callback %s takes a value of the property type', (_label, decorator, value) => {
      class Q_CallbackDefault {
        value!: unknown;
      }
      (decorator as (target: object, key: string) => void)(Q_CallbackDefault.prototype, 'value');
      Default(value)(Q_CallbackDefault.prototype as never, 'value' as never);
      Dto(uniqueName('Q_CallbackDefault'))(Q_CallbackDefault);
      expect(ok(Q_CallbackDefault, {})).toEqual({ value });
    });

    it('an empty separator throws at declaration', () => {
      expect(() => QueryArray(Str({ max: 1 }), { max: 1, separator: '' })).toThrow(
        'nest-zod-kit: @QueryArray: separator must not be empty.',
      );
    });
    it('no options at all (plain JavaScript) throws the package error, not a TypeError', () => {
      const untyped = QueryArray as (item: unknown, options?: unknown) => unknown;
      expect(() => untyped(Str({ max: 1 }))).toThrow('nest-zod-kit: @QueryArray needs { max }.');
      expect(() => untyped(Str({ max: 1 }), undefined)).not.toThrow(TypeError);
    });
    it.each<[string, object, string]>([
      ['no max (plain JavaScript)', {}, 'nest-zod-kit: @QueryArray needs { max }.'],
      ['min above max', { min: 3, max: 2 }, 'nest-zod-kit: @QueryArray: min (3) is greater than max (2).'],
      ['max 0', { max: 0 }, 'nest-zod-kit: @QueryArray: max must be a whole number >= 1.'],
      [
        'max Infinity',
        { max: Number.POSITIVE_INFINITY },
        'nest-zod-kit: @QueryArray: max must be a whole number >= 1.',
      ],
    ])('%s throws at declaration', (_, options, message) => {
      expect(() => QueryArray(Str({ max: 1 }), options as { max: number })).toThrow(message);
    });
    it.each<[string, unknown]>([
      ['one huge value', 'a,'.repeat(100_000)],
      ['many repeated keys', Array.from({ length: 100_000 }, () => 'a,b')],
    ])('%s: splitting stops one item past max, so only TOO_MANY is reported', (_, tags) => {
      expect(fail(Q_Array, { tags })).toEqual([{ field: 'tags', code: 'TOO_MANY', params: { max: 3 } }]);
    });
    it.each<[string, unknown, unknown[]]>([
      ['one value', 'a,b,c,d,e,f', ['a', 'b', 'c', 'd']],
      ['repeated keys', ['a,b', 'c', 'd,e', 'f'], ['a', 'b', 'c', 'd']],
      ['a repeated key that is not a string', ['a', 'b', 'c', 1, 'e'], ['a', 'b', 'c', 1]],
      ['values that are not strings past the limit', ['a', 'b', 'c', 'd', 5, 6], ['a', 'b', 'c', 'd']],
      ['a split value reaching the limit, then more', ['a,b,c,d', 'e', 7], ['a', 'b', 'c', 'd']],
    ])('%s: items past max + 1 are dropped before they are checked', (_, tags, items) => {
      expect(fail(Q_ArraySeen, { tags })).toEqual([{ field: 'tags', code: 'TOO_MANY', params: { max: 3 } }]);
      expect(seen.at(-1)).toEqual(items);
    });
  });

  describe('response', () => {
    @Dto('Q_ArrayResponse')
    class Q_ArrayResponse {
      @QueryArray(Str({ max: 2 }), { min: 2, max: 2 }) tags!: string[];
      @Optional() @QueryArray(QueryInt({ min: 1 }), { max: 1 }) ids?: number[] | null;
    }

    it('checks an array of the item type only: no size, split or item bounds', () => {
      expect(respond(Q_ArrayResponse, { tags: ['toolong', ' x ', 'z'], ids: [0, -5] })).toEqual({
        tags: ['toolong', ' x ', 'z'],
        ids: [0, -5],
      });
    });

    it.each<[unknown, object[]]>([
      ['a,b', [{ field: 'tags', code: 'INVALID_TYPE', params: { expected: 'array' } }]],
      [['a', 1], [{ field: 'tags.1', code: 'INVALID_TYPE', params: { expected: 'string' } }]],
    ])('%j → %j', (tags, details) => {
      expect(respondFail(Q_ArrayResponse, { tags })).toEqual(details);
    });
  });

  describe('OpenAPI', () => {
    it('shows the array and its items', () => {
      expect(prop(Q_Array, 'Q_Array', 'ids')).toEqual({
        type: 'array',
        items: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
        minItems: 2,
        maxItems: 4,
        nullable: true,
      });
      expect(prop(Q_Array, 'Q_Array', 'tags')).toEqual({
        type: 'array',
        items: { type: 'string', minLength: 1, maxLength: 5 },
        maxItems: 3,
      });
    });
  });
});

describe('PaginationQuery', () => {
  @Dto('Q_ListJobs')
  class Q_ListJobs extends PaginationQuery {
    @Optional() @Str({ max: 100 }) q?: string | null;
  }

  describe('accepts', () => {
    it.each<[object, object]>([
      [{}, { page: 1, limit: 20 }],
      [
        { page: '', limit: ' ' },
        { page: 1, limit: 20 },
      ],
      [{ page: null }, { page: 1, limit: 20 }],
      [
        { page: '1', limit: '1' },
        { page: 1, limit: 1 },
      ],
      [
        { page: '10000', limit: '100' },
        { page: 10_000, limit: 100 },
      ],
      [
        { page: ' 3 ', limit: '50' },
        { page: 3, limit: 50 },
      ],
    ])('%j → %j', (input, expected) => {
      expect(ok(PaginationQuery, input)).toEqual(expected);
    });
    it('a subclass keeps page and limit and adds its own fields', () => {
      expect(ok(Q_ListJobs, { q: 'nest', page: '2' })).toEqual({ q: 'nest', page: 2, limit: 20 });
    });
  });

  describe('rejects', () => {
    it.each<[object, object[]]>([
      [{ page: '0' }, [{ field: 'page', code: 'TOO_SMALL', params: { min: 1 } }]],
      [{ page: '10001' }, [{ field: 'page', code: 'TOO_BIG', params: { max: 10_000 } }]],
      [{ limit: '0' }, [{ field: 'limit', code: 'TOO_SMALL', params: { min: 1 } }]],
      [{ limit: '101' }, [{ field: 'limit', code: 'TOO_BIG', params: { max: 100 } }]],
      [{ page: '-1' }, [{ field: 'page', code: 'TOO_SMALL', params: { min: 1 } }]],
      [{ page: '1.5' }, [{ field: 'page', ...NUMBER }]],
      [{ page: ['1', '2'] }, [{ field: 'page', ...STRING }]],
      [{ page: 2 }, [{ field: 'page', ...STRING }]],
      [{ limit: '1'.padEnd(30, '0') }, [{ field: 'limit', code: 'TOO_BIG', params: { max: 100 } }]],
      [{ extra: '1' }, [{ field: 'extra', code: 'UNKNOWN_FIELD' }]],
    ])('%j → %j', (input, details) => {
      expect(fail(PaginationQuery, input)).toEqual(details);
    });
    it('a subclass reports every field in order', () => {
      expect(fail(Q_ListJobs, { page: '0', limit: '101', q: 'x'.repeat(101), extra: '1' })).toEqual([
        { field: 'page', code: 'TOO_SMALL', params: { min: 1 } },
        { field: 'limit', code: 'TOO_BIG', params: { max: 100 } },
        { field: 'q', code: 'TOO_LONG', params: { max: 100 } },
        { field: 'extra', code: 'UNKNOWN_FIELD' },
      ]);
    });
  });

  describe('OpenAPI', () => {
    it('shows page, limit and the subclass fields', () => {
      // zod 4.6 drops `default` (and `examples`) from the input JSON Schema of any schema that
      // contains a transform, and @QueryInt has to transform a string into a number.
      expect(jsonSchema(Q_ListJobs, 'Q_ListJobs').properties).toEqual({
        page: { type: 'integer', minimum: 1, maximum: 10_000 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        q: { type: 'string', minLength: 1, maxLength: 100, nullable: true },
      });
    });
  });
});

/** Applies `decorator` to a fresh DTO's `value` and builds its response schema. */
function responseOf(decorator: unknown): () => unknown {
  class Q_Untyped {
    value!: unknown;
  }
  (decorator as (target: object, key: string) => void)(Q_Untyped.prototype, 'value');
  Dto(uniqueName('Q_Untyped'))(Q_Untyped);
  return () => schemaOf(Q_Untyped, 'response');
}

describe('query decorators in a response: an extend callback that changes the type', () => {
  @Dto('Q_ResponseTyped')
  class Q_ResponseTyped {
    @QueryInt({ response: z.string() }, (i) => i.transform(String).pipe(z.string())) page!: string;
    @QueryBool({ response: z.literal(true) }, (b) => b.pipe(z.literal(true))) on!: true;
    @QueryArray(QueryInt(), { max: 3, response: z.number() }, (a) => a.transform((v) => v.length).pipe(z.number()))
    count!: number;
    @QueryBool({ response: z.union([z.boolean(), z.literal('unknown')]) }, (b) => b.or(z.literal('unknown')))
    widened!: boolean | 'unknown';
  }

  describe('accepts', () => {
    it('with { response }: what the response schema says, as written', () => {
      const sent = { page: '2', on: true, count: 2, widened: 'unknown' };
      expect(respond(Q_ResponseTyped, sent)).toStrictEqual(sent);
    });

    it('the request gives the property type', () => {
      expect(ok(Q_ResponseTyped, { page: '2', on: 'yes', count: '1,2', widened: 'no' })).toStrictEqual({
        page: '2',
        on: true,
        count: 2,
        widened: false,
      });
    });
  });

  describe('rejects', () => {
    it('with { response }: what the response schema rejects', () => {
      expect(respondFail(Q_ResponseTyped, { page: 2, on: false, count: [1, 2], widened: 'true' })).toStrictEqual([
        { field: 'page', code: 'INVALID_TYPE', params: { expected: 'string' } },
        { field: 'on', code: 'INVALID_OPTION', params: { options: ['true'] } },
        { field: 'count', code: 'INVALID_TYPE', params: { expected: 'number' } },
        { field: 'widened', code: 'INVALID_TYPE', params: { expected: 'union' } },
      ]);
    });

    it.each<[string, unknown]>([
      ['@QueryInt .transform()', QueryInt({}, (i) => i.transform(String))],
      ['@QueryBool .transform()', QueryBool({}, (b) => b.transform(Number))],
      ['@QueryArray .transform()', QueryArray(QueryInt(), { max: 3 }, (a) => a.transform((v) => new Set(v)))],
      ['@QueryInt .or()', QueryInt({}, (i) => i.or(z.literal('none')))],
      ['@QueryBool .default()', QueryBool({}, (b) => b.default(false))],
      ['@QueryArray .or()', QueryArray(DateTime(), { max: 2 }, (array) => array.or(z.literal('none')))],
    ])('%s without { response }: the response schema throws', (_label, decorator) => {
      expect(responseOf(decorator)).toThrow(
        "nest-zod-kit: 'Q_Untyped.value': its extend callback changes the value's type",
      );
    });
  });

  describe('edge cases', () => {
    it('a callback that keeps the type: the decorator response schema (an integer, a boolean, an array)', () => {
      @Dto(uniqueName('Q_ResponseSame'))
      class Q_ResponseSame {
        @QueryInt({ max: 1 }, (i) => i.refine((v) => v !== 3)) page!: number;
        @QueryBool({}, (b) => b.refine((v) => v)) on!: boolean;
        @QueryArray(QueryInt(), { max: 1 }, (a) => a.refine((v) => v.length > 5)) ids!: number[];
      }
      const sent = { page: 3, on: false, ids: [1, 2, 3] };
      expect(respond(Q_ResponseSame, sent)).toStrictEqual(sent);
    });

    it('a callback that keeps the type: QueryArray items keep their own response rules (a Date item is sent as an ISO string)', () => {
      @Dto(uniqueName('Q_ResponseDates'))
      class Q_ResponseDates {
        @QueryArray(DateTime(), { max: 2 }, (array) => array.refine((v) => v.length > 0)) dates!: string[];
      }
      const at = new Date('2025-01-02T03:04:05.000Z');
      expect(respond(Q_ResponseDates, { dates: [at] })).toStrictEqual({ dates: [at.toISOString()] });
    });
  });
});
