import { describe, expect, it } from 'vitest';
import { ArrayOf, Dto, ErrorCode, Field, Int, type IssueDetail, toIssueDetails, z } from '../../src/core/index.js';
import { mapIssue } from '../../src/core/issue-mapping.js';
import { fail } from './helpers.js';

/** A handcrafted zod issue at `v`. */
function issue(fields: Record<string, unknown>): z.core.$ZodIssue {
  return { path: ['v'], message: 'Invalid input', ...fields } as unknown as z.core.$ZodIssue;
}

/** A handcrafted zod issue at `v` that carries its input, as zod reports with `reportInput`. */
function inputIssue(fields: Record<string, unknown>): z.core.$ZodIssue {
  return issue({ input: 1, ...fields });
}

/** The details of `{ v: input }` parsed against `{ v: schema }` (every issue). */
function detailsOf(schema: z.ZodType, input: unknown): IssueDetail[] {
  const result = z.object({ v: schema }).safeParse({ v: input }, { reportInput: true });
  if (result.success) throw new Error('expected failure');
  return toIssueDetails(result.error.issues, { errors: 'all' });
}

/** One detail on `v`, with params when given. */
function onV(code: string, params?: Record<string, unknown>): IssueDetail[] {
  return [{ field: 'v', code, ...(params ? { params } : {}) }];
}

const file = new File(['abc'], 'a.txt');

describe('mapIssue', () => {
  describe('accepts: invalid_type without the input reads the message', () => {
    it.each<[string, string, IssueDetail[]]>([
      [
        'received undefined',
        'Invalid input: expected string, received undefined',
        [{ field: 'v', code: ErrorCode.REQUIRED }],
      ],
      ['received null', 'Invalid input: expected string, received null', [{ field: 'v', code: ErrorCode.REQUIRED }]],
      [
        'received number',
        'Invalid input: expected string, received number',
        [{ field: 'v', code: ErrorCode.INVALID_TYPE, params: { expected: 'string' } }],
      ],
    ])('%s', (_title, message, expected) => {
      expect(mapIssue(issue({ code: 'invalid_type', expected: 'string', message }))).toEqual(expected);
    });
  });

  describe('rejects', () => {
    it('an invalid_value without the input is INVALID_OPTION, never REQUIRED', () => {
      expect(mapIssue(issue({ code: 'invalid_value', values: ['a'] }))).toEqual([
        { field: 'v', code: ErrorCode.INVALID_OPTION, params: { options: ['a'] } },
      ]);
    });
  });

  describe('edge cases', () => {
    it('an input that is there decides, whatever the message says', () => {
      const message = 'Invalid input: expected string, received undefined';
      expect(mapIssue(issue({ code: 'invalid_type', expected: 'string', input: 5, message }))).toEqual([
        { field: 'v', code: ErrorCode.INVALID_TYPE, params: { expected: 'string' } },
      ]);
    });

    it.each<[string, PropertyKey[], string]>([
      ['a record key with a newline', ['v', 'a\nb'], 'v.a\\u000ab'],
      ['a record key with a bidi override', ['v', '\u202eevil', 0], 'v.\\u202eevil.0'],
      ['a 101-character record key', ['v', 'x'.repeat(101)], `v.${'x'.repeat(99)}…`],
      ['a symbol key', ['v', Symbol('s\n')], 'v.Symbol(s\\u000a)'],
    ])('every client-sent path segment is echoed escaped and cut: %s', (_title, path, field) => {
      expect(mapIssue(issue({ code: 'custom', path }))).toStrictEqual([{ field, code: ErrorCode.INVALID }]);
    });

    it('a record key from a real parse is echoed escaped', () => {
      expect(detailsOf(z.record(z.string(), z.int()), { 'a\nb': 'x' })).toStrictEqual([
        { field: 'v.a\\u000ab', code: ErrorCode.INVALID_TYPE, params: { expected: 'number' } },
      ]);
    });

    it("the issues of a union's one typed option keep the parsed input: a blank literal is REQUIRED (diff L7)", () => {
      const schema = z.union([z.object({ t: z.literal('a') }), z.string()]);
      const input = { t: '' };
      const result = schema.safeParse(input);
      expect(toIssueDetails(result.error?.issues ?? [], { input })).toStrictEqual([{ field: 't', code: 'REQUIRED' }]);
    });

    it.each<[string, z.ZodType]>([
      ['a union of literals', z.union([z.literal('a'), z.literal('b')])],
      ['an enum or a literal', z.union([z.enum(['a']), z.literal('b')])],
    ])('a blank string in a raw nested %s is REQUIRED, with reportInput (diff L8)', (_label, union) => {
      expect(detailsOf(z.object({ u: union }), { u: '' })).toStrictEqual([{ field: 'v.u', code: 'REQUIRED' }]);
      expect(detailsOf(z.object({ u: union }), { u: ' ' })).toStrictEqual([{ field: 'v.u', code: 'REQUIRED' }]);
      expect(detailsOf(z.object({ u: union }), { u: 'c' })).toStrictEqual([
        { field: 'v.u', code: 'INVALID_TYPE', params: { expected: 'union' } },
      ]);
    });

    it('a blank string in a union whose options are no literals stays INVALID_TYPE', () => {
      expect(detailsOf(z.union([z.number(), z.boolean()]), '')).toStrictEqual(
        onV('INVALID_TYPE', { expected: 'union' }),
      );
    });

    it('unrecognized keys are echoed escaped', () => {
      expect(mapIssue(issue({ code: 'unrecognized_keys', keys: ['ok', 'a\nb'] }))).toEqual([
        { field: 'v.ok', code: ErrorCode.UNKNOWN_FIELD },
        { field: 'v.a\\u000ab', code: ErrorCode.UNKNOWN_FIELD },
      ]);
    });
  });
});

describe('toIssueDetails: issue codes', () => {
  describe('rejects: zod issue → code and params', () => {
    it.each<[string, z.ZodType, unknown, string, Record<string, unknown> | undefined]>([
      ['invalid_type string', z.string(), 42, ErrorCode.INVALID_TYPE, { expected: 'string' }],
      ['invalid_type number', z.number(), '3', ErrorCode.INVALID_TYPE, { expected: 'number' }],
      ['invalid_type int', z.int(), 1.5, ErrorCode.INVALID_TYPE, { expected: 'int' }],
      ['invalid_type date', z.date(), new Date('nope'), ErrorCode.INVALID_TYPE, { expected: 'date' }],
      ['invalid_type nan', z.nan(), 1, ErrorCode.INVALID_TYPE, { expected: 'nan' }],
      ['invalid_type object', z.object({}), [], ErrorCode.INVALID_TYPE, { expected: 'object' }],
      ['too_small string', z.string().min(3), 'ab', ErrorCode.TOO_SHORT, { min: 3 }],
      ['too_small string length', z.string().length(3), 'ab', ErrorCode.TOO_SHORT, { min: 3 }],
      ['too_big string', z.string().max(2), 'abc', ErrorCode.TOO_LONG, { max: 2 }],
      ['too_small array', z.array(z.string()).min(1), [], ErrorCode.TOO_FEW, { min: 1 }],
      ['too_big array', z.array(z.string()).max(1), ['a', 'b'], ErrorCode.TOO_MANY, { max: 1 }],
      ['too_big tuple', z.tuple([z.string()]), ['a', 'b'], ErrorCode.TOO_MANY, { max: 1 }],
      ['too_small set', z.set(z.string()).min(1), new Set(), ErrorCode.TOO_FEW, { min: 1 }],
      ['too_big set', z.set(z.string()).max(1), new Set(['a', 'b']), ErrorCode.TOO_MANY, { max: 1 }],
      ['too_small file', z.file().min(10), file, ErrorCode.TOO_FEW, { min: 10 }],
      ['too_big file', z.file().max(1), file, ErrorCode.TOO_MANY, { max: 1 }],
      ['too_small number', z.number().min(1), 0, ErrorCode.TOO_SMALL, { min: 1 }],
      ['too_small number (exclusive)', z.number().gt(1), 1, ErrorCode.TOO_SMALL, { min: 1, inclusive: false }],
      ['too_big number', z.number().max(1), 2, ErrorCode.TOO_BIG, { max: 1 }],
      ['too_big int (safe range)', z.int(), 2 ** 60, ErrorCode.TOO_BIG, { max: Number.MAX_SAFE_INTEGER }],
      ['too_small bigint', z.bigint().min(5n), 1n, ErrorCode.TOO_SMALL, { min: 5 }],
      ['too_big bigint', z.bigint().max(5n), 9n, ErrorCode.TOO_BIG, { max: 5 }],
      [
        'too_small date',
        z.date().min(new Date('2024-01-01')),
        new Date('2023-06-01'),
        ErrorCode.TOO_EARLY,
        { min: '2024-01-01T00:00:00.000Z' },
      ],
      [
        'too_big date',
        z.date().max(new Date('2024-12-31')),
        new Date('2025-06-01'),
        ErrorCode.TOO_LATE,
        { max: '2024-12-31T00:00:00.000Z' },
      ],
      ['not_multiple_of number', z.number().multipleOf(5), 7, ErrorCode.NOT_MULTIPLE_OF, { multipleOf: 5 }],
      ['not_multiple_of bigint', z.bigint().multipleOf(5n), 7n, ErrorCode.NOT_MULTIPLE_OF, { multipleOf: 5 }],
      ['invalid_value enum', z.enum(['a', 'b']), 'c', ErrorCode.INVALID_OPTION, { options: ['a', 'b'] }],
      ['invalid_value literal', z.literal('only'), 'other', ErrorCode.INVALID_OPTION, { options: ['only'] }],
      ['invalid_value number literal', z.literal(1), 2, ErrorCode.INVALID_OPTION, { options: [1] }],
      [
        'invalid_union (no discriminator)',
        z.union([z.string(), z.number()]),
        true,
        ErrorCode.INVALID_TYPE,
        { expected: 'union' },
      ],
      [
        'invalid_union (xor, two matches)',
        z.xor([z.string(), z.string().min(1)]),
        'a',
        ErrorCode.INVALID_TYPE,
        { expected: 'union' },
      ],
      ['custom (refine, no code)', z.string().refine((s) => s !== 'bad'), 'bad', ErrorCode.INVALID, undefined],
    ])('%s', (_title, schema, input, code, params) => {
      expect(detailsOf(schema, input)).toEqual(onV(code, params));
    });
  });

  describe('rejects: string formats', () => {
    it.each<[string, z.ZodType, string, string]>([
      ['email', z.email(), 'nope', ErrorCode.INVALID_EMAIL],
      ['url', z.url(), 'nope', ErrorCode.INVALID_URL],
      ['date', z.iso.date(), '2024-13-40', ErrorCode.INVALID_DATE],
      ['datetime', z.iso.datetime(), 'yesterday', ErrorCode.INVALID_DATE],
      ['time', z.iso.time(), '25:00', ErrorCode.INVALID_DATE],
      ['duration', z.iso.duration(), 'soon', ErrorCode.INVALID_DATE],
      ['uuid', z.uuid(), 'nope', ErrorCode.INVALID_FORMAT],
      ['starts_with', z.string().startsWith('x'), 'abc', ErrorCode.INVALID_FORMAT],
      ['ends_with', z.string().endsWith('x'), 'abc', ErrorCode.INVALID_FORMAT],
      ['includes', z.string().includes('x'), 'abc', ErrorCode.INVALID_FORMAT],
      ['lowercase', z.string().lowercase(), 'ABC', ErrorCode.INVALID_FORMAT],
      ['ipv4', z.ipv4(), '999.1.1.1', ErrorCode.INVALID_FORMAT],
    ])('%s → %s with params.format', (format, schema, input, code) => {
      expect(detailsOf(schema, input)).toEqual(onV(code, { format }));
    });

    it('regex → INVALID_FORMAT without params (the pattern is an implementation detail)', () => {
      expect(detailsOf(z.string().regex(/^\d+$/), 'abc')).toEqual(onV(ErrorCode.INVALID_FORMAT));
    });
  });

  describe('rejects: keys, records and maps', () => {
    it('invalid_key (record key fails its schema) → INVALID_FORMAT at the key', () => {
      expect(detailsOf(z.record(z.string().max(1), z.string()), { zz: 'v' })).toEqual([
        { field: 'v.zz', code: ErrorCode.INVALID_FORMAT },
      ]);
    });

    it('an enum-keyed record: a missing key is REQUIRED, an extra key UNKNOWN_FIELD', () => {
      expect(detailsOf(z.record(z.enum(['k']), z.string()), { z: 'v' })).toEqual([
        { field: 'v.k', code: ErrorCode.REQUIRED },
        { field: 'v.z', code: ErrorCode.UNKNOWN_FIELD },
      ]);
    });

    it('a map value gets its own path', () => {
      expect(detailsOf(z.map(z.string(), z.number()), new Map([['k', 'x']]))).toEqual([
        { field: 'v.k', code: ErrorCode.INVALID_TYPE, params: { expected: 'number' } },
      ]);
    });

    it.each(['map', 'set'])('invalid_element (%s) → INVALID_FORMAT', (origin) => {
      expect(toIssueDetails([inputIssue({ code: 'invalid_element', origin, key: 'k', issues: [] })])).toEqual(
        onV(ErrorCode.INVALID_FORMAT),
      );
    });

    it('unrecognized_keys → one UNKNOWN_FIELD per key, at nested paths', () => {
      const schema = z.strictObject({ inner: z.strictObject({ a: z.string() }) });
      expect(detailsOf(schema, { inner: { a: 'x', b: 1, c: 2 }, d: 3 })).toEqual([
        { field: 'v.inner.b', code: ErrorCode.UNKNOWN_FIELD },
        { field: 'v.inner.c', code: ErrorCode.UNKNOWN_FIELD },
        { field: 'v.d', code: ErrorCode.UNKNOWN_FIELD },
      ]);
    });
  });

  describe('rejects: codes written as zod messages', () => {
    it.each<[string, z.ZodType, unknown, string, Record<string, unknown> | undefined]>([
      [
        'refine with a code',
        z.string().refine((s) => s !== 'bad', { error: 'INVALID_PHONE' }),
        'bad',
        'INVALID_PHONE',
        undefined,
      ],
      ['regex with a code', z.string().regex(/^0/, { error: 'STARTS_WITH_ZERO' }), '1', 'STARTS_WITH_ZERO', undefined],
      [
        'max with a code keeps params',
        z.string().max(3, { error: 'NAME_TOO_LONG' }),
        'abcd',
        'NAME_TOO_LONG',
        { max: 3 },
      ],
      ['type error with a code', z.string({ error: 'NOT_TEXT' }), 42, 'NOT_TEXT', { expected: 'string' }],
      ['enum with a code keeps options', z.enum(['a'], { error: 'BAD_CHOICE' }), 'b', 'BAD_CHOICE', { options: ['a'] }],
      ['a one-letter code', z.string().max(1, { error: 'X' }), 'ab', 'X', { max: 1 }],
      ['digits and underscores', z.string().max(1, { error: 'E_2FA_1' }), 'ab', 'E_2FA_1', { max: 1 }],
      ['prose is ignored', z.string().max(3, { error: 'not a code' }), 'abcd', ErrorCode.TOO_LONG, { max: 3 }],
      ['lower case is ignored', z.string().max(1, { error: 'too_long' }), 'ab', ErrorCode.TOO_LONG, { max: 1 }],
      ['a leading digit is ignored', z.string().max(1, { error: '1CODE' }), 'ab', ErrorCode.TOO_LONG, { max: 1 }],
      ['a dash is ignored', z.string().max(1, { error: 'BAD-CODE' }), 'ab', ErrorCode.TOO_LONG, { max: 1 }],
      [
        'custom prose → INVALID',
        z.string().refine((s) => s !== 'bad', { error: 'Bad value' }),
        'bad',
        ErrorCode.INVALID,
        undefined,
      ],
    ])('%s', (_title, schema, input, code, params) => {
      expect(detailsOf(schema, input)).toEqual(onV(code, params));
    });

    it('custom issues keep their params (a copy)', () => {
      const params = { limit: 2 };
      const schema = z.string().superRefine((_value, ctx) => {
        ctx.addIssue({ code: 'custom', message: 'WITH_PARAMS', params });
      });
      const details = detailsOf(schema, 'p');
      expect(details).toEqual(onV('WITH_PARAMS', { limit: 2 }));
      expect(details[0]?.params).not.toBe(params);
    });

    it.each<[string, z.ZodType, unknown]>([
      ['missing value of a type with a code', z.string({ error: 'NOT_TEXT' }), undefined],
      ['null value of a type with a code', z.string({ error: 'NOT_TEXT' }), null],
      ['blank enum value with a code', z.enum(['a'], { error: 'BAD_CHOICE' }), ''],
      ['whitespace literal value with a code', z.literal('a', { error: 'BAD_CHOICE' }), '  '],
    ])('REQUIRED ignores the message code: %s', (_title, schema, input) => {
      expect(detailsOf(schema, input)).toEqual(onV(ErrorCode.REQUIRED));
    });

    it('UNKNOWN_FIELD ignores the message code', () => {
      expect(detailsOf(z.strictObject({}, { error: 'NO_EXTRAS' }), { x: 1 })).toEqual([
        { field: 'v.x', code: ErrorCode.UNKNOWN_FIELD },
      ]);
    });
  });

  describe('edge cases: handcrafted issues', () => {
    it.each<[string, Record<string, unknown>, IssueDetail[]]>([
      [
        'a discriminated union issue without options (older zod)',
        { code: 'invalid_union', errors: [], discriminator: 'type', input: { type: 'x' } },
        onV(ErrorCode.INVALID_OPTION),
      ],
      [
        'a discriminated union issue on a non-object input',
        { code: 'invalid_union', errors: [], discriminator: 'type', input: 'x', options: ['a'] },
        onV(ErrorCode.INVALID_OPTION, { options: ['a'] }),
      ],
      [
        'a bigint bound on a number',
        { code: 'too_small', origin: 'number', minimum: 5n },
        onV(ErrorCode.TOO_SMALL, { min: 5 }),
      ],
      [
        'a Date bound on a non-date origin',
        { code: 'too_big', origin: 'number', maximum: new Date(0) },
        onV(ErrorCode.TOO_BIG, { max: '1970-01-01T00:00:00.000Z' }),
      ],
      [
        'a Date object as a date bound',
        { code: 'too_small', origin: 'date', minimum: new Date('2024-01-01') },
        onV(ErrorCode.TOO_EARLY, { min: '2024-01-01T00:00:00.000Z' }),
      ],
      [
        'a non-finite date bound',
        { code: 'too_big', origin: 'date', maximum: Number.NaN },
        onV(ErrorCode.TOO_LATE, { max: Number.NaN }),
      ],
      [
        'a date bound that is not a number',
        { code: 'too_big', origin: 'date', maximum: 'soon' },
        onV(ErrorCode.TOO_LATE, { max: 'soon' }),
      ],
      ['an unknown origin', { code: 'too_small', origin: 'weird', minimum: 1 }, onV(ErrorCode.TOO_SMALL, { min: 1 })],
      ['a future issue code', { code: 'future_issue' }, onV(ErrorCode.INVALID)],
      ['a future issue code with a code message', { code: 'future_issue', message: 'SOME_CODE' }, onV('SOME_CODE')],
      ['the code "toString"', { code: 'toString' }, onV(ErrorCode.INVALID)],
      ['the code "__proto__"', { code: '__proto__' }, onV(ErrorCode.INVALID)],
      ['the code "constructor"', { code: 'constructor' }, onV(ErrorCode.INVALID)],
      ['the code "hasOwnProperty"', { code: 'hasOwnProperty' }, onV(ErrorCode.INVALID)],
      ['a custom issue without params', { code: 'custom', message: 'MY_CODE' }, onV('MY_CODE')],
      [
        'an invalid_type with an undefined input',
        { code: 'invalid_type', expected: 'string', input: undefined },
        onV(ErrorCode.REQUIRED),
      ],
    ])('%s', (_title, fields, expected) => {
      expect(toIssueDetails([issue(fields)])).toEqual(expected);
    });

    it('an empty list gives no details', () => {
      expect(toIssueDetails([])).toEqual([]);
    });

    it('paths are joined with dots, numbers included', () => {
      const result = z
        .object({ list: z.array(z.object({ n: z.string() })) })
        .safeParse({ list: [{ n: 'a' }, { n: 1 }] }, { reportInput: true });
      if (result.success) throw new Error('expected failure');
      expect(toIssueDetails(result.error.issues)).toEqual([
        { field: 'list.1.n', code: ErrorCode.INVALID_TYPE, params: { expected: 'string' } },
      ]);
    });

    // A file without a MIME type has `type: ''`, which the blank check takes for a missing value.
    it('a file failing .mime() with an empty type is reported as REQUIRED', () => {
      expect(detailsOf(z.file().mime('image/png'), file)).toEqual(onV(ErrorCode.REQUIRED));
    });
  });
});

/** The details of `{ v: input }` parsed against `{ v: schema }` without `reportInput` (issues carry no input). */
function detailsWithoutInput(schema: z.ZodType, input: unknown): IssueDetail[] {
  const result = z.object({ v: schema }).safeParse({ v: input });
  if (result.success) throw new Error('expected failure');
  return toIssueDetails(result.error.issues, { errors: 'all' });
}

describe('toIssueDetails: numeric bounds', () => {
  describe('rejects: an exclusive bound says inclusive: false', () => {
    it.each<[string, z.ZodType, unknown, string, Record<string, unknown>]>([
      ['gt', z.number().gt(1), 1, ErrorCode.TOO_SMALL, { min: 1, inclusive: false }],
      ['positive', z.number().positive(), 0, ErrorCode.TOO_SMALL, { min: 0, inclusive: false }],
      ['lt', z.number().lt(5), 5, ErrorCode.TOO_BIG, { max: 5, inclusive: false }],
      ['negative', z.number().negative(), 0, ErrorCode.TOO_BIG, { max: 0, inclusive: false }],
      ['bigint gt', z.bigint().gt(5n), 5n, ErrorCode.TOO_SMALL, { min: 5, inclusive: false }],
      ['bigint lt', z.bigint().lt(5n), 5n, ErrorCode.TOO_BIG, { max: 5, inclusive: false }],
    ])('%s', (_title, schema, input, code, params) => {
      expect(detailsOf(schema, input)).toEqual(onV(code, params));
    });
  });

  describe('edge cases: an inclusive bound has no inclusive key', () => {
    it.each<[string, z.ZodType, unknown, string, Record<string, unknown>]>([
      ['min', z.number().min(1), 0, ErrorCode.TOO_SMALL, { min: 1 }],
      ['max', z.number().max(1), 2, ErrorCode.TOO_BIG, { max: 1 }],
      ['nonnegative', z.number().nonnegative(), -1, ErrorCode.TOO_SMALL, { min: 0 }],
      ['nonpositive', z.number().nonpositive(), 1, ErrorCode.TOO_BIG, { max: 0 }],
      ['string min (sizes are always inclusive)', z.string().min(2), 'a', ErrorCode.TOO_SHORT, { min: 2 }],
    ])('%s', (_title, schema, input, code, params) => {
      expect(detailsOf(schema, input)).toEqual(onV(code, params));
    });
  });
});

describe('toIssueDetails: plain unions', () => {
  describe('rejects', () => {
    it('a union of objects, parsed without reportInput and given the input: INVALID_TYPE (the input is not read)', () => {
      const schema = z.object({ v: z.union([z.object({ a: z.string() }), z.object({ b: z.string() })]) });
      const input = { v: 'x' };
      const result = schema.safeParse(input);
      expect(toIssueDetails(result.error?.issues ?? [], { input })).toEqual([
        { field: 'v', code: ErrorCode.INVALID_TYPE, params: { expected: 'union' } },
      ]);
    });

    it("a union's own error code wins over the details of the option the value had the type of", () => {
      const typed = issue({ code: 'too_small', origin: 'number', minimum: 0, inclusive: true, path: [], input: -1 });
      const untyped = issue({ code: 'invalid_type', expected: 'string', path: [], input: -1 });
      const union = issue({ code: 'invalid_union', message: 'BAD_COUNT', errors: [[typed], [untyped]], input: -1 });
      expect(toIssueDetails([union])).toEqual([{ field: 'v', code: 'BAD_COUNT', params: { expected: 'union' } }]);
    });
  });
});

describe('toIssueDetails: options', () => {
  enum Err_Level {
    Low = 1,
    High = 2,
  }

  /** Mixed values, as an enum-like object (a mixed TS enum is lint-banned). */
  const Err_Mixed = { Text: 'text', One: 1 } as const;

  describe('rejects: numbers stay numbers, the rest become strings', () => {
    it.each<[string, z.ZodType, unknown, unknown[]]>([
      ['a numeric TS enum', z.enum(Err_Level), 3, [1, 2]],
      ['a mixed enum-like object', z.enum(Err_Mixed), 'x', ['text', 1]],
      ['number literals', z.literal([1, 2]), 3, [1, 2]],
      ['a bigint literal', z.literal(5n), 6n, ['5']],
      ['a boolean literal', z.literal(true), false, ['true']],
    ])('%s', (_title, schema, input, options) => {
      expect(detailsOf(schema, input)).toEqual(onV(ErrorCode.INVALID_OPTION, { options }));
    });
  });

  describe('edge cases', () => {
    it('discriminator options keep numbers too', () => {
      const details = toIssueDetails([
        inputIssue({
          code: 'invalid_union',
          errors: [],
          discriminator: 'k',
          input: { k: 'x' },
          options: [1, 'a', null],
        }),
      ]);
      expect(details).toEqual(onV(ErrorCode.INVALID_OPTION, { options: [1, 'a', 'null'] }));
    });
  });
});

describe('toIssueDetails: issues parsed without reportInput', () => {
  describe('accepts what the English message tells', () => {
    it.each<[string, z.ZodType, unknown, IssueDetail[]]>([
      ['a missing value', z.string(), undefined, onV(ErrorCode.REQUIRED)],
      ['a null value', z.number(), null, onV(ErrorCode.REQUIRED)],
      ['a wrong type', z.string(), 42, onV(ErrorCode.INVALID_TYPE, { expected: 'string' })],
      ['a too long value', z.string().max(1), 'ab', onV(ErrorCode.TOO_LONG, { max: 1 })],
    ])('%s', (_title, schema, input, expected) => {
      expect(detailsWithoutInput(schema, input)).toEqual(expected);
    });
  });

  describe('edge cases: what cannot be told without the input', () => {
    it.each<[string, z.ZodType, unknown, IssueDetail[]]>([
      [
        'a missing value of a type with a code message: the code',
        z.string({ error: 'NOT_TEXT' }),
        undefined,
        onV('NOT_TEXT', { expected: 'string' }),
      ],
      [
        'a missing value with a prose message: INVALID_TYPE',
        z.string({ error: 'Please enter text' }),
        undefined,
        onV(ErrorCode.INVALID_TYPE, { expected: 'string' }),
      ],
      ['a blank enum value: INVALID_OPTION', z.enum(['a']), '', onV(ErrorCode.INVALID_OPTION, { options: ['a'] })],
      [
        'a missing enum value: INVALID_OPTION',
        z.enum(['a']),
        undefined,
        onV(ErrorCode.INVALID_OPTION, { options: ['a'] }),
      ],
    ])('%s', (_title, schema, input, expected) => {
      expect(detailsWithoutInput(schema, input)).toEqual(expected);
    });

    it('a handcrafted invalid_type without input or message is INVALID_TYPE', () => {
      const raw = { code: 'invalid_type', expected: 'string', path: ['v'], message: '' } as unknown as z.core.$ZodIssue;
      expect(toIssueDetails([raw])).toEqual(onV(ErrorCode.INVALID_TYPE, { expected: 'string' }));
    });
  });
});

describe('a plain union (z.union, z.xor) that received nothing', () => {
  const union = z.union([z.string().max(5), z.number()]);
  const xor = z.xor([z.string(), z.number()]);

  @Dto('IssueMapping_Unions')
  class IssueMapping_Unions {
    @Field(z.union([z.string().max(5), z.number()])) v!: string | number;
    @ArrayOf(z.union([z.string(), z.number()]), { max: 3 }) xs!: (string | number)[];
  }

  describe('accepts: REQUIRED, like any other required value', () => {
    it.each<[string, z.ZodType, unknown]>([
      ['z.union, undefined', union, undefined],
      ['z.union, null', union, null],
      ['z.xor, undefined', xor, undefined],
      ['z.xor, null', xor, null],
    ])('%s', (_title, schema, input) => {
      expect(detailsOf(schema, input)).toEqual(onV(ErrorCode.REQUIRED));
    });

    it.each<[string, unknown, IssueDetail[]]>([
      ['a missing field', { xs: [1] }, [{ field: 'v', code: ErrorCode.REQUIRED }]],
      ['a null field', { v: null, xs: [1] }, [{ field: 'v', code: ErrorCode.REQUIRED }]],
      ['a blank field', { v: '  ', xs: [1] }, [{ field: 'v', code: ErrorCode.REQUIRED }]],
      [
        'null and blank items',
        { v: 1, xs: [null, '', 2] },
        [
          { field: 'xs.0', code: ErrorCode.REQUIRED },
          { field: 'xs.1', code: ErrorCode.REQUIRED },
        ],
      ],
    ])('in a DTO: %s', (_title, input, expected) => {
      expect(fail(IssueMapping_Unions, input)).toStrictEqual(expected);
    });

    it.each<[string, unknown]>([
      ['undefined', undefined],
      ['null', null],
    ])('without reportInput: %s (every option received nothing)', (_title, input) => {
      const result = z.object({ v: union }).safeParse({ v: input });
      expect(toIssueDetails(result.error?.issues ?? [])).toEqual(onV(ErrorCode.REQUIRED));
    });
  });

  describe('rejects: INVALID_TYPE for a value of no option', () => {
    it.each<[string, z.ZodType, unknown]>([
      ['z.union, a boolean', union, true],
      ['z.union, an empty string (not blank-normalized outside a field)', z.union([z.number(), z.boolean()]), ''],
      ['z.xor, an object', xor, {}],
    ])('%s', (_title, schema, input) => {
      expect(detailsOf(schema, input)).toEqual(onV(ErrorCode.INVALID_TYPE, { expected: 'union' }));
    });

    it('without reportInput: a boolean', () => {
      const result = z.object({ v: union }).safeParse({ v: true });
      expect(toIssueDetails(result.error?.issues ?? [])).toEqual(onV(ErrorCode.INVALID_TYPE, { expected: 'union' }));
    });

    it.each<[string, z.ZodType, unknown]>([
      ['two options of the type, both broken', z.union([z.string().min(3), z.email()]), 'a'],
      ['a value of no option', z.union([z.number().min(0), z.literal('many')]), 'x'],
    ])('%s: INVALID_TYPE (no one option to report)', (_title, schema, input) => {
      expect(detailsOf(schema, input)).toEqual(onV(ErrorCode.INVALID_TYPE, { expected: 'union' }));
    });
  });

  describe('rejects: the details of the one option the value had the type of (diff #10)', () => {
    it.each<[string, z.ZodType, unknown, IssueDetail[]]>([
      [
        'a number below the min of a number-or-literal union',
        z.union([z.number().min(0), z.literal('many')]),
        -1,
        onV(ErrorCode.TOO_SMALL, { min: 0 }),
      ],
      [
        'a string too short, the other option a number',
        z.union([z.string().min(3), z.number()]),
        'a',
        onV(ErrorCode.TOO_SHORT, { min: 3 }),
      ],
      [
        'an object option failing inside it',
        z.union([z.object({ a: z.string() }), z.number()]),
        { a: 1 },
        [{ field: 'v.a', code: ErrorCode.INVALID_TYPE, params: { expected: 'string' } }],
      ],
    ])('%s', (_title, schema, input, expected) => {
      expect(detailsOf(schema, input)).toEqual(expected);
    });

    it("a decorator extended with .or(…): the decorator's own code (decorators #6)", () => {
      @Dto('IssueMapping_IntOrMany')
      class IssueMapping_IntOrMany {
        @Int({ min: 0, response: z.union([z.number(), z.literal('many')]) }, (n) => n.or(z.literal('many')))
        count!: number | 'many';
      }
      expect(fail(IssueMapping_IntOrMany, { count: -1 })).toEqual([
        { field: 'count', code: ErrorCode.TOO_SMALL, params: { min: 0 } },
      ]);
      expect(fail(IssueMapping_IntOrMany, { count: 'few' })).toEqual([
        { field: 'count', code: ErrorCode.INVALID_TYPE, params: { expected: 'union' } },
      ]);
    });
  });

  describe('edge cases: handcrafted issues without the input', () => {
    const nothing = {
      code: 'invalid_type',
      expected: 'string',
      path: [],
      message: 'expected string, received undefined',
    };
    it.each<[string, unknown[][]]>([
      ['no options', []],
      ['an option with no issue', [[nothing], []]],
      [
        'an option failing with another code',
        [[nothing], [{ code: 'invalid_value', values: ['a'], path: [], message: 'x' }]],
      ],
      ['an option that received something', [[nothing], [{ ...nothing, message: 'expected string, received number' }]]],
    ])('%s → INVALID_TYPE', (_title, errors) => {
      expect(mapIssue(issue({ code: 'invalid_union', errors }))).toEqual(
        onV(ErrorCode.INVALID_TYPE, { expected: 'union' }),
      );
    });

    it("an option failing deeper down: that option's issue, at its path", () => {
      expect(mapIssue(issue({ code: 'invalid_union', errors: [[nothing], [{ ...nothing, path: ['a'] }]] }))).toEqual([
        { field: 'v.a', code: ErrorCode.REQUIRED },
      ]);
    });
  });
});

describe('mapIssue with the parsed value (issues without their own input)', () => {
  const literals = z.object({ v: z.union([z.literal('a'), z.literal('b')]) });
  const enumField = z.object({ v: z.enum(['a', 'b']) });

  /** The details of `schema` for `input`, parsed without `reportInput`, with the parsed value given to `mapIssue`. */
  function withParsed(schema: z.ZodType, input: unknown): IssueDetail[] {
    const result = schema.safeParse(input);
    return (result.error?.issues ?? []).flatMap((item) => mapIssue(item, { input }));
  }

  describe('accepts: REQUIRED for a blank value', () => {
    it.each<[string, unknown]>([
      ['missing', {}],
      ['undefined', { v: undefined }],
      ['null', { v: null }],
      ['an empty string', { v: '' }],
      ['whitespace', { v: '  ' }],
      ['an object holding only a __proto__ key', JSON.parse('{"__proto__": {}}')],
    ])('a union of literals: %s', (_title, input) => {
      expect(withParsed(literals, input)).toStrictEqual(onV(ErrorCode.REQUIRED));
    });

    it.each<[string, unknown]>([
      ['missing', {}],
      ['null', { v: null }],
    ])('an enum: %s', (_title, input) => {
      expect(withParsed(enumField, input)).toStrictEqual(onV(ErrorCode.REQUIRED));
    });

    it('a missing key named like an Object.prototype member', () => {
      const schema = z.object({ constructor: z.union([z.literal('a'), z.literal('b')]) });
      expect(withParsed(schema, {})).toStrictEqual([{ field: 'constructor', code: ErrorCode.REQUIRED }]);
    });

    it('an array item', () => {
      expect(
        withParsed(z.object({ v: z.array(z.union([z.literal('a'), z.literal(1)])) }), { v: ['a', null] }),
      ).toStrictEqual([{ field: 'v.1', code: ErrorCode.REQUIRED }]);
    });
  });

  describe('accepts: REQUIRED for a blank discriminator of a discriminated union (errors F6)', () => {
    const tagged = z.object({
      v: z.discriminatedUnion('type', [z.object({ type: z.literal('a') }), z.object({ type: z.literal('b') })]),
    });
    it.each<[string, unknown]>([
      ['missing', { v: {} }],
      ['null', { v: { type: null } }],
      ['an empty string', { v: { type: '' } }],
      ['whitespace', { v: { type: '  ' } }],
    ])('%s', (_title, input) => {
      expect(withParsed(tagged, input)).toStrictEqual([{ field: 'v.type', code: ErrorCode.REQUIRED }]);
    });

    it('a discriminator of no option: INVALID_OPTION with the options', () => {
      expect(withParsed(tagged, { v: { type: 'c' } })).toStrictEqual([
        { field: 'v.type', code: ErrorCode.INVALID_OPTION, params: { options: ['a', 'b'] } },
      ]);
    });
  });

  describe('rejects: a value that is there keeps its code', () => {
    it('a union of literals: INVALID_TYPE', () => {
      expect(withParsed(literals, { v: 'c' })).toStrictEqual(onV(ErrorCode.INVALID_TYPE, { expected: 'union' }));
    });

    it('an enum: INVALID_OPTION', () => {
      expect(withParsed(enumField, { v: 'c' })).toStrictEqual(onV(ErrorCode.INVALID_OPTION, { options: ['a', 'b'] }));
    });
  });

  describe('edge cases', () => {
    it('a path through a value that is no object or array (a preprocess reshaped it): the issue as it is', () => {
      const split = z.object({ v: z.preprocess((value) => String(value).split(','), z.array(z.enum(['a']))) });
      expect(withParsed(split, { v: 'a,' })).toStrictEqual([
        { field: 'v.1', code: ErrorCode.INVALID_OPTION, params: { options: ['a'] } },
      ]);
    });

    it.each<[string, unknown]>([
      [
        'a class instance',
        {
          v: new (class IssueMapping_Box {
            readonly x = null;
          })(),
        },
      ],
      ['a Map', { v: new Map([['x', null]]) }],
    ])('a path through %s is not followed: the issue as it is', (_title, input) => {
      const handcrafted = {
        code: 'invalid_value',
        values: ['a'],
        path: ['v', 'x'],
        message: 'x',
      } as unknown as z.core.$ZodIssue;
      expect(mapIssue(handcrafted, { input })).toStrictEqual([
        { field: 'v.x', code: ErrorCode.INVALID_OPTION, params: { options: ['a'] } },
      ]);
    });

    it('an issue with its own input, or of another code, ignores the parsed value', () => {
      const withInput = literals.safeParse({ v: 'c' }, { reportInput: true }).error?.issues[0];
      expect(withInput && mapIssue(withInput, { input: { v: null } })).toStrictEqual(
        onV(ErrorCode.INVALID_TYPE, { expected: 'union' }),
      );
      const typed = z.object({ v: z.string() }).safeParse({ v: 5 }).error?.issues[0];
      expect(typed && mapIssue(typed, { input: { v: null } })).toStrictEqual(
        onV(ErrorCode.INVALID_TYPE, { expected: 'string' }),
      );
    });
  });
});
