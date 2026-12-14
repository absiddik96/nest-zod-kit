import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DateOnly, DateTime, Default, Dto, Nullable, Optional, schemaOf, z } from '../../../src/core/index.js';
import { fail, ok, prop, respond, respondFail, uniqueName } from '../helpers.js';

const INVALID_DATE = { code: 'INVALID_DATE', params: { format: 'date' } };
const INVALID_DATETIME = { code: 'INVALID_DATE', params: { format: 'datetime' } };
const STRING = { code: 'INVALID_TYPE', params: { expected: 'string' } };
/** The patterns zod's ISO formats document (a real calendar date; a date-time with Z or an offset). */
const DATE_PATTERN = String(z.toJSONSchema(z.iso.date()).pattern);
const DATETIME_PATTERN = String(z.toJSONSchema(z.iso.datetime({ offset: true })).pattern);

/** The process time zone before this file set its own. */
const originalTimeZone = process.env.TZ;

beforeEach(() => {
  // The local zone is Dhaka (UTC+6), whatever the machine says, so a date read in local time
  // (`toLocaleDateString()`) would differ from the UTC date and fail these tests.
  process.env.TZ = 'Asia/Dhaka';
  vi.useFakeTimers();
  // 01:30 on 12 Dec in Dhaka, but still 11 Dec (19:30) in UTC: 'now' for @DateOnly is the UTC date.
  vi.setSystemTime(new Date('2026-12-11T19:30:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  if (originalTimeZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalTimeZone;
});

describe('@DateOnly', () => {
  @Dto('Date_Only')
  class Date_Only {
    @DateOnly() day!: string;
    @Optional() @DateOnly({ min: '2020-01-01', max: '2020-12-31' }) in2020?: string | null;
    @Optional() @DateOnly({ max: 'now' }) past?: string | null;
    @Optional() @DateOnly({ min: 'now', error: 'DATE_MUST_BE_FUTURE' }) future?: string | null;
    @Optional() @DateOnly({}, (d) => d.refine((v) => !v.endsWith('-01-01'), 'HOLIDAY')) workday?: string | null;
    @Optional() @DateOnly({}, (d) => d.transform((v) => Number(v.slice(0, 4)))) year?: number | null;
    @Nullable() @DateOnly() nullable!: string | null;
    @Default('2024-01-01') @DateOnly() withDefault!: string;
  }
  const valid = { day: '2024-01-01', nullable: null };

  describe('accepts', () => {
    it.each(['2024-02-29', '2000-02-29', '1999-12-31', '0001-01-01', '9999-12-31', '2024-04-30'])(
      'real date %j',
      (day) => {
        expect(ok(Date_Only, { ...valid, day }).day).toBe(day);
      },
    );
    it.each([' 2024-02-29 ', '\t2024-02-29\n'])('%j is trimmed', (day) => {
      expect(ok(Date_Only, { ...valid, day }).day).toBe('2024-02-29');
    });
    it.each(['2020-01-01', '2020-06-15', '2020-12-31'])('in2020 %j (bounds inclusive)', (in2020) => {
      expect(ok(Date_Only, { ...valid, in2020 }).in2020).toBe(in2020);
    });
  });

  describe('rejects', () => {
    it.each([
      '2024-02-30',
      '2023-02-29',
      '2100-02-29',
      '2024-04-31',
      '2024-13-01',
      '2024-00-10',
      '2024-01-00',
      '2024-01-32',
      '2024-1-1',
      '24-01-01',
      '2024/01/01',
      '01/02/2024',
      '2024-01-01T00:00:00Z',
      '2024-01-01 x',
      '2024-01-01x',
      'now',
      'today',
    ])('%j → INVALID_DATE', (day) => {
      expect(fail(Date_Only, { ...valid, day })).toEqual([{ field: 'day', ...INVALID_DATE }]);
    });
    it.each<[unknown]>([[20240101], [true], [['2024-01-01']], [{}], [new Date('2024-01-01')]])(
      '%s → INVALID_TYPE',
      (day) => {
        expect(fail(Date_Only, { ...valid, day })).toEqual([{ field: 'day', ...STRING }]);
      },
    );
    it.each<[string, object]>([
      ['2019-12-31', { code: 'TOO_EARLY', params: { min: '2020-01-01' } }],
      ['2021-01-01', { code: 'TOO_LATE', params: { max: '2020-12-31' } }],
    ])('in2020 %j → %j', (in2020, detail) => {
      expect(fail(Date_Only, { ...valid, in2020 })).toEqual([{ field: 'in2020', ...detail }]);
    });
  });

  describe('edge cases', () => {
    it("'now' is today's date in UTC (11 Dec, while it is already 12 Dec in Dhaka)", () => {
      expect(new Date().toLocaleDateString('en-CA')).toBe('2026-12-12');
      expect(ok(Date_Only, { ...valid, past: '2026-12-11', future: '2026-12-11' })).toMatchObject({
        past: '2026-12-11',
        future: '2026-12-11',
      });
      expect(fail(Date_Only, { ...valid, past: '2026-12-12' })).toEqual([
        { field: 'past', code: 'TOO_LATE', params: { max: '2026-12-11' } },
      ]);
      expect(fail(Date_Only, { ...valid, future: '2026-12-10' })).toEqual([
        { field: 'future', code: 'DATE_MUST_BE_FUTURE', params: { min: '2026-12-11' } },
      ]);
    });
    it("'now' is evaluated at parse time, not at declaration", () => {
      vi.setSystemTime(new Date('2026-12-12T00:00:00Z'));
      expect(ok(Date_Only, { ...valid, past: '2026-12-12' }).past).toBe('2026-12-12');
      vi.setSystemTime(new Date('2026-12-12T23:59:59.999Z'));
      expect(fail(Date_Only, { ...valid, past: '2026-12-13' })).toEqual([
        { field: 'past', code: 'TOO_LATE', params: { max: '2026-12-12' } },
      ]);
    });
    it('does not range-check a value that is not a date', () => {
      expect(fail(Date_Only, { ...valid, in2020: 'zzzz', past: '2999-02-30' })).toEqual([
        { field: 'in2020', ...INVALID_DATE },
        { field: 'past', ...INVALID_DATE },
      ]);
    });
    it('the extend callback narrows', () => {
      expect(fail(Date_Only, { ...valid, workday: '2025-01-01' })).toEqual([{ field: 'workday', code: 'HOLIDAY' }]);
      expect(ok(Date_Only, { ...valid, workday: '2025-01-02' }).workday).toBe('2025-01-02');
    });
    it('the extend callback can change the output type', () => {
      expect(ok(Date_Only, { ...valid, year: '2025-06-01' }).year).toBe(2025);
    });
    it.each<[string, unknown]>([
      ['missing', undefined],
      ['null', null],
      ['""', ''],
      ['whitespace', '   '],
    ])('required: %s → REQUIRED', (_, day) => {
      expect(fail(Date_Only, { ...valid, day })).toEqual([{ field: 'day', code: 'REQUIRED' }]);
    });
    it.each([null, '', ' '])('optional: %j → null', (past) => {
      expect(ok(Date_Only, { ...valid, past }).past).toBeNull();
    });
    it('nullable: the key must be present', () => {
      expect(fail(Date_Only, { day: '2024-01-01' })).toEqual([{ field: 'nullable', code: 'REQUIRED' }]);
      expect(ok(Date_Only, { ...valid, nullable: '2024-01-02' }).nullable).toBe('2024-01-02');
    });
    it.each([undefined, null, ''])('default: %j → 2024-01-01', (withDefault) => {
      expect(ok(Date_Only, { ...valid, withDefault }).withDefault).toBe('2024-01-01');
    });
    it("min after max throws at declaration; 'now' is not compared", () => {
      expect(() => DateOnly({ min: '2024-02-01', max: '2024-01-31' })).toThrow(
        "nest-zod-kit: @DateOnly: min '2024-02-01' is after max '2024-01-31'.",
      );
      expect(() => DateOnly({ min: '2024-01-31', max: '2024-01-31' })).not.toThrow();
      expect(() => DateOnly({ min: '2999-01-01', max: 'now' })).not.toThrow();
    });
    it.each<[object, string]>([
      [{ min: '2020-1-1' }, "nest-zod-kit: @DateOnly: '2020-1-1' is not 'now' or a YYYY-MM-DD date."],
      [{ max: 'today' }, "nest-zod-kit: @DateOnly: 'today' is not 'now' or a YYYY-MM-DD date."],
      [{ max: '2024-02-30' }, "nest-zod-kit: @DateOnly: '2024-02-30' is not 'now' or a YYYY-MM-DD date."],
      [
        { min: '2024-01-01T00:00:00Z' },
        "nest-zod-kit: @DateOnly: '2024-01-01T00:00:00Z' is not 'now' or a YYYY-MM-DD date.",
      ],
      [{ min: 'NOW' }, "nest-zod-kit: @DateOnly: 'NOW' is not 'now' or a YYYY-MM-DD date."],
    ])('invalid bound %j throws at declaration', (options, message) => {
      expect(() => DateOnly(options)).toThrow(message);
    });
  });

  describe('response', () => {
    @Dto('Date_OnlyResponse')
    class Date_OnlyResponse {
      @DateOnly({ min: '2020-01-01', max: 'now' }, (d) => d.refine(() => false, 'NEVER')) day!: string;
      @Optional() @DateOnly() maybe?: string | null;
    }

    it.each<[unknown, string]>([
      ['2024-01-31', '2024-01-31'],
      ['1999-12-31', '1999-12-31'],
      ['2999-02-30', '2999-02-30'],
      [' not a date ', ' not a date '],
      [new Date('2024-01-31T00:00:00Z'), '2024-01-31'],
      // 23:30 on 31 Jan in UTC is already 1 Feb in Dhaka: the UTC date is written.
      [new Date('2024-01-31T23:30:00Z'), '2024-01-31'],
      [new Date('2024-02-01T01:00:00+06:00'), '2024-01-31'],
    ])('%j → %j (type only, a Date written as its UTC date)', (day, expected) => {
      expect(respond(Date_OnlyResponse, { day })).toEqual({ day: expected });
    });

    it('an optional date may be null or missing', () => {
      expect(respond(Date_OnlyResponse, { day: '2024-01-01', maybe: null })).toEqual({
        day: '2024-01-01',
        maybe: null,
      });
      expect(respond(Date_OnlyResponse, { day: '2024-01-01' })).toEqual({ day: '2024-01-01' });
    });

    it.each<[string, unknown]>([
      ['an invalid Date', new Date(Number.NaN)],
      ['a number', 20240131],
      ['an object', { toISOString: () => '2024-01-31' }],
    ])('%s → INVALID_TYPE', (_, day) => {
      expect(respondFail(Date_OnlyResponse, { day })).toEqual([{ field: 'day', ...STRING }]);
    });
  });

  describe('OpenAPI', () => {
    it('shows format: date', () => {
      expect(prop(Date_Only, 'Date_Only', 'day')).toStrictEqual({
        type: 'string',
        format: 'date',
        pattern: DATE_PATTERN,
      });
      expect(prop(Date_Only, 'Date_Only', 'withDefault')).toStrictEqual({
        type: 'string',
        format: 'date',
        pattern: DATE_PATTERN,
        default: '2024-01-01',
      });
    });
  });
});

describe('@DateTime', () => {
  @Dto('Date_Time')
  class Date_Time {
    @DateTime() at!: string;
    @Optional() @DateTime({ offset: false }) utc?: string | null;
    @Optional() @DateTime({ min: '2024-01-01T00:00:00+06:00', max: '2024-12-31T23:59:59Z' }) in2024?: string | null;
    @Optional() @DateTime({ min: 'now' }) future?: string | null;
    @Optional() @DateTime({ max: 'now' }) past?: string | null;
    @Optional() @DateTime({}, (d) => d.refine((v) => v.endsWith('Z'), 'UTC_ONLY')) zOnly?: string | null;
    @Optional() @DateTime({ error: 'DATE_BAD_TIME' }) custom?: string | null;
  }
  const valid = { at: '2025-01-01T00:00:00Z' };

  @Dto('Date_TimePrecise')
  class Date_TimePrecise {
    @Optional() @DateTime({ min: '2024-01-01T00:00:00.0000001Z' }) nanoMin?: string | null;
    @Optional() @DateTime({ max: '2024-01-01T00:00:00.0000001Z' }) nanoMax?: string | null;
  }

  describe('accepts', () => {
    it.each([
      '2025-06-01T09:30:00Z',
      '2025-06-01T09:30:00+06:00',
      '2025-06-01T09:30:00-05:30',
      '2025-06-01T09:30:00+00:00',
      '2025-06-01T09:30:00.1Z',
      '2025-06-01T09:30:00.123Z',
      '2025-06-01T09:30:00.123456789Z',
      '2024-02-29T23:59:59Z',
    ])('%j, as sent', (at) => {
      expect(ok(Date_Time, { at }).at).toBe(at);
    });
    it('trims', () => {
      expect(ok(Date_Time, { at: ' 2025-06-01T09:30:00Z ' }).at).toBe('2025-06-01T09:30:00Z');
    });
    it.each(['2025-06-01T03:30:00Z', '2025-06-01T03:30:00.5Z'])('offset: false accepts Z: %j', (utc) => {
      expect(ok(Date_Time, { ...valid, utc }).utc).toBe(utc);
    });
  });

  describe('rejects', () => {
    it.each([
      '2025-06-01T09:30:00',
      '2025-06-01T09:30Z',
      '2025-06-01',
      '2025-06-01 09:30:00Z',
      '2025-06-01T25:00:00Z',
      '2025-02-30T00:00:00Z',
      '2025-06-01T09:30:00+6',
      '2025-06-01T09:30:00z',
      'now',
      '1717234200000',
    ])('%j → INVALID_DATE', (at) => {
      expect(fail(Date_Time, { at })).toEqual([{ field: 'at', ...INVALID_DATETIME }]);
    });
    it.each(['2025-06-01T09:30:00+06:00', '2025-06-01T09:30:00+00:00', '2025-06-01T09:30:00'])(
      'offset: false rejects %j',
      (utc) => {
        expect(fail(Date_Time, { ...valid, utc })).toEqual([{ field: 'utc', ...INVALID_DATETIME }]);
      },
    );
    it.each<[unknown]>([[1717234200000], [new Date()], [false], [['2025-01-01T00:00:00Z']]])(
      '%s → INVALID_TYPE',
      (at) => {
        expect(fail(Date_Time, { at })).toEqual([{ field: 'at', ...STRING }]);
      },
    );
    it('a custom error replaces INVALID_DATE', () => {
      expect(fail(Date_Time, { ...valid, custom: 'x' })).toEqual([
        { field: 'custom', code: 'DATE_BAD_TIME', params: { format: 'datetime' } },
      ]);
    });
  });

  describe('edge cases', () => {
    it.each([
      '2024-01-01T00:00:00+06:00',
      '2023-12-31T18:00:00Z',
      '2023-12-31T12:00:00-06:00',
      '2024-12-31T23:59:59Z',
      '2025-01-01T05:59:59+06:00',
    ])('bounds compare as instants and are inclusive: %j', (in2024) => {
      expect(ok(Date_Time, { ...valid, in2024 }).in2024).toBe(in2024);
    });
    it.each<[string, object]>([
      ['2023-12-31T17:59:59Z', { code: 'TOO_EARLY', params: { min: '2024-01-01T00:00:00+06:00' } }],
      ['2023-12-31T23:59:59+06:00', { code: 'TOO_EARLY', params: { min: '2024-01-01T00:00:00+06:00' } }],
      ['2025-01-01T00:00:00Z', { code: 'TOO_LATE', params: { max: '2024-12-31T23:59:59Z' } }],
      ['2024-12-31T23:59:59.001Z', { code: 'TOO_LATE', params: { max: '2024-12-31T23:59:59Z' } }],
      ['2024-12-31T18:00:00-06:00', { code: 'TOO_LATE', params: { max: '2024-12-31T23:59:59Z' } }],
    ])('%j → %j', (in2024, detail) => {
      expect(fail(Date_Time, { ...valid, in2024 })).toEqual([{ field: 'in2024', ...detail }]);
    });
    it("'now' is the current instant, evaluated at parse time", () => {
      expect(fail(Date_Time, { ...valid, future: '2026-12-11T19:29:59.999Z' })).toEqual([
        { field: 'future', code: 'TOO_EARLY', params: { min: '2026-12-11T19:30:00.000Z' } },
      ]);
      expect(ok(Date_Time, { ...valid, future: '2026-12-12T01:30:00+06:00' }).future).toBe('2026-12-12T01:30:00+06:00');
      expect(fail(Date_Time, { ...valid, past: '2026-12-11T19:30:00.001Z' })).toEqual([
        { field: 'past', code: 'TOO_LATE', params: { max: '2026-12-11T19:30:00.000Z' } },
      ]);
      vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
      expect(ok(Date_Time, { ...valid, past: '2026-12-11T19:30:00.001Z' }).past).toBe('2026-12-11T19:30:00.001Z');
    });
    it.each<[keyof Date_TimePrecise, string, object]>([
      [
        'nanoMin',
        '2024-01-01T00:00:00.000000099Z',
        { code: 'TOO_EARLY', params: { min: '2024-01-01T00:00:00.0000001Z' } },
      ],
      ['nanoMin', '2024-01-01T00:00:00Z', { code: 'TOO_EARLY', params: { min: '2024-01-01T00:00:00.0000001Z' } }],
      ['nanoMin', '2024-01-01T06:00:00+06:00', { code: 'TOO_EARLY', params: { min: '2024-01-01T00:00:00.0000001Z' } }],
      [
        'nanoMax',
        '2024-01-01T00:00:00.0000002Z',
        { code: 'TOO_LATE', params: { max: '2024-01-01T00:00:00.0000001Z' } },
      ],
      ['nanoMax', '2024-01-01T00:00:00.001Z', { code: 'TOO_LATE', params: { max: '2024-01-01T00:00:00.0000001Z' } }],
    ])('sub-millisecond bounds count: %s %j → %j', (field, value, detail) => {
      expect(fail(Date_TimePrecise, { [field]: value })).toEqual([{ field, ...detail }]);
    });
    it.each<[keyof Date_TimePrecise, string]>([
      ['nanoMin', '2024-01-01T00:00:00.0000001Z'],
      ['nanoMin', '2024-01-01T00:00:00.00000010Z'],
      ['nanoMin', '2024-01-01T00:00:00.0000001001Z'],
      ['nanoMin', '2024-01-01T06:00:00.001+06:00'],
      ['nanoMax', '2024-01-01T00:00:00.0000001Z'],
      ['nanoMax', '2024-01-01T00:00:00Z'],
      ['nanoMax', '2024-01-01T05:59:59.9999999+06:00'],
    ])('sub-millisecond bounds are inclusive: %s %j', (field, value) => {
      expect(ok(Date_TimePrecise, { [field]: value })).toEqual({ [field]: value });
    });
    it.each<[string, string]>([
      ['a date in range', '2024-06-01'],
      ['a date before min', '2023-06-01'],
      ['a local date-time after max', '2025-06-01T00:00:00'],
    ])('does not range-check a value that is not a date-time: %s', (_label, in2024) => {
      expect(fail(Date_Time, { ...valid, in2024 })).toStrictEqual([{ field: 'in2024', ...INVALID_DATETIME }]);
    });
    it('does not run the extend callback on a value that is not a date-time', () => {
      expect(fail(Date_Time, { ...valid, zOnly: 'garbage' })).toStrictEqual([{ field: 'zOnly', ...INVALID_DATETIME }]);
    });
    it('the extend callback narrows', () => {
      expect(fail(Date_Time, { ...valid, zOnly: '2025-01-01T00:00:00+06:00' })).toEqual([
        { field: 'zOnly', code: 'UTC_ONLY' },
      ]);
    });
    it.each<[string, unknown]>([
      ['missing', undefined],
      ['null', null],
      ['""', ''],
      ['whitespace', ' '],
    ])('required: %s → REQUIRED', (_, at) => {
      expect(fail(Date_Time, { at })).toEqual([{ field: 'at', code: 'REQUIRED' }]);
    });
    it.each([null, '', ' '])('optional: %j → null', (utc) => {
      expect(ok(Date_Time, { ...valid, utc }).utc).toBeNull();
    });
    it.each<[object, string]>([
      [
        { min: '2024-01-01' },
        "nest-zod-kit: @DateTime: '2024-01-01' is not 'now' or an ISO date-time with Z or an offset.",
      ],
      [
        { max: '2024-01-01T00:00:00' },
        "nest-zod-kit: @DateTime: '2024-01-01T00:00:00' is not 'now' or an ISO date-time with Z or an offset.",
      ],
      [
        { max: 'tomorrow' },
        "nest-zod-kit: @DateTime: 'tomorrow' is not 'now' or an ISO date-time with Z or an offset.",
      ],
    ])('invalid bound %j throws at declaration', (options, message) => {
      expect(() => DateTime(options)).toThrow(message);
    });
    it('an offset bound is allowed even with offset: false', () => {
      expect(() => DateTime({ offset: false, min: '2024-01-01T00:00:00+06:00' })).not.toThrow();
    });
    it.each<[object]>([
      [{ min: '2024-01-01T00:00:00.0000002Z', max: '2024-01-01T00:00:00.0000001Z' }],
      [{ min: '2024-01-01T06:00:01+06:00', max: '2024-01-01T00:00:00Z' }],
    ])('min after max throws at declaration: %j', (options) => {
      expect(() => DateTime(options)).toThrow(/^nest-zod-kit: @DateTime: min '.+' is after max '.+'\.$/);
    });
    it.each<[object]>([
      [{ min: '2024-01-01T06:00:00+06:00', max: '2024-01-01T00:00:00Z' }],
      [{ min: 'now', max: '2000-01-01T00:00:00Z' }],
    ])('equal bounds, or a bound that is now, do not throw: %j', (options) => {
      expect(() => DateTime(options)).not.toThrow();
    });
  });

  describe('response', () => {
    @Dto('Date_TimeResponse')
    class Date_TimeResponse {
      @DateTime({ min: 'now', offset: false }, (d) => d.refine(() => false, 'NEVER')) at!: string;
    }

    it.each<[unknown, string]>([
      ['2000-01-01T00:00:00+06:00', '2000-01-01T00:00:00+06:00'],
      ['yesterday', 'yesterday'],
      [new Date('2024-01-31T10:30:00+06:00'), '2024-01-31T04:30:00.000Z'],
      [new Date(0), '1970-01-01T00:00:00.000Z'],
    ])('%j → %j (type only, a Date written with toISOString)', (at, expected) => {
      expect(respond(Date_TimeResponse, { at })).toEqual({ at: expected });
    });

    it.each<[string, unknown]>([
      ['an invalid Date', new Date('nope')],
      ['a timestamp', 1717234200000],
    ])('%s → INVALID_TYPE', (_, at) => {
      expect(respondFail(Date_TimeResponse, { at })).toEqual([{ field: 'at', ...STRING }]);
    });
  });

  describe('OpenAPI', () => {
    it('shows format: date-time', () => {
      expect(prop(Date_Time, 'Date_Time', 'at')).toStrictEqual({
        type: 'string',
        format: 'date-time',
        pattern: DATETIME_PATTERN,
      });
    });
  });
});

/** Applies `decorator` to a fresh DTO's `value` and builds its response schema. */
function responseOf(decorator: unknown): () => unknown {
  class Date_Untyped {
    value!: unknown;
  }
  (decorator as (target: object, key: string) => void)(Date_Untyped.prototype, 'value');
  Dto(uniqueName('Date_Untyped'))(Date_Untyped);
  return () => schemaOf(Date_Untyped, 'response');
}

describe('@DateOnly and @DateTime: an .or() callback keeps the range codes of the date side', () => {
  @Dto('Date_OrRange')
  class Date_OrRange {
    @Optional() @DateOnly({ min: '2020-01-01', max: '2020-12-31' }, (d) => d.or(z.literal('never'))) day?:
      string | null;
    @Optional() @DateTime({ max: '2024-12-31T23:59:59Z' }, (d) => d.or(z.literal('never'))) at?: string | null;
  }

  it.each<[keyof Date_OrRange, string, object]>([
    ['day', '2021-01-01', { code: 'TOO_LATE', params: { max: '2020-12-31' } }],
    ['day', '2019-12-31', { code: 'TOO_EARLY', params: { min: '2020-01-01' } }],
    ['at', '2025-01-01T00:00:00Z', { code: 'TOO_LATE', params: { max: '2024-12-31T23:59:59Z' } }],
  ])('%s %j → %j, not INVALID_TYPE', (key, value, detail) => {
    expect(fail(Date_OrRange, { [key]: value })).toEqual([{ field: key, ...detail }]);
  });

  it('the other side still passes', () => {
    expect(ok(Date_OrRange, { day: 'never', at: 'never' })).toEqual({ day: 'never', at: 'never' });
  });
});

describe('@DateOnly and @DateTime in a response: an extend callback that changes the type', () => {
  @Dto('Date_ResponseTyped')
  class Date_ResponseTyped {
    @DateOnly({ response: z.int() }, (d) => d.transform((v) => Number(v.slice(0, 4))).pipe(z.int())) year!: number;
    @DateTime({ response: z.date().transform((v) => v.toISOString()) }, (d) =>
      z.codec(d, z.date(), { decode: (v) => new Date(v), encode: (v) => v.toISOString() }),
    )
    at!: Date;
    @DateOnly({ response: z.union([z.string(), z.literal(0)]) }, (d) => d.or(z.literal(0))) day!: string | 0;
  }

  describe('accepts', () => {
    it('with { response }: what the response schema says, as written', () => {
      expect(respond(Date_ResponseTyped, { year: 2025, at: new Date('2025-01-01T00:00:00Z'), day: 0 })).toStrictEqual({
        year: 2025,
        at: '2025-01-01T00:00:00.000Z',
        day: 0,
      });
    });

    it('the request gives the property type', () => {
      expect(
        ok(Date_ResponseTyped, { year: '2025-06-01', at: '2025-01-01T00:00:00Z', day: '2025-01-02' }),
      ).toStrictEqual({ year: 2025, at: new Date('2025-01-01T00:00:00Z'), day: '2025-01-02' });
    });
  });

  describe('rejects', () => {
    it('with { response }: what the response schema rejects', () => {
      expect(respondFail(Date_ResponseTyped, { year: '2025-06-01', at: 'x', day: true })).toStrictEqual([
        { field: 'year', code: 'INVALID_TYPE', params: { expected: 'number' } },
        { field: 'at', code: 'INVALID_TYPE', params: { expected: 'date' } },
        { field: 'day', code: 'INVALID_TYPE', params: { expected: 'union' } },
      ]);
    });

    it.each<[string, unknown]>([
      ['@DateOnly .transform()', DateOnly({}, (d) => d.transform((v) => new Date(v)))],
      ['@DateTime .transform()', DateTime({}, (d) => d.transform((v) => new Date(v)))],
      ['@DateOnly .or()', DateOnly({}, (d) => d.or(z.literal(0)))],
      ['@DateTime .nullable()', DateTime({}, (d) => d.nullable())],
    ])('%s without { response }: the response schema throws', (_label, decorator) => {
      expect(responseOf(decorator)).toThrow(
        "nest-zod-kit: 'Date_Untyped.value': its extend callback changes the value's type",
      );
    });
  });

  describe('edge cases', () => {
    it('a callback that keeps the type: a Date is still written as an ISO string', () => {
      @Dto(uniqueName('Date_ResponseSame'))
      class Date_ResponseSame {
        @DateOnly({}, (d) => d.refine((v) => !v.endsWith('-13'))) day!: string;
        @DateTime({}, (d) => d.refine((v) => v.length > 0)) at!: string;
      }
      const at = new Date('2025-01-02T03:04:05Z');
      expect(respond(Date_ResponseSame, { day: at, at })).toStrictEqual({ day: '2025-01-02', at: at.toISOString() });
    });

    it('{ response } without a callback replaces the response schema too', () => {
      @Dto(uniqueName('Date_ResponsePlain'))
      class Date_ResponsePlain {
        @DateOnly({ response: z.literal('fixed') }) day!: string;
      }
      expect(respond(Date_ResponsePlain, { day: 'fixed' })).toStrictEqual({ day: 'fixed' });
      expect(respondFail(Date_ResponsePlain, { day: new Date() })).toStrictEqual([
        { field: 'day', code: 'INVALID_OPTION', params: { options: ['fixed'] } },
      ]);
    });
  });
});
