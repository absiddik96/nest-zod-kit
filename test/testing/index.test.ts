import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { ArrayOf, Check, Dto, Field, Int, Optional, safeParseDto, Str, z } from '../../src/core/index.js';
import { NEST_ZOD_BINDER } from '../../src/nest/index.js';
import { collectRouteViolations, expectInvalid, expectValid, type RouteViolation } from '../../src/testing/index.js';
import type { IssueDetail } from '../../src/core/types.js';
import { createApp } from '../nest/fixtures.js';

@Dto('Testing_Job')
class Testing_Job {
  @Str({ min: 1, max: 5 }) company!: string;
  @Field(z.email()) contact!: string;
  @ArrayOf(Str({ max: 3 }), { max: 2 }) tags!: string[];
  /** Fails twice for `'ab'` (too short and not digits). */
  @Optional() @Field(z.string().min(5).regex(/^\d+$/)) code?: string | null;
}

@Dto('Testing_Pair')
@Check((pair: Testing_Pair) => pair.a !== pair.b, { error: 'SAME_VALUES' })
class Testing_Pair {
  @Field(z.int()) a!: number;
  @Field(z.int()) b!: number;
}

@Dto('Testing_Range')
@Check((range: Testing_Range) => range.max >= range.min, {
  error: 'RANGE',
  path: ['max'],
  params: { limits: { min: 0, list: [1, 2] } },
})
class Testing_Range {
  @Field(z.int()) min!: number;
  @Field(z.int()) max!: number;
}

@Dto('Testing_Values')
class Testing_Values {
  @Field(z.bigint()) big!: bigint;
  @Optional() @Field(z.map(z.string(), z.int())) map?: Map<string, number> | null;
  @Optional() @Field(z.set(z.string())) set?: Set<string> | null;
  @Optional() @Field(z.any()) any?: unknown;
}

@Dto('Testing_When')
@Check(() => false, { error: 'WHEN', params: { when: new Date(0), tags: new Set(['a']), names: new Map([['a', 1]]) } })
class Testing_When {
  @Field(z.int()) n!: number;
}

@Dto('Testing_Small')
class Testing_Small {
  @Str({ max: 3 }) a!: string;
  @Int({ min: 1 }) n!: number;
}

/** A cycle: `{ self: [Circular] }`. */
function cyclic(): Record<string, unknown> {
  const value: Record<string, unknown> = {};
  value.self = value;
  return value;
}

/** `[1, <hole>]`: an array of length 2 with no item at index 1. */
function withHole(): unknown[] {
  const list: unknown[] = [1];
  list.length = 2;
  return list;
}

/** `text` as a literal inside a regular expression. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The default run count stays small so the suite is fast; `PBT_RUNS=10000` searches harder. */
const PBT_RUNS = Number(process.env.PBT_RUNS ?? 100);

const job = { company: ' Acme ', contact: 'A@B.co', tags: [] };

/** DTOs whose constructor cannot be called from outside: every API takes them (VERIFY6-types N3). */
@Dto('Testing_Protected')
class Testing_Protected {
  @Str({ max: 3 }) name!: string;
  protected constructor() {
    // Only subclasses may construct it.
  }
}

@Dto('Testing_Private')
class Testing_Private {
  @Int() n!: number;
  private constructor() {
    // Nothing outside may construct it.
  }
}

describe('DTOs with a protected or private constructor', () => {
  it('expectValid and expectInvalid take them, and type the parsed value', () => {
    const parsed: Testing_Protected = expectValid(Testing_Protected, { name: 'abc' });
    expect(parsed).toEqual({ name: 'abc' });
    expect(expectInvalid(Testing_Private, { n: 'x' }, [{ field: 'n', code: 'INVALID_TYPE' }])).toHaveLength(1);
  });
});

describe('expectValid', () => {
  describe('accepts', () => {
    it('returns the parsed value', () => {
      expect(expectValid(Testing_Job, job)).toEqual({ company: 'Acme', contact: 'A@B.co', tags: [] });
    });

    it("takes { errors: 'first' } and still returns the parsed value", () => {
      expect(expectValid(Testing_Pair, { a: 1, b: 2 }, { errors: 'first' })).toEqual({ a: 1, b: 2 });
    });
  });

  describe('rejects', () => {
    it('throws an error listing every issue (all issues by default)', () => {
      expect(() => expectValid(Testing_Job, { company: '', contact: 'x', tags: [], code: 'ab' })).toThrow(
        new Error(
          'Expected Testing_Job to accept the input, but it reported:\n' +
            '  - company REQUIRED\n' +
            '  - contact INVALID_EMAIL {"format":"email"}\n' +
            '  - code TOO_SHORT {"min":5}\n' +
            '  - code INVALID_FORMAT',
        ),
      );
    });

    it("{ errors: 'first' } lists one issue per field", () => {
      expect(() => expectValid(Testing_Job, { ...job, code: 'ab' }, { errors: 'first' })).toThrow(
        new Error('Expected Testing_Job to accept the input, but it reported:\n  - code TOO_SHORT {"min":5}'),
      );
    });

    it('a bigint in reported params is printed, not a TypeError', () => {
      @Dto('Testing_BigParam')
      @Check(() => false, { error: 'BIG', params: { n: 5n } })
      class Testing_BigParam {
        @Field(z.int()) n!: number;
      }
      expect(() => expectValid(Testing_BigParam, { n: 1 })).toThrow(
        new Error('Expected Testing_BigParam to accept the input, but it reported:\n  - (root) BIG {"n":"5n"}'),
      );
    });

    it('a root issue is listed as (root)', () => {
      expect(() => expectValid(Testing_Pair, { a: 1, b: 1 })).toThrow(
        new Error('Expected Testing_Pair to accept the input, but it reported:\n  - (root) SAME_VALUES'),
      );
    });
  });

  describe('edge cases', () => {
    it.each([
      ['null', null],
      ['undefined', undefined],
      ['an array', [job]],
      ['a string', 'job'],
    ])('%s → throws', (_title, input) => {
      expect(() => expectValid(Testing_Job, input)).toThrow(/^Expected Testing_Job to accept the input/);
    });
  });
});

describe('expectInvalid', () => {
  describe('accepts', () => {
    it('checks the expected entries and returns every detail (all issues by default)', () => {
      expect(
        expectInvalid(Testing_Job, { ...job, code: 'ab' }, [
          { field: 'code', code: 'TOO_SHORT', params: { min: 5 } },
          { field: 'code', code: 'INVALID_FORMAT' },
        ]),
      ).toEqual([
        { field: 'code', code: 'TOO_SHORT', params: { min: 5 } },
        { field: 'code', code: 'INVALID_FORMAT' },
      ]);
    });

    it.each<[string, Parameters<typeof expectInvalid>[2]]>([
      ['field and code (params ignored)', [{ field: 'code', code: 'TOO_SHORT' }]],
      ['code only', [{ code: 'INVALID_FORMAT' }]],
      ['field only', [{ field: 'code' }]],
      ['params only', [{ params: { min: 5 } }]],
      ['an empty entry (matches any detail)', [{}]],
      ['no entries', []],
      ['the same entry twice', [{ code: 'TOO_SHORT' }, { code: 'TOO_SHORT' }]],
    ])('an entry matches on the keys it gives: %s', (_title, expected) => {
      expect(expectInvalid(Testing_Job, { ...job, code: 'ab' }, expected)).toHaveLength(2);
    });

    it('a root detail matches field: null', () => {
      expect(expectInvalid(Testing_Pair, { a: 1, b: 1 }, [{ field: null, code: 'SAME_VALUES' }])).toEqual([
        { field: null, code: 'SAME_VALUES' },
      ]);
    });

    it('params are compared as a whole, nested objects and arrays included', () => {
      expect(
        expectInvalid(Testing_Range, { min: 2, max: 1 }, [
          { field: 'max', code: 'RANGE', params: { limits: { min: 0, list: [1, 2] } } },
        ]),
      ).toEqual([{ field: 'max', code: 'RANGE', params: { limits: { min: 0, list: [1, 2] } } }]);
    });

    it('params with equal Dates, Sets and Maps match', () => {
      expect(
        expectInvalid(Testing_When, { n: 1 }, [
          { code: 'WHEN', params: { when: new Date(0), tags: new Set(['a']), names: new Map([['a', 1]]) } },
        ]),
      ).toHaveLength(1);
    });

    it('a key set to undefined counts as not given', () => {
      const entry = { field: undefined, code: 'TOO_LONG', params: undefined } as unknown as Partial<IssueDetail>;
      expect(expectInvalid(Testing_Small, { a: 'abcd', n: 1 }, [entry])).toEqual([
        { field: 'a', code: 'TOO_LONG', params: { max: 3 } },
      ]);
    });

    it('two invalid Dates are equal', () => {
      @Dto('Testing_BadDate')
      @Check(() => false, { error: 'BAD_DATE', params: { when: new Date(Number.NaN) } })
      class Testing_BadDate {
        @Field(z.int()) n!: number;
      }
      expect(expectInvalid(Testing_BadDate, { n: 1 }, [{ params: { when: new Date('nope') } }])).toHaveLength(1);
    });

    it("{ errors: 'first' } returns one issue per field", () => {
      expect(expectInvalid(Testing_Job, { ...job, code: 'ab' }, [{ code: 'TOO_SHORT' }], { errors: 'first' })).toEqual([
        { field: 'code', code: 'TOO_SHORT', params: { min: 5 } },
      ]);
    });
  });

  describe('rejects', () => {
    it('valid input → throws with the parsed value', () => {
      expect(() => expectInvalid(Testing_Job, job, [])).toThrow(
        new Error(
          'Expected Testing_Job to reject the input, but it was accepted as:\n' +
            JSON.stringify({ company: 'Acme', contact: 'A@B.co', tags: [] }, null, 2),
        ),
      );
    });

    it.each<[string, Record<string, unknown>, string]>([
      ['a bigint', { big: 5n }, '"big": "5n"'],
      [
        'a Map (as its entries)',
        { big: 1n, map: new Map([['a', 1]]) },
        '"map": [\n    [\n      "a",\n      1\n    ]\n  ]',
      ],
      ['a Set (as its values)', { big: 1n, set: new Set(['a']) }, '"set": [\n    "a"\n  ]'],
      [
        'the same object twice (not a cycle)',
        { big: 1n, any: [job, job] },
        '"tags": []\n    },\n    {\n      "company": " Acme "',
      ],
    ])('valid input with %s → the accepted value is printed, not a TypeError', (_title, input, printed) => {
      expect(() => expectInvalid(Testing_Values, input, [])).toThrow(
        new RegExp(
          `^Expected Testing_Values to reject the input, but it was accepted as:\\n[^]*${escapeRegExp(printed)}`,
        ),
      );
    });

    it('a value JSON cannot write (a throwing toJSON) → [unprintable]', () => {
      const any = {
        toJSON(): never {
          throw new Error('no');
        },
      };
      expect(() => expectInvalid(Testing_Values, { big: 1n, any }, [])).toThrow(
        new Error('Expected Testing_Values to reject the input, but it was accepted as:\n[unprintable]'),
      );
    });

    it.each<[string, Parameters<typeof expectInvalid>[1]]>([
      ['an invalid input', { a: 'abcd', n: 1 }],
      ['a valid input', { a: 'a', n: 1 }],
    ])("an entry with 'message' → throws up front, it can never match (%s)", (_title, input) => {
      expect(() => expectInvalid(Testing_Small, input, [{ field: 'a', code: 'TOO_LONG', message: 'x' }])).toThrow(
        new Error(
          "nest-zod-kit: expectInvalid does not translate, so an expected 'message' never matches. Match on field, code and params; check messages with translateDetails().",
        ),
      );
    });

    it('expected params with a cycle are printed', () => {
      expect(() => expectInvalid(Testing_Small, { a: 'abcd', n: 1 }, [{ params: cyclic() }])).toThrow(
        new Error('Testing_Small did not report:\n  -   {"self":"[Circular]"}\nIt reported:\n  - a TOO_LONG {"max":3}'),
      );
    });

    it('expected params with a bigint are printed', () => {
      expect(() => expectInvalid(Testing_Small, { a: 'abcd', n: 1 }, [{ params: { max: 3n } }])).toThrow(
        new Error('Testing_Small did not report:\n  -   {"max":"3n"}\nIt reported:\n  - a TOO_LONG {"max":3}'),
      );
    });

    it.each<[string, Record<string, unknown>]>([
      ['another Date', { when: new Date(5), tags: new Set(['a']), names: new Map([['a', 1]]) }],
      ['a Set with other values', { when: new Date(0), tags: new Set(['b']), names: new Map([['a', 1]]) }],
      ['a Map with other entries', { when: new Date(0), tags: new Set(['a']), names: new Map([['a', 2]]) }],
      [
        'an ISO string for a Date',
        { when: new Date(0).toISOString(), tags: new Set(['a']), names: new Map([['a', 1]]) },
      ],
      ['an array for a Set', { when: new Date(0), tags: ['a'], names: new Map([['a', 1]]) }],
      ['a null-prototype object', Object.assign(Object.create(null) as object, { when: new Date(0) })],
    ])('params with %s → not a match', (_title, params) => {
      expect(() => expectInvalid(Testing_When, { n: 1 }, [{ code: 'WHEN', params }])).toThrow(/did not report/);
    });

    it('params printed in the report keep a Date, a Set and a Map readable', () => {
      expect(() => expectInvalid(Testing_When, { n: 1 }, [{ code: 'NOPE' }])).toThrow(
        new Error(
          'Testing_When did not report:\n  -  NOPE\nIt reported:\n  - (root) WHEN {"when":"1970-01-01T00:00:00.000Z","tags":["a"],"names":[["a",1]]}',
        ),
      );
    });

    it.each<[string, string, Record<string, unknown>, Record<string, unknown>]>([
      ['different keys, both undefined', 'Keys', { a: undefined }, { b: undefined }],
      ['a hole for an undefined item', 'Hole', { list: [1, undefined] }, { list: withHole() }],
    ])('params with %s → not a match', (_title, name, reported, params) => {
      @Dto(`Testing_Params${name}`)
      @Check(() => false, { error: 'PARAMS', params: reported })
      class Testing_Params {
        @Field(z.int()) n!: number;
      }
      expect(() => expectInvalid(Testing_Params, { n: 1 }, [{ params }])).toThrow(/did not report/);
    });

    it('a missing entry → throws listing what is missing and what was reported', () => {
      expect(() =>
        expectInvalid(Testing_Job, { ...job, company: '' }, [{ field: 'company', code: 'TOO_SHORT' }]),
      ).toThrow(new Error('Testing_Job did not report:\n  - company TOO_SHORT\nIt reported:\n  - company REQUIRED'));
    });

    it.each<[string, Parameters<typeof expectInvalid>[2], string]>([
      ['only one of two entries found', [{ code: 'REQUIRED' }, { field: 'x', code: 'NOPE' }], '  - x NOPE'],
      ['an entry without field', [{ code: 'NOPE' }], '  -  NOPE'],
      ['an entry without code', [{ field: 'nope' }], '  - nope '],
      ['a root entry', [{ field: null, code: 'NOPE' }], '  - (root) NOPE'],
      ['params of another value', [{ field: 'company', params: { min: 1 } }], '  - company  {"min":1}'],
    ])('%s → lists it', (_title, expected, listed) => {
      expect(() => expectInvalid(Testing_Job, { ...job, company: '' }, expected)).toThrow(
        new Error(`Testing_Job did not report:\n${listed}\nIt reported:\n  - company REQUIRED`),
      );
    });

    it.each<[string, Record<string, unknown>]>([
      ['a missing nested key', { limits: { min: 0 } }],
      ['an extra nested key', { limits: { min: 0, list: [1, 2], x: 1 } }],
      ['a different array item', { limits: { min: 0, list: [1, 3] } }],
      ['a shorter array', { limits: { min: 0, list: [1] } }],
      ['an object for an array', { limits: { min: 0, list: { 0: 1, 1: 2 } } }],
      ['null for an object', { limits: null }],
      ['a string for an object', { limits: 'x' }],
      ['no params', {}],
    ])('params with %s → not a match', (_title, params) => {
      expect(() => expectInvalid(Testing_Range, { min: 2, max: 1 }, [{ field: 'max', params }])).toThrow(
        /^Testing_Range did not report:/,
      );
    });

    it('an entry with params does not match a detail without params', () => {
      expect(() => expectInvalid(Testing_Job, { ...job, company: '' }, [{ code: 'REQUIRED', params: {} }])).toThrow(
        /did not report/,
      );
    });
  });

  describe('edge cases', () => {
    it.each([
      ['null', null],
      ['an array', []],
      ['a number', 5],
    ])('%s input → its root detail', (_title, input) => {
      expect(expectInvalid(Testing_Job, input, [{ field: null }])).toHaveLength(1);
    });
  });
});

describe('collectRouteViolations', () => {
  const violation: RouteViolation = {
    kind: 'missing-returns',
    handler: 'A.b',
    route: 'GET /a',
    message: 'GET /a (A.b) has no @Returns',
  };

  describe('accepts', () => {
    it('returns a copy of the binder report', () => {
      const violations = [violation];
      const get = vi.fn(() => ({ violations }));
      const result = collectRouteViolations({ get });
      expect(result).toEqual([violation]);
      expect(result).not.toBe(violations);
      expect(get).toHaveBeenCalledWith(NEST_ZOD_BINDER, { strict: false });
    });

    it('an empty report → []', () => {
      expect(collectRouteViolations({ get: () => ({ violations: [] }) })).toEqual([]);
    });

    it('reads a real app', async () => {
      const app = await createApp();
      expect(collectRouteViolations(app)).toEqual([
        {
          kind: 'missing-returns',
          handler: 'JobsController.health',
          route: 'GET /jobs/health',
          message:
            'GET /jobs/health (JobsController.health) has no @Returns, so its response is not checked and may leak fields. Add @Returns(Dto), @Returns([Dto]) or @Returns(null).',
        },
      ]);
      await app.close();
    });
  });

  describe('rejects', () => {
    it('an app without NestZodModule → throws', () => {
      expect(() => collectRouteViolations({ get: () => undefined })).toThrow(
        new Error('nest-zod-kit: NestZodModule is not imported in this app.'),
      );
    });

    it('a real app without NestZodModule (Nest throws for the unknown token) → the same error', async () => {
      @Module({})
      class Testing_EmptyModule {
        readonly kind = 'empty';
      }
      const moduleRef = await Test.createTestingModule({ imports: [Testing_EmptyModule] }).compile();
      const app = moduleRef.createNestApplication();
      expect(() => collectRouteViolations(app)).toThrow(
        new Error('nest-zod-kit: NestZodModule is not imported in this app.'),
      );
      expect(() => collectRouteViolations(moduleRef)).toThrow(
        new Error('nest-zod-kit: NestZodModule is not imported in this app.'),
      );
      await app.close();
    });
  });

  describe('edge cases', () => {
    it('changing the copy does not change the report', () => {
      const violations = [violation];
      collectRouteViolations({ get: () => ({ violations }) }).pop();
      expect(violations).toEqual([violation]);
    });
  });
});

describe('properties', () => {
  const value = fc.anything({
    withBigInt: true,
    withMap: true,
    withSet: true,
    withDate: true,
    withNullPrototype: true,
  });

  it('expectValid and expectInvalid agree with safeParseDto, and every result matches itself', () => {
    fc.assert(
      fc.property(value, fc.anything({ withBigInt: true, maxDepth: 2 }), (a, n) => {
        const input = { a, n };
        const result = safeParseDto(Testing_Small, input, { errors: 'all' });
        if (result.success) {
          expect(expectValid(Testing_Small, input)).toEqual(result.data);
          expect(() => expectInvalid(Testing_Small, input, [])).toThrow(/^Expected Testing_Small to reject/);
          return;
        }
        expect(() => expectValid(Testing_Small, input)).toThrow(/^Expected Testing_Small to accept/);
        expect(expectInvalid(Testing_Small, input, result.details)).toEqual(result.details);
      }),
      { numRuns: PBT_RUNS },
    );
  });

  it('an accepted value of any shape is printed, never a TypeError', () => {
    fc.assert(
      fc.property(fc.bigInt(), value, (big, any) => {
        expect(() => expectInvalid(Testing_Values, { big, any }, [])).toThrow(/^Expected Testing_Values to reject/);
      }),
      { numRuns: PBT_RUNS },
    );
  });
});
