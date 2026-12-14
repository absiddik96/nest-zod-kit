import 'reflect-metadata';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  Default,
  Dto,
  Int,
  Nullable,
  Num,
  Optional,
  safeParseDto,
  schemaOf,
  translateDetails,
  z,
} from '../../../src/core/index.js';
import { propertyOptions } from '../../properties/settings.js';
import { fail, ok, prop, respond, respondFail, uniqueName } from '../helpers.js';

const NUMBER = { code: 'INVALID_TYPE', params: { expected: 'number' } };
const INT = { code: 'INVALID_TYPE', params: { expected: 'int' } };

describe('@Int', () => {
  @Dto('Num_Int')
  class Num_Int {
    @Int({ min: 0, max: 100 }) age!: number;
    @Optional() @Int({ multipleOf: 5 }) step?: number | null;
    @Optional() @Int({ multipleOf: 3 }) third?: number | null;
    @Optional() @Int() any?: number | null;
    @Optional() @Int({ min: 1 }, (n) => n.refine((v) => v % 2 === 1, 'NOT_ODD')) odd?: number | null;
    @Optional() @Int({}, (n) => n.transform((v) => String(v))) asText?: string | null;
    @Default(10) @Int({ max: 50, error: 'NUM_BAD_PAGE_SIZE', message: 'Page size is too big' }) size!: number;
    @Nullable() @Int() nullable!: number | null;
    @Optional() @Int({ max: 5 }) small?: number | null;
    @Optional() @Int({ min: -5 }) floor?: number | null;
    @Optional() @Int({ min: -(2 ** 60), max: 2 ** 60 }) huge?: number | null;
  }
  const valid = { age: 30, nullable: 1 };

  @Dto('Num_IntResponse')
  class Num_IntResponse {
    @Int({ min: 0, max: 10, multipleOf: 5 }, (n) => n.refine(() => false, 'NEVER')) count!: number;
  }

  describe('accepts', () => {
    it.each([0, 1, 50, 99, 100])('age %j (min 0, max 100)', (age) => {
      expect(ok(Num_Int, { ...valid, age }).age).toBe(age);
    });
    it.each([Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, -7, 0, 1.0, 1e15])('any %j', (any) => {
      expect(ok(Num_Int, { ...valid, any }).any).toBe(any);
    });
    it.each([0, 5, -5, 100])('step %j (multipleOf 5)', (step) => {
      expect(ok(Num_Int, { ...valid, step }).step).toBe(step);
    });
    it.each([0, 3, -9])('third %j (multipleOf 3)', (third) => {
      expect(ok(Num_Int, { ...valid, third }).third).toBe(third);
    });
    it('applies the default and keeps the other fields', () => {
      expect(ok(Num_Int, valid)).toEqual({ age: 30, nullable: 1, size: 10 });
    });
  });

  describe('rejects', () => {
    it.each<[unknown, object]>([
      ['5', NUMBER],
      ['5.0', NUMBER],
      ['0x10', NUMBER],
      [true, NUMBER],
      [false, NUMBER],
      [[1], NUMBER],
      [{ value: 1 }, NUMBER],
      [5n, NUMBER],
      [Number.NaN, NUMBER],
      [Number.POSITIVE_INFINITY, NUMBER],
      [Number.NEGATIVE_INFINITY, NUMBER],
      [1.5, INT],
      [0.1 + 0.2, INT],
    ])('%s → %j', (any, detail) => {
      expect(fail(Num_Int, { ...valid, any })).toEqual([{ field: 'any', ...detail }]);
    });
    it.each<[number, object]>([
      [-1, { code: 'TOO_SMALL', params: { min: 0 } }],
      [101, { code: 'TOO_BIG', params: { max: 100 } }],
    ])('age %j → %j', (age, detail) => {
      expect(fail(Num_Int, { ...valid, age })).toEqual([{ field: 'age', ...detail }]);
    });
    it.each<[number, object]>([
      [Number.MAX_SAFE_INTEGER + 1, { code: 'TOO_BIG', params: { max: Number.MAX_SAFE_INTEGER } }],
      [Number.MIN_SAFE_INTEGER - 1, { code: 'TOO_SMALL', params: { min: Number.MIN_SAFE_INTEGER } }],
      [1e21, { code: 'TOO_BIG', params: { max: Number.MAX_SAFE_INTEGER } }],
      [2 ** 60, { code: 'TOO_BIG', params: { max: Number.MAX_SAFE_INTEGER } }],
    ])('unsafe integer %j → %j', (any, detail) => {
      expect(fail(Num_Int, { ...valid, any })).toEqual([{ field: 'any', ...detail }]);
    });
    it.each([7, 1, -4])('step %j → NOT_MULTIPLE_OF', (step) => {
      expect(fail(Num_Int, { ...valid, step })).toEqual([
        { field: 'step', code: 'NOT_MULTIPLE_OF', params: { multipleOf: 5 } },
      ]);
    });
    it('third 4 → NOT_MULTIPLE_OF 3', () => {
      expect(fail(Num_Int, { ...valid, third: 4 })).toEqual([
        { field: 'third', code: 'NOT_MULTIPLE_OF', params: { multipleOf: 3 } },
      ]);
    });
    it.each<[keyof Num_Int, number, object]>([
      ['small', 2 ** 60, { code: 'TOO_BIG', params: { max: 5 } }],
      ['small', 1e21, { code: 'TOO_BIG', params: { max: 5 } }],
      ['small', 7.5, { code: 'TOO_BIG', params: { max: 5 } }],
      ['floor', -(2 ** 60), { code: 'TOO_SMALL', params: { min: -5 } }],
      ['huge', 2 ** 60, { code: 'TOO_BIG', params: { max: Number.MAX_SAFE_INTEGER } }],
      ['huge', -(2 ** 60), { code: 'TOO_SMALL', params: { min: Number.MIN_SAFE_INTEGER } }],
    ])('the bound is reported, not the safe range: %s %j → %j (one detail, all mode)', (key, value, detail) => {
      expect(fail(Num_Int, { ...valid, [key]: value })).toEqual([{ field: key, ...detail }]);
    });
    it('within the bounds, a fraction is still INVALID_TYPE int', () => {
      expect(fail(Num_Int, { ...valid, small: 2.5 })).toEqual([{ field: 'small', ...INT }]);
    });
    it('reports every field in all mode', () => {
      expect(fail(Num_Int, { age: -1, step: 7, any: 1.5, nullable: 'x' })).toEqual([
        { field: 'age', code: 'TOO_SMALL', params: { min: 0 } },
        { field: 'step', code: 'NOT_MULTIPLE_OF', params: { multipleOf: 5 } },
        { field: 'any', ...INT },
        { field: 'nullable', ...NUMBER },
      ]);
    });
  });

  describe('edge cases', () => {
    it('-0 is accepted as it is (JSON cannot send it, JS callers can)', () => {
      expect(Object.is(ok(Num_Int, { ...valid, any: -0 }).any, -0)).toBe(true);
    });
    it('a custom error replaces every code but REQUIRED, and registers its message', () => {
      expect(fail(Num_Int, { ...valid, size: 51 })).toEqual([
        { field: 'size', code: 'NUM_BAD_PAGE_SIZE', params: { max: 50 } },
      ]);
      expect(fail(Num_Int, { ...valid, size: 'x' })).toEqual([
        { field: 'size', code: 'NUM_BAD_PAGE_SIZE', params: { expected: 'number' } },
      ]);
      expect(translateDetails([{ field: 'size', code: 'NUM_BAD_PAGE_SIZE' }], 'en')[0]?.message).toBe(
        'Page size is too big',
      );
    });
    it('the extend callback narrows', () => {
      expect(ok(Num_Int, { ...valid, odd: 3 }).odd).toBe(3);
      expect(fail(Num_Int, { ...valid, odd: 4 })).toEqual([{ field: 'odd', code: 'NOT_ODD' }]);
      expect(fail(Num_Int, { ...valid, odd: 0 })).toEqual([{ field: 'odd', code: 'TOO_SMALL', params: { min: 1 } }]);
    });
    it('the extend callback can change the output type', () => {
      expect(ok(Num_Int, { ...valid, asText: 42 }).asText).toBe('42');
    });
    it.each<[string, unknown]>([
      ['missing', undefined],
      ['null', null],
      ['""', ''],
      ['whitespace', '  '],
    ])('required: %s → REQUIRED', (_, age) => {
      expect(fail(Num_Int, { ...valid, age })).toEqual([{ field: 'age', code: 'REQUIRED' }]);
    });
    it.each([null, '', ' \t '])('optional: %j → null', (step) => {
      expect(ok(Num_Int, { ...valid, step }).step).toBeNull();
    });
    it('optional: missing stays missing', () => {
      expect(ok(Num_Int, valid)).not.toHaveProperty('step');
    });
    it.each([undefined, null, ''])('default: %j → 10', (size) => {
      expect(ok(Num_Int, { ...valid, size }).size).toBe(10);
    });
    it('nullable: the key must be present, null and blank become null', () => {
      expect(fail(Num_Int, { age: 1 })).toEqual([{ field: 'nullable', code: 'REQUIRED' }]);
      expect(ok(Num_Int, { age: 1, nullable: null }).nullable).toBeNull();
      expect(ok(Num_Int, { age: 1, nullable: ' ' }).nullable).toBeNull();
    });
  });

  describe('declaration errors', () => {
    it('min above max throws when the decorator is created', () => {
      expect(() => Int({ min: 5, max: 1 })).toThrow('nest-zod-kit: @Int: min (5) is greater than max (1).');
    });
    it('min equal to max is fine', () => {
      expect(() => Int({ min: 3, max: 3 })).not.toThrow();
    });
    it.each([0, -3, Number.NaN, Number.POSITIVE_INFINITY])(
      'multipleOf %j throws when the decorator is created',
      (multipleOf) => {
        expect(() => Int({ multipleOf })).toThrow('nest-zod-kit: @Int: multipleOf must be a finite number > 0.');
      },
    );
    it.each([0.5, 1, 7])('multipleOf %j is fine', (multipleOf) => {
      expect(() => Int({ multipleOf })).not.toThrow();
    });
    it.each<[string, () => unknown, string]>([
      ['Int min NaN', () => Int({ min: Number.NaN }), '@Int: min must be a number, got NaN.'],
      ['Int max NaN', () => Int({ max: Number.NaN }), '@Int: max must be a number, got NaN.'],
      ['Int min a string', () => Int({ min: '5' as never }), '@Int: min must be a number, got 5.'],
      ['Num min NaN', () => Num({ min: Number.NaN }), '@Num: min must be a number, got NaN.'],
      ['Num max NaN', () => Num({ max: Number.NaN, min: 1 }), '@Num: max must be a number, got NaN.'],
    ])('%s throws when the decorator is created (NaN would pass every bound check)', (_label, create, message) => {
      expect(create).toThrow(`nest-zod-kit: ${message}`);
    });
  });

  describe('response', () => {
    it.each([-1, 11, 3, 2 ** 60])(
      'checks the type only: %j passes (no bounds, multipleOf or extend rules)',
      (count) => {
        expect(respond(Num_IntResponse, { count })).toEqual({ count });
      },
    );
    it.each<[unknown, object]>([
      [1.5, INT],
      ['5', NUMBER],
      [Number.NaN, NUMBER],
    ])('%j → %j', (count, detail) => {
      expect(respondFail(Num_IntResponse, { count })).toEqual([{ field: 'count', ...detail }]);
    });
  });

  describe('OpenAPI', () => {
    it.each<[keyof Num_Int, object]>([
      ['age', { type: 'integer', minimum: 0, maximum: 100 }],
      ['any', { type: 'integer', minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER, nullable: true }],
      ['small', { type: 'integer', minimum: Number.MIN_SAFE_INTEGER, maximum: 5, nullable: true }],
      ['huge', { type: 'integer', minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER, nullable: true }],
    ])('%s → %j', (key, schema) => {
      expect(prop(Num_Int, 'Num_Int', key)).toEqual(schema);
    });
    it('shows multipleOf and the default', () => {
      expect(prop(Num_Int, 'Num_Int', 'step')).toMatchObject({ type: 'integer', multipleOf: 5, nullable: true });
      expect(prop(Num_Int, 'Num_Int', 'size')).toMatchObject({ type: 'integer', maximum: 50, default: 10 });
    });
  });
});

describe('@Num', () => {
  @Dto('Num_Num')
  class Num_Num {
    @Num({ min: 0, max: 5, decimals: 1 }) rating!: number;
    @Optional() @Num() any?: number | null;
    @Optional() @Num({ decimals: 2 }) price?: number | null;
    @Optional() @Num({ decimals: 0 }) whole?: number | null;
    @Optional() @Num({ min: -1.5, max: 1.5 }) range?: number | null;
    @Optional() @Num({}, (n) => n.positive()) positive?: number | null;
    @Optional() @Num({ decimals: 2, error: 'NUM_BAD_PRICE' }) custom?: number | null;
  }
  const valid = { rating: 1 };

  @Dto('Num_NumResponse')
  class Num_NumResponse {
    @Num({ min: 0, max: 1, decimals: 0 }, (n) => n.positive()) share!: number;
  }

  describe('accepts', () => {
    it.each([0, 0.1, 4.5, 5, 1.1, 3])('rating %j (0..5, 1 decimal)', (rating) => {
      expect(ok(Num_Num, { rating }).rating).toBe(rating);
    });
    it.each([-1.25e-3, 1e21, 5e-324, Number.MAX_VALUE, -Number.MAX_VALUE, 0.1 + 0.2, Number.MAX_SAFE_INTEGER + 2])(
      'any %j',
      (any) => {
        expect(ok(Num_Num, { ...valid, any }).any).toBe(any);
      },
    );
    it.each([19.99, 1.1, 0.3, -0.01, 1e21, 100])('price %j (2 decimals)', (price) => {
      expect(ok(Num_Num, { ...valid, price }).price).toBe(price);
    });
    it.each([0, 3, -7, 1e21, 1e3])('whole %j (0 decimals)', (whole) => {
      expect(ok(Num_Num, { ...valid, whole }).whole).toBe(whole);
    });
    it.each([-1.5, 0, 1.5])('range %j (-1.5..1.5)', (range) => {
      expect(ok(Num_Num, { ...valid, range }).range).toBe(range);
    });
  });

  describe('rejects', () => {
    it.each<[unknown, object]>([
      [Number.NaN, NUMBER],
      [Number.POSITIVE_INFINITY, NUMBER],
      [Number.NEGATIVE_INFINITY, NUMBER],
      ['4', NUMBER],
      ['1e3', NUMBER],
      [true, NUMBER],
      [[1], NUMBER],
      [{}, NUMBER],
      [5n, NUMBER],
    ])('%s → %j', (any, detail) => {
      expect(fail(Num_Num, { ...valid, any })).toEqual([{ field: 'any', ...detail }]);
    });
    it.each<[number, object]>([
      [-0.1, { code: 'TOO_SMALL', params: { min: 0 } }],
      [5.1, { code: 'TOO_BIG', params: { max: 5 } }],
      [4.55, { code: 'TOO_MANY_DECIMALS', params: { decimals: 1 } }],
    ])('rating %j → %j', (rating, detail) => {
      expect(fail(Num_Num, { rating })).toEqual([{ field: 'rating', ...detail }]);
    });
    it.each<[number, object]>([
      [-1.51, { code: 'TOO_SMALL', params: { min: -1.5 } }],
      [1.51, { code: 'TOO_BIG', params: { max: 1.5 } }],
    ])('range %j → %j', (range, detail) => {
      expect(fail(Num_Num, { ...valid, range })).toEqual([{ field: 'range', ...detail }]);
    });
    it.each([0.1 + 0.2, 1e-7, 5e-324, 1.001, -0.001, 1.23e-5])('price %j → TOO_MANY_DECIMALS', (price) => {
      expect(fail(Num_Num, { ...valid, price })).toEqual([
        { field: 'price', code: 'TOO_MANY_DECIMALS', params: { decimals: 2 } },
      ]);
    });
    it.each([1.5, 0.1, -2.5])('whole %j → TOO_MANY_DECIMALS', (whole) => {
      expect(fail(Num_Num, { ...valid, whole })).toEqual([
        { field: 'whole', code: 'TOO_MANY_DECIMALS', params: { decimals: 0 } },
      ]);
    });
  });

  describe('edge cases', () => {
    it('counts decimals on the parsed number, so 1.10 has one', () => {
      expect(ok(Num_Num, JSON.parse('{"rating": 1.10}')).rating).toBe(1.1);
    });
    it('a range failure and a decimals failure are both reported in all mode', () => {
      expect(fail(Num_Num, { rating: 5.55 })).toEqual([
        { field: 'rating', code: 'TOO_BIG', params: { max: 5 } },
        { field: 'rating', code: 'TOO_MANY_DECIMALS', params: { decimals: 1 } },
      ]);
    });
    it('a custom error replaces TOO_MANY_DECIMALS', () => {
      expect(fail(Num_Num, { ...valid, custom: 1.234 })).toEqual([
        { field: 'custom', code: 'NUM_BAD_PRICE', params: { decimals: 2 } },
      ]);
    });
    it('the extend callback narrows', () => {
      expect(fail(Num_Num, { ...valid, positive: 0 })).toEqual([
        { field: 'positive', code: 'TOO_SMALL', params: { min: 0, inclusive: false } },
      ]);
      expect(ok(Num_Num, { ...valid, positive: 0.1 }).positive).toBe(0.1);
    });
    it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('decimals %j throws at declaration', (decimals) => {
      expect(() => Num({ decimals })).toThrow('nest-zod-kit: @Num: decimals must be a whole number >= 0.');
    });
    it.each<[string, unknown]>([
      ['missing', undefined],
      ['null', null],
      ['""', ''],
      ['whitespace', ' '],
    ])('required: %s → REQUIRED', (_, rating) => {
      expect(fail(Num_Num, { rating })).toEqual([{ field: 'rating', code: 'REQUIRED' }]);
    });
    it.each([null, '', '  '])('optional: %j → null', (any) => {
      expect(ok(Num_Num, { ...valid, any }).any).toBeNull();
    });
  });

  describe('declaration errors', () => {
    it('min above max throws when the decorator is created', () => {
      expect(() => Num({ min: 1.5, max: -1.5 })).toThrow('nest-zod-kit: @Num: min (1.5) is greater than max (-1.5).');
    });
  });

  describe('response', () => {
    it.each([-3, 0.123, 1e21])('checks the type only: %j passes (no bounds, decimals or extend rules)', (share) => {
      expect(respond(Num_NumResponse, { share })).toEqual({ share });
    });
    it.each<[unknown]>([['1'], [Number.POSITIVE_INFINITY], [true]])('%j → INVALID_TYPE', (share) => {
      expect(respondFail(Num_NumResponse, { share })).toEqual([{ field: 'share', ...NUMBER }]);
    });
  });

  describe('OpenAPI', () => {
    it('shows the range; decimals are not part of JSON Schema', () => {
      expect(prop(Num_Num, 'Num_Num', 'rating')).toEqual({ type: 'number', minimum: 0, maximum: 5 });
      expect(prop(Num_Num, 'Num_Num', 'any')).toEqual({ type: 'number', nullable: true });
    });
  });
});

/** Applies `decorator` to a fresh DTO's `value` and builds its response schema. */
function responseOf(decorator: unknown): () => unknown {
  class Num_Untyped {
    value!: unknown;
  }
  (decorator as (target: object, key: string) => void)(Num_Untyped.prototype, 'value');
  Dto(uniqueName('Num_Untyped'))(Num_Untyped);
  return () => schemaOf(Num_Untyped, 'response');
}

describe('@Int multipleOf: exact on large integers', () => {
  @Dto('Num_Steps')
  class Num_Steps {
    @Optional() @Int({ multipleOf: 2 }) even?: number | null;
    @Optional() @Int({ multipleOf: 3 }) third?: number | null;
    @Optional() @Int({ multipleOf: 1.5 }) half?: number | null;
  }

  describe('accepts', () => {
    it.each<[keyof Num_Steps, number]>([
      ['even', 2e15],
      ['even', Number.MAX_SAFE_INTEGER - 1],
      ['even', -(Number.MAX_SAFE_INTEGER - 1)],
      ['third', Number.MAX_SAFE_INTEGER - 1],
      ['third', -(Number.MAX_SAFE_INTEGER - 1)],
      ['half', 3],
      ['half', -9],
    ])('%s %j', (key, value) => {
      expect(ok(Num_Steps, { [key]: value })).toEqual({ [key]: value });
    });
  });

  describe('rejects', () => {
    it.each<[keyof Num_Steps, number, number]>([
      ['even', 2e15 + 1, 2],
      ['even', Number.MAX_SAFE_INTEGER, 2],
      ['third', Number.MAX_SAFE_INTEGER, 3],
      ['third', -Number.MAX_SAFE_INTEGER, 3],
      ['half', 4, 1.5],
    ])('%s %j → NOT_MULTIPLE_OF', (key, value, multipleOf) => {
      expect(fail(Num_Steps, { [key]: value })).toEqual([
        { field: key, code: 'NOT_MULTIPLE_OF', params: { multipleOf } },
      ]);
    });
  });

  describe('edge cases', () => {
    it.each<[keyof Num_Steps, number]>([
      ['even', 2],
      ['third', 3],
      ['half', 1.5],
    ])('OpenAPI shows %s multipleOf %j', (key, multipleOf) => {
      expect(prop(Num_Steps, 'Num_Steps', key)).toMatchObject({ type: 'integer', multipleOf });
    });

    it('accepts exactly the safe integers that BigInt arithmetic calls multiples (AUDIT5-fuzz F-H)', () => {
      const steps = [2, 3, 7, 1000, 2 ** 20 + 1];
      const classes = new Map(
        steps.map((step) => {
          @Dto(uniqueName('Num_StepProperty'))
          class Num_StepProperty {
            @Int({ multipleOf: step }) n!: number;
          }
          return [step, Num_StepProperty] as const;
        }),
      );
      fc.assert(
        fc.property(fc.maxSafeInteger(), fc.constantFrom(...steps), (n, step) => {
          const exact = BigInt(n) % BigInt(step) === 0n;
          const dto = classes.get(step) as abstract new () => { n: number };
          expect(safeParseDto(dto, { n }).success).toBe(exact);
        }),
        propertyOptions(300, 90),
      );
    });
  });
});

describe('@Int and @Num: an .or() callback keeps the size codes of the number side', () => {
  @Dto('Num_OrSizes')
  class Num_OrSizes {
    @Optional() @Int({ min: 5, max: 9 }, (n) => n.or(z.literal('none'))) int?: number | 'none' | null;
    @Optional() @Num({ min: 0.5 }, (n) => n.or(z.literal('none'))) num?: number | 'none' | null;
  }

  it.each<[keyof Num_OrSizes, unknown, object]>([
    ['int', 3, { code: 'TOO_SMALL', params: { min: 5 } }],
    ['int', 10, { code: 'TOO_BIG', params: { max: 9 } }],
    ['num', 0.25, { code: 'TOO_SMALL', params: { min: 0.5 } }],
  ])('%s %j → %j, not INVALID_TYPE', (key, value, detail) => {
    expect(fail(Num_OrSizes, { [key]: value })).toEqual([{ field: key, ...detail }]);
  });

  it('the other side still passes', () => {
    expect(ok(Num_OrSizes, { int: 'none', num: 'none' })).toEqual({ int: 'none', num: 'none' });
  });
});

describe('@Int and @Num in a response: an extend callback that changes the type', () => {
  @Dto('Num_ResponseTyped')
  class Num_ResponseTyped {
    @Int({ response: z.string() }, (n) => n.transform(String).pipe(z.string())) id!: string;
    @Num({ response: z.union([z.number(), z.literal('none')]) }, (n) => n.or(z.literal('none'))) share!:
      number | 'none';
  }

  describe('accepts', () => {
    it('with { response }: what the response schema says, as written', () => {
      expect(respond(Num_ResponseTyped, { id: '7', share: 'none' })).toStrictEqual({ id: '7', share: 'none' });
      expect(respond(Num_ResponseTyped, { id: '7', share: 1.5 })).toStrictEqual({ id: '7', share: 1.5 });
    });

    it('the request gives the property type', () => {
      expect(ok(Num_ResponseTyped, { id: 7, share: 'none' })).toStrictEqual({ id: '7', share: 'none' });
    });
  });

  describe('rejects', () => {
    it('with { response }: what the response schema rejects', () => {
      expect(respondFail(Num_ResponseTyped, { id: 7, share: true })).toStrictEqual([
        { field: 'id', code: 'INVALID_TYPE', params: { expected: 'string' } },
        { field: 'share', code: 'INVALID_TYPE', params: { expected: 'union' } },
      ]);
    });

    it.each<[string, unknown]>([
      ['@Int .transform()', Int({}, (n) => n.transform(String))],
      ['@Num .transform()', Num({}, (n) => n.transform(String))],
      ['@Int .or()', Int({}, (n) => n.or(z.literal('none')))],
      ['@Num .nullable()', Num({}, (n) => n.nullable())],
    ])('%s without { response }: the response schema throws', (_label, decorator) => {
      expect(responseOf(decorator)).toThrow(
        "nest-zod-kit: 'Num_Untyped.value': its extend callback changes the value's type",
      );
    });
  });

  describe('edge cases', () => {
    it('a callback that keeps the type: @Int still checks for an integer only, @Num for a number', () => {
      @Dto(uniqueName('Num_ResponseSame'))
      class Num_ResponseSame {
        @Int({ max: 1 }, (n) => n.refine((v) => v !== 3)) count!: number;
        @Num({ max: 1 }, (n) => n.refine((v) => v !== 3)) share!: number;
      }
      expect(respond(Num_ResponseSame, { count: 3, share: 3.5 })).toStrictEqual({ count: 3, share: 3.5 });
      expect(respondFail(Num_ResponseSame, { count: 1.5, share: 1 })).toStrictEqual([
        { field: 'count', code: 'INVALID_TYPE', params: { expected: 'int' } },
      ]);
    });
  });
});
