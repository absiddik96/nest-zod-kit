import { describe, expect, it } from 'vitest';
import { formatValue, pluralCategory } from '../../../src/core/messages/format.js';

/** A tag every `Intl` constructor rejects with a RangeError. */
const BAD = 'x-bad!';

describe('formatValue', () => {
  describe('accepts', () => {
    it.each<[unknown, string, string]>([
      [300, 'en', '300'],
      [300, 'bn', '৩০০'],
      [100_000, 'en', '100,000'],
      [100_000, 'bn', '১,০০,০০০'],
      [-1234.5, 'bn', '-১,২৩৪.৫'],
      [0.5, 'bn', '০.৫'],
      [0.1 + 0.2, 'en', '0.30000000000000004'],
      [5n, 'bn', '৫'],
      [10n ** 20n, 'en', '100,000,000,000,000,000,000'],
    ])('number %s in %s → %s', (value, locale, expected) => {
      expect(formatValue(value, 'max', locale)).toBe(expected);
    });

    it.each<[readonly unknown[], string, string, string]>([
      [['draft', 'live', 'archived'], 'options', 'en', 'draft, live, or archived'],
      [['a', 'b'], 'options', 'en', 'a or b'],
      [['a', 'b'], 'names', 'en', 'a and b'],
      [['a', 'b'], 'names', 'bn', 'a এবং b'],
      [[1, 2], 'options', 'bn', '১ বা ২'],
      [[1000, 2500], 'options', 'en', '1000 or 2500'],
      [[1000, 2500], 'options', 'bn', '১০০০ বা ২৫০০'],
      [[1000, 2500], 'names', 'en', '1,000 and 2,500'],
      [[5, 'x'], 'options', 'bn', '৫ বা x'],
      [['2024-01-31', '2024-01-31T00:00:00Z'], 'options', 'en', '2024-01-31 or 2024-01-31T00:00:00Z'],
      [['2024-01-31'], 'min', 'en', '2024-01-31'],
      [['only'], 'options', 'en', 'only'],
      [[], 'options', 'en', ''],
      [[['a', 'b'], 'c'], 'names', 'en', 'a and b and c'],
    ])('list %j as %s in %s → %s', (value, name, locale, expected) => {
      expect(formatValue(value, name, locale)).toBe(expected);
    });

    it.each<[string, string, string]>([
      ['2024-01-31', 'en', 'Jan 31, 2024'],
      ['2024-02-29', 'bn', '২৯ ফেব, ২০২৪'],
      // Years 0–99 are those years, not 1900–1999 (AUDIT5-errors F4).
      ['0099-12-31', 'en', 'Dec 31, 99'],
      ['0001-01-01', 'en', 'Jan 1, 1'],
      ['9999-12-31', 'en', 'Dec 31, 9999'],
    ])('a YYYY-MM-DD bound %s in %s → the date %s', (value, locale, expected) => {
      expect(formatValue(value, 'min', locale)).toBe(expected);
      expect(formatValue(value, 'max', locale)).toBe(expected);
    });

    it.each<[string, string, string]>([
      ['2024-01-31T00:00Z', 'en', 'Jan 31, 2024, 12:00:00 AM UTC'],
      ['2024-01-31T00:00:00Z', 'en', 'Jan 31, 2024, 12:00:00 AM UTC'],
      ['2024-01-31T00:00:00.000Z', 'en', 'Jan 31, 2024, 12:00:00 AM UTC'],
      ['2024-01-31T10:30:00Z', 'en', 'Jan 31, 2024, 10:30:00 AM UTC'],
      ['2024-01-31T00:00:00+06:00', 'en', 'Jan 30, 2024, 6:00:00 PM UTC'],
      ['2024-01-31T10:30:00.0000001-05:30', 'en', 'Jan 31, 2024, 4:00:00 PM UTC'],
      ['2024-01-31T10:30:00Z', 'bn', '৩১ জানু, ২০২৪, ১০:৩০:০০ AM UTC'],
    ])('a date-time bound %s in %s → with its time in UTC: %s', (value, locale, expected) => {
      expect(formatValue(value, 'max', locale)).toBe(expected);
    });

    it.each<[Date, string]>([
      [new Date(Date.UTC(2024, 0, 31)), 'Jan 31, 2024, 12:00:00 AM UTC'],
      [new Date('2024-01-31T10:30:00Z'), 'Jan 31, 2024, 10:30:00 AM UTC'],
    ])('a Date bound %s → with its time: %s', (value, expected) => {
      expect(formatValue(value, 'min', 'en')).toBe(expected);
    });
  });

  describe('rejects', () => {
    it.each([
      ['2024-01-31T00:00:00', 'a local time'],
      ['2024-01-31T10:30:00+0600', 'an offset without a colon'],
      ['2024-01-31T25:00:00Z', 'hour 25'],
      ['2024-02-31', 'an impossible date'],
      ['2023-02-29', 'a non-leap 29 February'],
      ['0099-02-29', 'a 29 February in year 99 (not a leap year; 1999 is not either)'],
      ['0100-02-29', 'a 29 February in year 100 (not a leap year)'],
      ['0000-01-01', 'year 0 (calendars write it as 1 BC, which would read as year 1)'],
      ['2024-13-01', 'month 13'],
      ['24-01-31', 'a short year'],
      ['draft', 'a plain word'],
      ['', 'an empty string'],
    ])('leaves %j as it is (%s)', (value) => {
      expect(formatValue(value, 'min', 'en')).toBe(value);
    });

    it.each(['options', 'at', 'format', ''])('a date-like string in the %j param is left as it is', (name) => {
      expect(formatValue('2024-01-31', name, 'en')).toBe('2024-01-31');
      expect(formatValue('2024-01-31T00:00:00Z', name, 'en')).toBe('2024-01-31T00:00:00Z');
    });

    it('a Date in a param that is not a bound is written as its ISO string', () => {
      expect(formatValue(new Date('2024-01-31T10:30:00Z'), 'at', 'en')).toBe('2024-01-31T10:30:00.000Z');
    });
  });

  describe('edge cases', () => {
    it.each<[unknown, string]>([
      [true, 'true'],
      [false, 'false'],
      [null, 'null'],
      [undefined, 'undefined'],
      [{ a: 1 }, '[object Object]'],
      [Symbol.for('s'), 'Symbol(s)'],
    ])('%s falls back to String()', (value, expected) => {
      expect(formatValue(value, 'x', 'en')).toBe(expected);
    });

    it.each<[number, string]>([
      [Number.NaN, 'NaN'],
      [Number.POSITIVE_INFINITY, '∞'],
      [-0, '-0'],
    ])('special number %s → %s', (value, expected) => {
      expect(formatValue(value, 'max', 'en')).toBe(expected);
    });

    it.each<[string, unknown]>([
      ['a null-prototype object', Object.create(null)],
      ['a list holding one', [Object.create(null)]],
      [
        'an object whose toString throws',
        {
          toString: (): string => {
            throw new Error('no');
          },
        },
      ],
    ])('%s cannot be written: undefined, never a throw (AUDIT5-errors F10)', (_title, value) => {
      expect(formatValue(value, 'x', 'en')).toBeUndefined();
    });

    it.each<[string, unknown[], string]>([
      // eslint-disable-next-line no-sparse-arrays -- the hole is what is tested
      ['options', [1, , 3], '1, , or 3'],
      // eslint-disable-next-line no-sparse-arrays -- the hole is what is tested
      ['x', [, 'a'], ' and a'],
      ['options', [undefined, 'a'], ' or a'],
    ])('a hole in the %s list is written as empty text: %j → %j', (name, value, expected) => {
      expect(formatValue(value, name, 'en')).toBe(expected);
    });

    it('a bigint in a list gets the locale digits', () => {
      expect(formatValue([5n, 'x'], 'options', 'bn')).toBe('৫ বা x');
    });

    it('an invalid Date does not throw', () => {
      expect(formatValue(new Date(Number.NaN), 'min', 'en')).toBe('Invalid Date');
      expect(formatValue(new Date(Number.NaN), 'at', 'en')).toBe('Invalid Date');
    });

    it('formatters are cached per locale: more locales than the cache holds still format right', () => {
      for (let i = 0; i < 120; i += 1) {
        const locale = `en-u-nu-latn-x-c${String(i)}`;
        expect(formatValue(1000, 'max', locale)).toBe('1,000');
        expect(formatValue(['a', 'b'], 'options', locale)).toBe('a or b');
        expect(formatValue('2024-01-31', 'min', locale)).toBe('Jan 31, 2024');
      }
      expect(formatValue(1000, 'max', 'bn')).toBe('১,০০০');
      expect(formatValue(1000, 'max', 'bn')).toBe('১,০০০');
    });

    describe('a locale tag Intl rejects', () => {
      it('writes numbers plainly', () => {
        expect(formatValue(1000, 'max', BAD)).toBe('1000');
        expect(formatValue(7n, 'max', BAD)).toBe('7');
      });
      it('joins lists with commas', () => {
        expect(formatValue(['a', 'b', 'c'], 'options', BAD)).toBe('a, b, c');
      });
      it('leaves dates as sent', () => {
        expect(formatValue('2024-01-31', 'min', BAD)).toBe('2024-01-31');
        expect(formatValue('2024-01-31T10:30:00Z', 'max', BAD)).toBe('2024-01-31T10:30:00Z');
        expect(formatValue(new Date(Date.UTC(2024, 0, 31)), 'min', BAD)).toBe('2024-01-31T00:00:00.000Z');
      });
      it('remembers that the tag is rejected, and keeps answering the same', () => {
        expect(formatValue(1000, 'max', BAD)).toBe('1000');
        expect(formatValue(1000, 'max', BAD)).toBe('1000');
      });
    });
  });
});

describe('pluralCategory', () => {
  describe('accepts', () => {
    it.each<[number, string, string]>([
      [1, 'en', 'one'],
      [0, 'en', 'other'],
      [2, 'en', 'other'],
      [1.5, 'en', 'other'],
      [0, 'fr', 'one'],
      [1, 'fr', 'one'],
      [2, 'ru', 'few'],
      [1, 'bn', 'one'],
    ])('%s in %s → %s', (count, locale, expected) => {
      expect(pluralCategory(count, locale)).toBe(expected);
    });

    it.each<[unknown, string]>([
      [1n, 'one'],
      ['1', 'one'],
      ['-1', 'one'],
      [2n, 'other'],
      ['12', 'other'],
    ])('a bigint or whole-number string counts as its number: %s → %s', (count, expected) => {
      expect(pluralCategory(count, 'en')).toBe(expected);
    });
  });

  describe('rejects', () => {
    it.each<[unknown]>([
      [undefined],
      [null],
      ['1.0'],
      ['1e0'],
      [' 1'],
      [''],
      [10n ** 400n],
      ['9'.repeat(400)],
      [Number.NaN],
      [Number.POSITIVE_INFINITY],
    ])('%s is not a count', (count) => {
      expect(pluralCategory(count, 'en')).toBeUndefined();
    });
  });

  describe('edge cases', () => {
    it('a locale tag Intl rejects has no category', () => {
      expect(pluralCategory(1, BAD)).toBeUndefined();
    });
  });
});
