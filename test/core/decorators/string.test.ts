import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Dto,
  Matches,
  type MatchesOptions,
  Optional,
  schemaOf,
  Str,
  type StrOptions,
  translateDetails,
  z,
} from '../../../src/core/index.js';
import { fail, ok, prop, respond, respondFail, uniqueName, wrongTypes } from '../helpers.js';

const WRONG_TYPES = wrongTypes('ab');
const STRING = { code: 'INVALID_TYPE', params: { expected: 'string' } };
/** Exponential backtracking on a run of `a`s that does not end the way it must (~2^n steps). */
const CATASTROPHIC = /^(a+)+$/;
/** Long enough to take seconds if the regex ran on it; over every `max` below. */
const LONG_RUN = `${'a'.repeat(25)}!`;

describe('@Str', () => {
  @Dto('Str_Basic')
  class Str_Basic {
    @Str({ min: 2, max: 5 }) name!: string;
    @Optional() @Str({ max: 5 }) nick?: string | null;
  }

  @Dto('Str_Options')
  class Str_Options {
    @Optional() @Str({ max: 10, trim: false }) raw?: string | null;
    @Optional() @Str({ max: 1 }) nfc?: string | null;
    @Optional() @Str({ max: 1, normalize: false }) asSent?: string | null;
    @Optional() @Str({ max: 1, normalize: 'NFD' }) nfd?: string | null;
    @Optional() @Str({ max: 1, normalize: 'NFKC' }) nfkc?: string | null;
    @Optional() @Str({ max: 2 }) short?: string | null;
    @Optional() @Str({ max: 5, normalize: 'NFKC' }) compat?: string | null;
  }

  @Dto('Str_Extend')
  class Str_Extend {
    @Optional() @Str({ max: 10 }, (s) => s.toLowerCase().regex(/^[a-z]+$/)) slug?: string | null;
    @Optional() @Str({ max: 10 }, (s) => s.transform((v) => v.length)) length?: number | null;
    @Optional() @Str({ max: 10 }, (s) => s.refine((v) => v !== 'admin', 'STR_RESERVED')) handle?: string | null;
  }

  @Dto('Str_Custom')
  class Str_Custom {
    @Str({ min: 2, max: 3, error: 'STR_BAD_CODE', message: { en: 'Bad code', bn: 'ভুল কোড' } }) code!: string;
  }

  @Dto('Str_Lengths')
  class Str_Lengths {
    @Str({ max: 9 }) noMin!: string;
    @Str({ min: 0, max: 9 }) zero!: string;
    @Str({ min: 1, max: 9 }) one!: string;
    @Str({ min: 3, max: 9 }) three!: string;
  }

  @Dto('Str_Slow')
  class Str_Slow {
    @Str({ max: 20 }, (s) => s.regex(CATASTROPHIC)) slow!: string;
  }

  @Dto('Str_Response')
  class Str_Response {
    @Str({ min: 3, max: 5 }, (s) => s.toUpperCase().regex(/^[A-Z]+$/)) name!: string;
    @Optional() @Str({ max: 1 }) nick?: string | null;
  }

  describe('accepts', () => {
    it.each([
      ['ab', 'ab'],
      ['abcde', 'abcde'],
      ['  abcde  ', 'abcde'],
      ['\tab\n', 'ab'],
      ['\u00a0ab\u00a0', 'ab'],
      ['বাংলা', 'বাংলা'],
      ['😀😀😀😀😀', '😀😀😀😀😀'],
      ['👨‍👩‍👧', '👨‍👩‍👧'],
      ['a b', 'a b'],
    ])('%j → %j (min 2, max 5, after trimming)', (name, expected) => {
      expect(ok(Str_Basic, { name })).toEqual({ name: expected });
    });

    it('keeps an optional value', () => {
      expect(ok(Str_Basic, { name: 'ab', nick: ' caf\u00e9 ' })).toEqual({ name: 'ab', nick: 'caf\u00e9' });
    });
  });

  describe('rejects', () => {
    it.each([
      ['a', 'TOO_SHORT', { min: 2 }],
      [' a ', 'TOO_SHORT', { min: 2 }],
      ['abcdef', 'TOO_LONG', { max: 5 }],
      ['বাংলাদেশ', 'TOO_LONG', { max: 5 }],
      ['😀😀😀😀😀😀', 'TOO_LONG', { max: 5 }],
      ['👨‍👩‍👧‍👦', 'TOO_LONG', { max: 5 }],
    ])('%j → %s', (name, code, params) => {
      expect(fail(Str_Basic, { name })).toEqual([{ field: 'name', code, params }]);
    });

    it.each(WRONG_TYPES)('a %s → INVALID_TYPE', (_, value) => {
      expect(fail(Str_Basic, { name: value, nick: value }, 'first')).toEqual([
        { field: 'name', code: 'INVALID_TYPE', params: { expected: 'string' } },
        { field: 'nick', code: 'INVALID_TYPE', params: { expected: 'string' } },
      ]);
    });

    it.each([
      ['missing', {}],
      ['undefined', { name: undefined }],
      ['null', { name: null }],
      ['""', { name: '' }],
      ['whitespace', { name: ' \t\n ' }],
    ])('required and %s → REQUIRED', (_, input) => {
      expect(fail(Str_Basic, input)).toEqual([{ field: 'name', code: 'REQUIRED' }]);
    });
  });

  describe('edge cases', () => {
    it.each([
      ['missing', {}, {}],
      ['null', { short: null }, { short: null }],
      ['""', { short: '' }, { short: null }],
      ['whitespace', { short: '   ' }, { short: null }],
    ])('@Optional and %s', (_, input, expected) => {
      expect(ok(Str_Options, input)).toEqual(expected);
    });

    it('trim: false keeps the whitespace and counts it', () => {
      expect(ok(Str_Options, { raw: ' x ' })).toEqual({ raw: ' x ' });
      expect(fail(Str_Options, { raw: ` ${'x'.repeat(9)} ` })).toEqual([
        { field: 'raw', code: 'TOO_LONG', params: { max: 10 } },
      ]);
      // Presence still sees a blank value as blank.
      expect(ok(Str_Options, { raw: '   ' })).toEqual({ raw: null });
    });

    it('a zero-width space is not whitespace: it is kept and counted', () => {
      expect(ok(Str_Options, { short: '\u200ba' })).toEqual({ short: '\u200ba' });
      expect(fail(Str_Options, { short: '\u200bab' })).toEqual([
        { field: 'short', code: 'TOO_LONG', params: { max: 2 } },
      ]);
    });

    it('lengths are code points: an emoji counts as 1, not 2 UTF-16 units', () => {
      expect(ok(Str_Options, { nfc: '😀' })).toEqual({ nfc: '😀' });
      expect(fail(Str_Options, { nfc: '😀😀' })).toEqual([{ field: 'nfc', code: 'TOO_LONG', params: { max: 1 } }]);
    });

    it("with errors: 'all', an array sent for a string is INVALID_TYPE only: no length check of the array (decorators N4)", () => {
      expect(fail(Str_Basic, { name: ['a'] })).toEqual([
        { field: 'name', code: 'INVALID_TYPE', params: { expected: 'string' } },
      ]);
    });

    it.each([
      ['nfc', 'e\u0301', '\u00e9'],
      ['nfc', '\u00e9', '\u00e9'],
      ['asSent', '\u00e9', '\u00e9'],
      ['nfkc', 'e\u0301', '\u00e9'],
      ['nfc', '\ufb01', '\ufb01'],
    ])('%s: %j → %j (normalized before the length check)', (field, value, expected) => {
      expect(ok(Str_Options, { [field]: value })).toEqual({ [field]: expected });
    });

    it.each([
      ['asSent', 'e\u0301'],
      ['nfd', '\u00e9'],
      ['nfkc', '\ufb01'],
    ])('%s: %j is too long once normalized', (field, value) => {
      expect(fail(Str_Options, { [field]: value })).toEqual([{ field, code: 'TOO_LONG', params: { max: 1 } }]);
    });

    it.each(['\u00a8x', '\u00b4x', '\u02d8x', '\u203ex', '\u1fbdx', 'x\u00a8'])(
      'NFKC: %j is normalized before it is trimmed, so no space is left at the ends; parsing again changes nothing',
      (value) => {
        const { compat } = ok(Str_Options, { compat: value });
        expect(compat).toBe(value.normalize('NFKC').trim());
        expect(compat?.trim()).toBe(compat);
        expect(ok(Str_Options, { compat })).toEqual({ compat });
      },
    );

    it.each<[string, unknown]>([
      ['a length that is an object', { length: { toString: null } }],
      ['a numeric length', { length: 5 }],
      ['a string length', { length: '9' }],
    ])('%s (not a string) → INVALID_TYPE, never a TypeError', (_label, value) => {
      expect(fail(Str_Basic, { name: value })).toEqual([{ field: 'name', ...STRING }]);
      expect(fail(Str_Lengths, { noMin: value, zero: 'a', one: 'a', three: 'abc' })).toEqual([
        { field: 'noMin', ...STRING },
      ]);
    });

    it('a callback that adds a length rule runs it on strings only', () => {
      @Dto(uniqueName('Str_CallbackLength'))
      class Str_CallbackLength {
        @Str({ max: 5 }, (s) => s.min(3)) code!: string;
        @Optional() @Str({ max: 5 }, (s) => s.or(z.array(z.string()).max(1))) either?: string | string[] | null;
      }
      expect(fail(Str_CallbackLength, { code: { length: { toString: null } } })).toEqual([
        { field: 'code', ...STRING },
      ]);
      expect(fail(Str_CallbackLength, { code: 'abc', either: { length: { toString: null } } })).toEqual([
        { field: 'either', code: 'INVALID_TYPE', params: { expected: 'union' } },
      ]);
      expect(fail(Str_CallbackLength, { code: 'ab' })).toEqual([
        { field: 'code', code: 'TOO_SHORT', params: { min: 3 } },
      ]);
    });

    it('NFC gives Bangla one encoding: U+09DF and U+09AF U+09BC end up the same', () => {
      const composed = ok(Str_Options, { short: '\u09df' }).short;
      const decomposed = ok(Str_Options, { short: '\u09af\u09bc' }).short;
      expect(composed).toBe('\u09af\u09bc');
      expect(decomposed).toBe(composed);
    });

    it('the extend callback narrows the value', () => {
      expect(ok(Str_Extend, { slug: ' ABC ' })).toEqual({ slug: 'abc' });
      expect(fail(Str_Extend, { slug: 'a-b' })).toEqual([{ field: 'slug', code: 'INVALID_FORMAT' }]);
      expect(fail(Str_Extend, { handle: 'admin' })).toEqual([{ field: 'handle', code: 'STR_RESERVED' }]);
      expect(ok(Str_Extend, { handle: 'root' })).toEqual({ handle: 'root' });
    });

    it('the extend callback can change the output type', () => {
      expect(ok(Str_Extend, { length: ' abc ' })).toEqual({ length: 3 });
      expect(fail(Str_Extend, { length: 'x'.repeat(11) })).toEqual([
        { field: 'length', code: 'TOO_LONG', params: { max: 10 } },
      ]);
    });

    it.each([
      ['a', { min: 2 }],
      ['abcd', { max: 3 }],
      [7, { expected: 'string' }],
    ])('the field error replaces the code of %j', (code, params) => {
      expect(fail(Str_Custom, { code })).toEqual([{ field: 'code', code: 'STR_BAD_CODE', params }]);
    });

    it('the field error does not replace REQUIRED', () => {
      expect(fail(Str_Custom, { code: ' ' })).toEqual([{ field: 'code', code: 'REQUIRED' }]);
    });

    it('the field message is registered for translation', () => {
      expect(translateDetails(fail(Str_Custom, { code: 'a' }), 'bn')).toEqual([
        { field: 'code', code: 'STR_BAD_CODE', params: { min: 2 }, message: 'ভুল কোড' },
      ]);
    });

    it('message without error is a declaration error', () => {
      expect(() => Str({ max: 1, message: 'x' })).toThrow(/'message' needs 'error'/);
    });

    it('max aborts: a catastrophic extend regex never runs on an over-long value (ReDoS)', () => {
      const start = performance.now();
      expect(fail(Str_Slow, { slow: LONG_RUN })).toEqual([{ field: 'slow', code: 'TOO_LONG', params: { max: 20 } }]);
      expect(performance.now() - start).toBeLessThan(50);
      expect(fail(Str_Slow, { slow: 'aaa!' })).toEqual([{ field: 'slow', code: 'INVALID_FORMAT' }]);
      expect(ok(Str_Slow, { slow: 'aaa' })).toEqual({ slow: 'aaa' });
    });

    it('max aborts: no extend rule runs on an over-long value', () => {
      const rule = vi.fn(() => true);
      @Dto(uniqueName('Str_Refined'))
      class Str_Refined {
        @Str({ max: 3 }, (s) => s.refine(rule)) value!: string;
      }
      expect(fail(Str_Refined, { value: 'abcd' })).toEqual([{ field: 'value', code: 'TOO_LONG', params: { max: 3 } }]);
      expect(rule).not.toHaveBeenCalled();
    });
  });

  describe('declaration errors', () => {
    it.each<[string, StrOptions, string]>([
      ['no max (plain JavaScript)', {} as StrOptions, 'nest-zod-kit: @Str needs { max }.'],
      ['min above max', { min: 10, max: 5 }, 'nest-zod-kit: @Str: min (10) is greater than max (5).'],
      ['a negative max', { max: -1 }, 'nest-zod-kit: @Str: max must be a whole number >= 1.'],
      ['a fractional min', { min: 1.5, max: 5 }, 'nest-zod-kit: @Str: min must be a whole number >= 0.'],
      ['a NaN max', { max: Number.NaN }, 'nest-zod-kit: @Str: max must be a whole number >= 1.'],
      ['max 0 (a string is at least 1 long)', { max: 0 }, 'nest-zod-kit: @Str: max must be a whole number >= 1.'],
      [
        'an unknown normalization form (plain JavaScript)',
        { max: 5, normalize: 'NFX' } as unknown as StrOptions,
        "nest-zod-kit: @Str: normalize must be 'NFC', 'NFD', 'NFKC', 'NFKD' or false.",
      ],
    ])('%s throws when the decorator is created', (_, options, message) => {
      expect(() => Str(options)).toThrow(message);
    });

    it('min equal to max is fine', () => {
      expect(() => Str({ min: 5, max: 5 })).not.toThrow();
    });
  });

  describe('response', () => {
    it.each<[string, string]>([
      ['  untrimmed  ', '  untrimmed  '],
      ['x', 'x'],
      ['lower', 'lower'],
      ['e\u0301', 'e\u0301'],
    ])('checks the type only: %j stays %j (no trim, length, normalize or extend rules)', (name, expected) => {
      expect(respond(Str_Response, { name })).toEqual({ name: expected });
    });

    it('strips nothing it knows and keeps an optional value as sent', () => {
      expect(respond(Str_Response, { name: 'ab', nick: ' long ' })).toEqual({ name: 'ab', nick: ' long ' });
    });

    it.each(WRONG_TYPES)('a %s → INVALID_TYPE', (_, name) => {
      expect(respondFail(Str_Response, { name })).toEqual([
        { field: 'name', code: 'INVALID_TYPE', params: { expected: 'string' } },
      ]);
    });
  });

  describe('OpenAPI', () => {
    it('shows minLength and maxLength', () => {
      expect(prop(Str_Basic, 'Str_Basic', 'name')).toEqual({ type: 'string', minLength: 2, maxLength: 5 });
      expect(prop(Str_Basic, 'Str_Basic', 'nick')).toEqual({
        type: 'string',
        minLength: 1,
        maxLength: 5,
        nullable: true,
      });
    });

    it.each<[keyof Str_Lengths, number]>([
      ['noMin', 1],
      ['zero', 1],
      ['one', 1],
      ['three', 3],
    ])('%s documents minLength %i (a blank value is never valid)', (key, minLength) => {
      expect(prop(Str_Lengths, 'Str_Lengths', key)).toEqual({ type: 'string', minLength, maxLength: 9 });
    });
  });
});

describe('@Matches', () => {
  @Dto('Str_Matches')
  class Str_Matches {
    @Matches(/^01[3-9]\d{8}$/, {
      max: 11,
      error: 'STR_INVALID_PHONE',
      message: { en: 'Invalid phone', bn: 'ভুল ফোন নম্বর' },
    })
    phone!: string;
    @Optional() @Matches(/^[A-Z]+$/, { min: 2, max: 4, trim: false }) code?: string | null;
    @Optional() @Matches(/\d/, { max: 10 }) hasDigit?: string | null;
    @Optional() @Matches(/^[a-z]+$/, { max: 10 }, (s) => s.refine((v) => v !== 'admin', 'STR_RESERVED')) handle?:
      string | null;
    @Optional() @Matches(/^\d+$/, { max: 5 }, (s) => s.transform(Number)) digits?: number | null;
  }
  const phone = '01711111111';

  const spiedRegex = /^a+$/;
  @Dto('Str_MatchesSpy')
  class Str_MatchesSpy {
    @Matches(spiedRegex, { max: 3 }) value!: string;
  }

  @Dto('Str_MatchesSlow')
  class Str_MatchesSlow {
    @Matches(CATASTROPHIC, { max: 20 }) slow!: string;
  }

  @Dto('Str_MatchesNormalize')
  class Str_MatchesNormalize {
    /** U+00E9 only: a decomposed é matches once it is NFC-normalized. */
    @Optional() @Matches(/^\u00e9$/, { max: 1 }) nfc?: string | null;
    @Optional() @Matches(/^\u00e9$/, { max: 2, normalize: false }) asSent?: string | null;
    @Optional() @Matches(/^e\u0301$/, { max: 2, normalize: 'NFD' }) nfd?: string | null;
  }

  @Dto('Str_MatchesResponse')
  class Str_MatchesResponse {
    @Matches(/^[a-z]+$/, { min: 2, max: 3 }) code!: string;
  }

  describe('accepts', () => {
    it.each([
      [{ phone: ' 01711111111 ' }, { phone }],
      [
        { phone, code: 'AB' },
        { phone, code: 'AB' },
      ],
      [
        { phone, code: 'ABCD' },
        { phone, code: 'ABCD' },
      ],
      [
        { phone, hasDigit: 'abc1def' },
        { phone, hasDigit: 'abc1def' },
      ],
      [
        { phone, digits: '00042' },
        { phone, digits: 42 },
      ],
    ])('%j → %j', (input, expected) => {
      expect(ok(Str_Matches, input)).toEqual(expected);
    });
  });

  describe('rejects', () => {
    it.each([
      [{ phone: '02711111111' }, [{ field: 'phone', code: 'STR_INVALID_PHONE' }]],
      [{ phone: '017111111112222' }, [{ field: 'phone', code: 'STR_INVALID_PHONE', params: { max: 11 } }]],
      [{ phone: 1711111111 }, [{ field: 'phone', code: 'STR_INVALID_PHONE', params: { expected: 'string' } }]],
      [{ phone, code: ' AB' }, [{ field: 'code', code: 'INVALID_FORMAT' }]],
      [{ phone, code: 'A' }, [{ field: 'code', code: 'TOO_SHORT', params: { min: 2 } }]],
      [{ phone, code: 'ABCDE' }, [{ field: 'code', code: 'TOO_LONG', params: { max: 4 } }]],
      [{ phone, code: 'ab' }, [{ field: 'code', code: 'INVALID_FORMAT' }]],
      [{ phone, hasDigit: 'abc' }, [{ field: 'hasDigit', code: 'INVALID_FORMAT' }]],
      [{ phone, handle: 'admin' }, [{ field: 'handle', code: 'STR_RESERVED' }]],
    ])('%j → %j', (input, expected) => {
      expect(fail(Str_Matches, input)).toEqual(expected);
    });

    it.each(WRONG_TYPES)('a %s → INVALID_TYPE', (_, value) => {
      expect(fail(Str_Matches, { phone, code: value }, 'first')).toEqual([
        { field: 'code', code: 'INVALID_TYPE', params: { expected: 'string' } },
      ]);
    });

    it.each([
      ['missing', {}],
      ['null', { phone: null }],
      ['""', { phone: '' }],
      ['whitespace', { phone: '  ' }],
    ])('required and %s → REQUIRED (the field error does not replace it)', (_, input) => {
      expect(fail(Str_Matches, input)).toEqual([{ field: 'phone', code: 'REQUIRED' }]);
    });
  });

  describe('edge cases', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('max is checked first: the regex never runs on an over-long value', () => {
      const test = vi.spyOn(spiedRegex, 'test');
      expect(fail(Str_MatchesSpy, { value: 'a'.repeat(10_000) })).toEqual([
        { field: 'value', code: 'TOO_LONG', params: { max: 3 } },
      ]);
      expect(test).not.toHaveBeenCalled();
      expect(ok(Str_MatchesSpy, { value: 'aaa' })).toEqual({ value: 'aaa' });
      expect(test).toHaveBeenCalledWith('aaa');
    });

    it('the length counts after trimming', () => {
      expect(ok(Str_Matches, { phone: `   ${phone}   ` })).toEqual({ phone });
    });

    it.each([
      ['missing', {}, { phone }],
      ['null', { code: null }, { phone, code: null }],
      ['""', { code: '' }, { phone, code: null }],
      ['whitespace', { code: '  ' }, { phone, code: null }],
    ])('@Optional and %s', (_, input, expected) => {
      expect(ok(Str_Matches, { phone, ...input })).toEqual(expected);
    });

    it('the field message is registered for translation', () => {
      expect(translateDetails(fail(Str_Matches, { phone: '0' }), 'en')).toEqual([
        { field: 'phone', code: 'STR_INVALID_PHONE', message: 'Invalid phone' },
      ]);
    });

    it.each<[keyof Str_MatchesNormalize, string, string]>([
      ['nfc', 'e\u0301', '\u00e9'],
      ['nfc', '\u00e9', '\u00e9'],
      ['asSent', '\u00e9', '\u00e9'],
      ['nfd', '\u00e9', 'e\u0301'],
    ])('normalize: %s %j → %j before the regex', (field, value, expected) => {
      expect(ok(Str_MatchesNormalize, { [field]: value })).toEqual({ [field]: expected });
    });

    it('normalize: false leaves a decomposed é as sent, so the regex fails', () => {
      expect(fail(Str_MatchesNormalize, { asSent: 'e\u0301' })).toEqual([{ field: 'asSent', code: 'INVALID_FORMAT' }]);
    });

    it('a catastrophic regex never runs on an over-long value (ReDoS)', () => {
      const start = performance.now();
      expect(fail(Str_MatchesSlow, { slow: LONG_RUN })).toEqual([
        { field: 'slow', code: 'TOO_LONG', params: { max: 20 } },
      ]);
      expect(performance.now() - start).toBeLessThan(50);
    });
  });

  describe('declaration errors', () => {
    it.each<[string, MatchesOptions, string]>([
      ['no max (plain JavaScript)', {} as MatchesOptions, 'nest-zod-kit: @Matches needs { max }.'],
      ['min above max', { min: 4, max: 3 }, 'nest-zod-kit: @Matches: min (4) is greater than max (3).'],
      ['a fractional max', { max: 2.5 }, 'nest-zod-kit: @Matches: max must be a whole number >= 1.'],
      ['max 0', { max: 0 }, 'nest-zod-kit: @Matches: max must be a whole number >= 1.'],
      [
        'an unknown normalization form (plain JavaScript)',
        { max: 5, normalize: 'nfc' } as unknown as MatchesOptions,
        "nest-zod-kit: @Matches: normalize must be 'NFC', 'NFD', 'NFKC', 'NFKD' or false.",
      ],
    ])('%s throws when the decorator is created', (_, options, message) => {
      expect(() => Matches(/x/, options)).toThrow(message);
    });

    it.each<[string, unknown]>([
      ['undefined', undefined],
      ['a string', '^x$'],
    ])('a regex that is %s (plain JavaScript) throws when the decorator is created', (_, regex) => {
      expect(() => Matches(regex as RegExp, { max: 5 })).toThrow(
        'nest-zod-kit: @Matches: the first argument must be a RegExp.',
      );
    });

    it('a value that is no string never reaches the regex: INVALID_TYPE, never a TypeError', () => {
      const dto = Matches(/^\d+$/, { max: 3 });
      class Str_MatchesLength {
        value!: unknown;
      }
      (dto as (target: object, key: string) => void)(Str_MatchesLength.prototype, 'value');
      Dto(uniqueName('Str_MatchesLength'))(Str_MatchesLength);
      expect(fail(Str_MatchesLength, { value: { length: { toString: null } } })).toEqual([
        { field: 'value', ...STRING },
      ]);
    });
  });

  describe('response', () => {
    it.each(['UPPER', ' padded ', 'toolong', 'x'])('checks the type only: %j is kept as it is', (code) => {
      expect(respond(Str_MatchesResponse, { code })).toEqual({ code });
    });

    it('a number → INVALID_TYPE', () => {
      expect(respondFail(Str_MatchesResponse, { code: 5 })).toEqual([
        { field: 'code', code: 'INVALID_TYPE', params: { expected: 'string' } },
      ]);
    });
  });

  describe('OpenAPI', () => {
    it('shows maxLength, minLength and the pattern', () => {
      expect(prop(Str_Matches, 'Str_Matches', 'phone')).toEqual({
        type: 'string',
        minLength: 1,
        maxLength: 11,
        pattern: '^01[3-9]\\d{8}$',
      });
      expect(prop(Str_Matches, 'Str_Matches', 'code')).toEqual({
        type: 'string',
        minLength: 2,
        maxLength: 4,
        pattern: '^[A-Z]+$',
        nullable: true,
      });
    });
  });
});

describe('@Str and @Matches: an .or() callback keeps the size codes of the string side', () => {
  @Dto('Str_OrSizes')
  class Str_OrSizes {
    @Optional() @Str({ min: 2, max: 3 }, (s) => s.or(z.number())) str?: string | number | null;
    @Optional() @Matches(/^[a-z]+$/, { max: 3 }, (s) => s.or(z.number())) code?: string | number | null;
  }

  it.each<[keyof Str_OrSizes, unknown, object]>([
    ['str', 'abcd', { code: 'TOO_LONG', params: { max: 3 } }],
    ['str', 'a', { code: 'TOO_SHORT', params: { min: 2 } }],
    ['code', 'abcd', { code: 'TOO_LONG', params: { max: 3 } }],
  ])('%s %j → %j, not INVALID_TYPE', (key, value, detail) => {
    expect(fail(Str_OrSizes, { [key]: value })).toEqual([{ field: key, ...detail }]);
  });

  it('the other side still passes', () => {
    expect(ok(Str_OrSizes, { str: 5, code: 6 })).toEqual({ str: 5, code: 6 });
  });
});

describe('@Str and @Matches in a response: an extend callback that changes the type', () => {
  @Dto('Str_ResponseTyped')
  class Str_ResponseTyped {
    @Str({ max: 5, response: z.number() }, (s) => s.transform((v) => v.length).pipe(z.number())) length!: number;
    @Str({ max: 5, response: z.union([z.string(), z.number()]) }, (s) => s.or(z.number())) maybe!: string | number;
    @Matches(/^\d+$/, { max: 5, response: z.int() }, (s) => s.transform(Number).pipe(z.int())) digits!: number;
  }

  describe('accepts', () => {
    it('with { response }: what the response schema says, as written', () => {
      const sent = { length: 99, maybe: 7, digits: 12 };
      expect(respond(Str_ResponseTyped, sent)).toStrictEqual(sent);
    });

    it('the request gives the property type', () => {
      expect(ok(Str_ResponseTyped, { length: 'abc', maybe: 7, digits: '12' })).toStrictEqual({
        length: 3,
        maybe: 7,
        digits: 12,
      });
    });
  });

  describe('rejects', () => {
    it('with { response }: what the response schema rejects', () => {
      expect(respondFail(Str_ResponseTyped, { length: 'abc', maybe: true, digits: 1.5 })).toStrictEqual([
        { field: 'length', code: 'INVALID_TYPE', params: { expected: 'number' } },
        { field: 'maybe', code: 'INVALID_TYPE', params: { expected: 'union' } },
        { field: 'digits', code: 'INVALID_TYPE', params: { expected: 'int' } },
      ]);
    });

    it.each<[string, unknown]>([
      ['@Str .transform()', Str({ max: 5 }, (s) => s.transform((v) => v.length))],
      ['@Matches .transform()', Matches(/^\d+$/, { max: 5 }, (s) => s.transform(Number))],
      ['@Str .or()', Str({ max: 2 }, (s) => s.or(z.literal(0)))],
      ['@Matches .nullable()', Matches(/^\d+$/, { max: 2 }, (s) => s.nullable())],
    ])(
      '%s without { response }: the response schema throws, naming the field; the request works',
      (_label, decorator) => {
        class Str_Untyped {
          value!: unknown;
        }
        (decorator as (target: object, key: string) => void)(Str_Untyped.prototype, 'value');
        Dto(uniqueName('Str_Untyped'))(Str_Untyped);
        expect(() => schemaOf(Str_Untyped, 'response')).toThrow(
          "nest-zod-kit: 'Str_Untyped.value': its extend callback changes the value's type",
        );
        expect(ok(Str_Untyped, { value: '12' })).toBeDefined();
      },
    );
  });

  describe('edge cases', () => {
    it('a callback that keeps the type (refine, overwrite) leaves the response a plain string check', () => {
      @Dto(uniqueName('Str_ResponseSame'))
      class Str_ResponseSame {
        @Str({ max: 5 }, (s) => s.overwrite((v) => v.toUpperCase()).refine((v) => v !== 'X')) code!: string;
      }
      expect(respond(Str_ResponseSame, { code: ' x too long ' })).toStrictEqual({ code: ' x too long ' });
    });
  });
});
