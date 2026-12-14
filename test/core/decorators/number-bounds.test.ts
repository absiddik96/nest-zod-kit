import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  anyInt,
  assertLengths,
  assertMinMax,
  assertMultipleOf,
  boundedInt,
  safeBounds,
  withBounds,
} from '../../../src/core/decorators/number-bounds.js';
import { Matches, Str } from '../../../src/core/index.js';

describe('withBounds', () => {
  describe('accepts', () => {
    it.each<[object, number]>([
      [{}, -1e9],
      [{ min: 1 }, 1],
      [{ max: 1 }, 1],
      [{ min: -2, max: 2 }, -2],
      [{ min: -2, max: 2 }, 2],
    ])('%j: %j', (bounds, value) => {
      expect(withBounds(z.number(), bounds).parse(value)).toBe(value);
    });
  });

  describe('rejects', () => {
    it.each<[object, number, string]>([
      [{ min: 1 }, 0, 'too_small'],
      [{ max: 1 }, 2, 'too_big'],
      [{ min: -2, max: 2 }, -3, 'too_small'],
      [{ min: -2, max: 2 }, 3, 'too_big'],
    ])('%j: %j → %s', (bounds, value, code) => {
      expect(
        withBounds(z.number(), bounds)
          .safeParse(value)
          .error?.issues.map((issue) => issue.code),
      ).toEqual([code]);
    });
  });

  describe('edge cases', () => {
    it('returns the schema unchanged without bounds', () => {
      const schema = z.int();
      expect(withBounds(schema, {})).toBe(schema);
    });
    it('keeps the schema type (an int stays an int)', () => {
      expect(withBounds(z.int(), { min: 0 }).safeParse(1.5).success).toBe(false);
    });
  });
});

/** The zod issue codes (and the bound they report) of parsing `value`. */
function issuesOf(schema: z.ZodType, value: unknown): [string, unknown][] {
  return (schema.safeParse(value).error?.issues ?? []).map((issue) => [
    issue.code,
    'maximum' in issue ? issue.maximum : 'minimum' in issue ? issue.minimum : undefined,
  ]);
}

describe('withBounds abort', () => {
  it('a failed bound skips later checks only with abort', () => {
    const later = (abort: boolean) => withBounds(z.number(), { max: 1 }, abort).refine(() => false);
    expect(issuesOf(later(false), 2)).toEqual([
      ['too_big', 1],
      ['custom', undefined],
    ]);
    expect(issuesOf(later(true), 2)).toEqual([['too_big', 1]]);
  });
});

describe('boundedInt', () => {
  describe('accepts', () => {
    it.each<[object, number]>([
      [{}, Number.MAX_SAFE_INTEGER],
      [{}, Number.MIN_SAFE_INTEGER],
      [{ min: 1, max: 5 }, 5],
      [{ max: 2 ** 60 }, Number.MAX_SAFE_INTEGER],
    ])('%j: %j', (bounds, value) => {
      expect(boundedInt(bounds).parse(value)).toBe(value);
    });
  });

  describe('rejects', () => {
    it.each<[object, number, [string, unknown][]]>([
      [{ max: 5 }, 2 ** 60, [['too_big', 5]]],
      [{ min: -5 }, -(2 ** 60), [['too_small', -5]]],
      [{ max: 5 }, 5.5, [['too_big', 5]]],
      [{}, 2 ** 60, [['too_big', Number.MAX_SAFE_INTEGER]]],
      [{ max: 2 ** 60 }, 2 ** 59, [['too_big', Number.MAX_SAFE_INTEGER]]],
      [{ min: -(2 ** 60) }, -(2 ** 59), [['too_small', Number.MIN_SAFE_INTEGER]]],
      [{ max: 5 }, 1.5, [['invalid_type', undefined]]],
    ])('%j: %j → %j', (bounds, value, issues) => {
      expect(issuesOf(boundedInt(bounds), value)).toEqual(issues);
    });
  });

  describe('edge cases', () => {
    it('is an integer for JSON Schema', () => {
      expect(z.toJSONSchema(boundedInt({ min: 0, max: 9 }))).toStrictEqual({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'integer',
        minimum: 0,
        maximum: 9,
      });
    });
  });
});

describe('anyInt', () => {
  it.each([0, -7, 2 ** 60])('accepts any integer, safe or not: %j', (value) => {
    expect(anyInt().parse(value)).toBe(value);
  });
  it.each<[unknown, string]>([
    [1.5, 'int'],
    ['1', 'number'],
  ])('rejects %j (expected %s)', (value, expected) => {
    const issue = anyInt().safeParse(value).error?.issues[0];
    expect(issue).toMatchObject({ code: 'invalid_type', expected });
  });
});

describe('safeBounds', () => {
  it.each<[object, object]>([
    [{}, { min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER }],
    [
      { min: -5, max: 5 },
      { min: -5, max: 5 },
    ],
    [
      { min: -(2 ** 60), max: 2 ** 60 },
      { min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER },
    ],
    [
      { min: Number.NEGATIVE_INFINITY, max: Number.POSITIVE_INFINITY },
      { min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER },
    ],
  ])('%j → %j', (bounds, expected) => {
    expect(safeBounds(bounds)).toStrictEqual(expected);
  });
});

describe('assertMultipleOf', () => {
  it.each([undefined, 0.5, 1, 10])('accepts %j', (multipleOf) => {
    expect(() => {
      assertMultipleOf('@X', multipleOf);
    }).not.toThrow();
  });
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('rejects %j', (multipleOf) => {
    expect(() => {
      assertMultipleOf('@X', multipleOf);
    }).toThrow('nest-zod-kit: @X: multipleOf must be a finite number > 0.');
  });
});

describe('assertMinMax', () => {
  it.each<[object]>([[{}], [{ min: 1 }], [{ max: 1 }], [{ min: 1, max: 1 }], [{ min: -1, max: 1 }]])(
    'accepts %j',
    (bounds) => {
      expect(() => {
        assertMinMax('@X', bounds);
      }).not.toThrow();
    },
  );
  it('rejects min above max', () => {
    expect(() => {
      assertMinMax('@X', { min: 2, max: 1 });
    }).toThrow('nest-zod-kit: @X: min (2) is greater than max (1).');
  });
});

describe('assertLengths', () => {
  it.each<[object | undefined, boolean]>([
    [undefined, false],
    [{ max: 1 }, true],
    [{ min: 0, max: 3 }, true],
    [{}, false],
    [{ min: 2 }, false],
  ])('accepts %j (max required: %s)', (options, required) => {
    expect(() => {
      assertLengths('@X', options, required);
    }).not.toThrow();
  });
  it.each<[object | undefined, boolean, string]>([
    [undefined, true, 'nest-zod-kit: @X needs { max }.'],
    [{}, true, 'nest-zod-kit: @X needs { max }.'],
    [{ max: -1 }, false, 'nest-zod-kit: @X: max must be a whole number >= 1.'],
    [{ max: 0 }, true, 'nest-zod-kit: @X: max must be a whole number >= 1.'],
    [{ max: 0 }, false, 'nest-zod-kit: @X: max must be a whole number >= 1.'],
    [{ max: Number.NaN }, true, 'nest-zod-kit: @X: max must be a whole number >= 1.'],
    [{ min: -1, max: 2 }, true, 'nest-zod-kit: @X: min must be a whole number >= 0.'],
    [{ min: 0.5, max: 2 }, true, 'nest-zod-kit: @X: min must be a whole number >= 0.'],
    [{ max: Number.POSITIVE_INFINITY }, true, 'nest-zod-kit: @X: max must be a whole number >= 1.'],
    [{ min: 3, max: 2 }, true, 'nest-zod-kit: @X: min (3) is greater than max (2).'],
  ])('rejects %j (max required: %s)', (options, required, message) => {
    expect(() => {
      assertLengths('@X', options, required);
    }).toThrow(message);
  });

  it.each<[string, () => unknown, string]>([
    ['@Str()', () => (Str as (options?: unknown) => unknown)(), 'nest-zod-kit: @Str needs { max }.'],
    ['@Matches(regex)', () => (Matches as (regex: RegExp) => unknown)(/x/u), 'nest-zod-kit: @Matches needs { max }.'],
  ])('%s with no options at all throws like a missing max, not a TypeError', (_title, create, message) => {
    expect(create).toThrow(new Error(message));
  });
});
