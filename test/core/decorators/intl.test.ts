import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArrayOf, Dto, Locale, Optional, schemaOf, TimeZone, translateDetails, z } from '../../../src/core/index.js';
import { fail, ok, prop, respond, respondFail, uniqueName, wrongTypes } from '../helpers.js';

/** `count` spellings of a long zone name that differ only in letter case, none of them asked for before in this process. */
function caseVariants(count: number): string[] {
  const name = 'america/north_dakota/new_salem';
  const offset = Number(uniqueName('zones').split('_').at(-1)) * count;
  return Array.from({ length: count }, (_, index) => {
    let bits = offset + index;
    return name.replace(/[a-z]/gu, (char) => {
      const upper = bits % 2 === 1;
      bits = Math.floor(bits / 2);
      return upper ? char.toUpperCase() : char;
    });
  });
}

@Dto('Intl_TimeZones')
class Intl_TimeZones {
  @ArrayOf(TimeZone(), { max: 1000 }) zones!: string[];
}

/** True when `Intl` of this runtime accepts `name` as a time zone. */
function isKnownZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

describe('@TimeZone', () => {
  @Dto('Intl_TimeZone')
  class Intl_TimeZone {
    @TimeZone() tz!: string;
    @Optional() @TimeZone({}, (s) => s.refine((v) => v.startsWith('Asia/'), 'INTL_NOT_ASIA')) asia?: string | null;
    @Optional() @TimeZone({ error: 'INTL_BAD_ZONE', message: { en: 'Pick a zone' } }) custom?: string | null;
  }

  describe('accepts', () => {
    it.each([
      ['Asia/Dhaka', 'Asia/Dhaka'],
      [' Asia/Dhaka ', 'Asia/Dhaka'],
      ['America/New_York', 'America/New_York'],
      ['UTC', 'UTC'],
      ['Etc/UTC', 'Etc/UTC'],
    ])('%j → %j', (tz, expected) => {
      expect(ok(Intl_TimeZone, { tz })).toEqual({ tz: expected });
    });

    it.each([
      ['asia/dhaka', 'Asia/Dhaka'],
      ['ASIA/DHAKA', 'Asia/Dhaka'],
      ['utc', 'UTC'],
      ['america/new_york', 'America/New_York'],
    ])('fixes the letter case: %j → %j', (tz, expected) => {
      expect(ok(Intl_TimeZone, { tz })).toEqual({ tz: expected });
    });

    // Aliases and legacy names. Engines differ in what they resolve these to (one keeps
    // `Asia/Calcutta`, another answers `Asia/Kolkata`; `EST` may become `America/Panama`), so only
    // what holds everywhere is asserted: the name is accepted, no other zone is substituted (the
    // value equals the input but for letter case), and the result is a zone `Intl` knows.
    it.each([['Asia/Calcutta'], ['US/Eastern'], ['GMT'], ['gmt'], ['etc/utc'], ['EST']])(
      'keeps the alias %j (letter case aside)',
      (tz) => {
        const result = ok(Intl_TimeZone, { tz }).tz;
        expect(result.toLowerCase()).toBe(tz.toLowerCase());
        expect(isKnownZone(result)).toBe(true);
      },
    );
  });

  describe('rejects', () => {
    it.each([['Mars/Olympus'], ['+06:00'], ['-05:00'], ['Z'], ['UTC+6'], ['not a zone'], ['Asia/'], ['/Asia/Dhaka']])(
      '%j → INVALID_TIMEZONE',
      (tz) => {
        expect(fail(Intl_TimeZone, { tz })).toEqual([{ field: 'tz', code: 'INVALID_TIMEZONE' }]);
      },
    );

    it('65 characters → TOO_LONG, and the zone is not looked up', () => {
      expect(fail(Intl_TimeZone, { tz: 'a'.repeat(65) })).toEqual([
        { field: 'tz', code: 'TOO_LONG', params: { max: 64 } },
      ]);
    });

    it.each(wrongTypes('UTC'))('a %s → INVALID_TYPE', (_, tz) => {
      expect(fail(Intl_TimeZone, { tz })).toEqual([
        { field: 'tz', code: 'INVALID_TYPE', params: { expected: 'string' } },
      ]);
    });

    it.each([
      ['missing', {}],
      ['null', { tz: null }],
      ['""', { tz: '' }],
      ['whitespace', { tz: '  ' }],
    ])('required and %s → REQUIRED', (_, input) => {
      expect(fail(Intl_TimeZone, input)).toEqual([{ field: 'tz', code: 'REQUIRED' }]);
    });
  });

  describe('edge cases', () => {
    it('64 characters are checked as a zone, not as too long', () => {
      expect(fail(Intl_TimeZone, { tz: 'a'.repeat(64) })).toEqual([{ field: 'tz', code: 'INVALID_TIMEZONE' }]);
    });

    it('the extend callback sees the fixed case', () => {
      expect(ok(Intl_TimeZone, { tz: 'UTC', asia: 'asia/dhaka' })).toEqual({ tz: 'UTC', asia: 'Asia/Dhaka' });
      expect(fail(Intl_TimeZone, { tz: 'UTC', asia: 'Europe/London' })).toEqual([
        { field: 'asia', code: 'INTL_NOT_ASIA' },
      ]);
    });

    it('the field error and message', () => {
      const details = fail(Intl_TimeZone, { tz: 'UTC', custom: 'Mars/Olympus' });
      expect(details).toEqual([{ field: 'custom', code: 'INTL_BAD_ZONE' }]);
      expect(translateDetails(details, 'en')[0]?.message).toBe('Pick a zone');
    });

    it.each([
      ['null', null],
      ['""', ''],
      ['whitespace', ' '],
    ])('@Optional and %s → null', (_, asia) => {
      expect(ok(Intl_TimeZone, { tz: 'UTC', asia })).toEqual({ tz: 'UTC', asia: null });
    });

    describe('Intl is asked at most once per name (cached)', () => {
      afterEach(() => {
        vi.restoreAllMocks();
      });

      it('valid names: once each, not once for the check and again for the case fix', () => {
        const zones = caseVariants(200);
        const built = vi.spyOn(Intl, 'DateTimeFormat');
        const parsed = ok(Intl_TimeZones, { zones });
        expect(parsed.zones).toEqual(zones.map(() => 'America/North_Dakota/New_Salem'));
        expect(built).toHaveBeenCalledTimes(zones.length);
        built.mockClear();
        ok(Intl_TimeZones, { zones });
        expect(built).not.toHaveBeenCalled();
      });

      it('an invalid name is remembered as invalid', () => {
        const zones = Array.from({ length: 3 }, () => 'Mars/Olympus');
        expect(fail(Intl_TimeZones, { zones })).toHaveLength(3);
        const built = vi.spyOn(Intl, 'DateTimeFormat');
        expect(fail(Intl_TimeZones, { zones })).toEqual(
          [0, 1, 2].map((index) => ({ field: `zones.${String(index)}`, code: 'INVALID_TIMEZONE' })),
        );
        expect(built).not.toHaveBeenCalled();
      });

      it('a flood of distinct names (more than the cache holds) gives the same answers', () => {
        const junk = Array.from({ length: 1000 }, (_, index) => `Nowhere/Zone${String(index)}`);
        expect(fail(Intl_TimeZones, { zones: junk })).toHaveLength(100 + 1);
        expect(ok(Intl_TimeZones, { zones: ['asia/dhaka', 'UTC', 'Asia/Calcutta'] }).zones).toEqual([
          'Asia/Dhaka',
          'UTC',
          'Asia/Calcutta',
        ]);
        expect(fail(Intl_TimeZones, { zones: ['UTC', 'Nowhere/Zone999'] })).toEqual([
          { field: 'zones.1', code: 'INVALID_TIMEZONE' },
        ]);
      });
    });
  });

  describe('OpenAPI', () => {
    it('shows a non-blank string of at most 64', () => {
      expect(prop(Intl_TimeZone, 'Intl_TimeZone', 'tz')).toEqual({ type: 'string', minLength: 1, maxLength: 64 });
    });
  });

  describe('response', () => {
    it.each(['asia/dhaka', 'Mars/Olympus', '  UTC  ', 'a'.repeat(65)])('checks the type only: %j is kept', (tz) => {
      expect(respond(Intl_TimeZone, { tz })).toEqual({ tz });
    });

    it('a number → INVALID_TYPE', () => {
      expect(respondFail(Intl_TimeZone, { tz: 6 })).toEqual([
        { field: 'tz', code: 'INVALID_TYPE', params: { expected: 'string' } },
      ]);
    });
  });
});

describe('@Locale', () => {
  @Dto('Intl_Locale')
  class Intl_Locale {
    @Locale() locale!: string;
    @Optional() @Locale({ error: 'INTL_BAD_LANG' }) lang?: string | null;
    @Optional()
    @Locale({}, (s) => s.refine((v) => ['bn', 'en'].includes(v.split('-')[0] ?? ''), 'INTL_UNSUPPORTED'))
    supported?: string | null;
  }

  describe('accepts', () => {
    it.each([
      ['en', 'en'],
      ['bn', 'bn'],
      [' bn-bd ', 'bn-BD'],
      ['en-us', 'en-US'],
      ['EN-latn-us', 'en-Latn-US'],
      ['zh-hant-tw', 'zh-Hant-TW'],
      ['iw', 'he'],
      ['und', 'und'],
      ['en-US-u-ca-buddhist', 'en-US-u-ca-buddhist'],
    ])('%j → %j', (locale, expected) => {
      expect(ok(Intl_Locale, { locale })).toEqual({ locale: expected });
    });
  });

  describe('rejects', () => {
    it.each([['en_US'], ['x'], ['123'], ['en--US'], ['i-klingon'], ['x-private'], ['abcdefghi'], ['en-'], ['-en']])(
      '%j → INVALID_LOCALE',
      (locale) => {
        expect(fail(Intl_Locale, { locale })).toEqual([{ field: 'locale', code: 'INVALID_LOCALE' }]);
      },
    );

    it('36 characters → TOO_LONG', () => {
      expect(fail(Intl_Locale, { locale: 'a'.repeat(36) })).toEqual([
        { field: 'locale', code: 'TOO_LONG', params: { max: 35 } },
      ]);
    });

    it.each(wrongTypes('en'))('a %s → INVALID_TYPE', (_, locale) => {
      expect(fail(Intl_Locale, { locale })).toEqual([
        { field: 'locale', code: 'INVALID_TYPE', params: { expected: 'string' } },
      ]);
    });

    it.each([
      ['missing', {}],
      ['null', { locale: null }],
      ['""', { locale: '' }],
      ['whitespace', { locale: ' ' }],
    ])('required and %s → REQUIRED', (_, input) => {
      expect(fail(Intl_Locale, input)).toEqual([{ field: 'locale', code: 'REQUIRED' }]);
    });
  });

  describe('edge cases', () => {
    it('35 characters are checked as a tag, not as too long', () => {
      const locale = 'en-US-u-ca-buddhist-nu-latn-x-abcde';
      expect(locale).toHaveLength(35);
      expect(ok(Intl_Locale, { locale })).toEqual({ locale });
    });

    it('the field error', () => {
      expect(fail(Intl_Locale, { locale: 'en', lang: '!!' })).toEqual([{ field: 'lang', code: 'INTL_BAD_LANG' }]);
      expect(fail(Intl_Locale, { locale: 'en', lang: 'a'.repeat(36) })).toEqual([
        { field: 'lang', code: 'INTL_BAD_LANG', params: { max: 35 } },
      ]);
    });

    it('the extend callback sees the canonical tag', () => {
      expect(ok(Intl_Locale, { locale: 'en', supported: 'BN-bd' })).toEqual({ locale: 'en', supported: 'bn-BD' });
      expect(fail(Intl_Locale, { locale: 'en', supported: 'fr' })).toEqual([
        { field: 'supported', code: 'INTL_UNSUPPORTED' },
      ]);
    });

    it.each([
      ['null', null],
      ['""', ''],
      ['whitespace', ' '],
    ])('@Optional and %s → null', (_, lang) => {
      expect(ok(Intl_Locale, { locale: 'en', lang })).toEqual({ locale: 'en', lang: null });
    });
  });

  describe('OpenAPI', () => {
    it('shows a non-blank string of at most 35', () => {
      expect(prop(Intl_Locale, 'Intl_Locale', 'locale')).toEqual({ type: 'string', minLength: 1, maxLength: 35 });
    });
  });

  describe('response', () => {
    it.each(['en-us', 'en_US', ' bn ', 'a'.repeat(36)])('checks the type only: %j is kept', (locale) => {
      expect(respond(Intl_Locale, { locale })).toEqual({ locale });
    });

    it('an array → INVALID_TYPE', () => {
      expect(respondFail(Intl_Locale, { locale: ['en'] })).toEqual([
        { field: 'locale', code: 'INVALID_TYPE', params: { expected: 'string' } },
      ]);
    });
  });
});

/** Applies `decorator` to a fresh DTO's `value`; returns the DTO. */
function untyped(decorator: unknown): new () => { value: unknown } {
  class Intl_Untyped {
    value!: unknown;
  }
  (decorator as (target: object, key: string) => void)(Intl_Untyped.prototype, 'value');
  Dto(uniqueName('Intl_Untyped'))(Intl_Untyped);
  return Intl_Untyped;
}

describe('@TimeZone and @Locale in a response: an extend callback that changes the type', () => {
  @Dto('Intl_ResponseTyped')
  class Intl_ResponseTyped {
    @TimeZone({ response: z.int() }, (s) => s.transform((zone) => zone.length).pipe(z.int())) zoneLength!: number;
    @Locale({ response: z.union([z.string(), z.literal(0)]) }, (s) => s.or(z.literal(0))) locale!: string | 0;
  }

  describe('accepts', () => {
    it('with { response }: what the response schema says, as written', () => {
      const sent = { zoneLength: 10, locale: 0 };
      expect(respond(Intl_ResponseTyped, sent)).toStrictEqual(sent);
      expect(respond(Intl_ResponseTyped, { zoneLength: 1, locale: 'any string' })).toStrictEqual({
        zoneLength: 1,
        locale: 'any string',
      });
    });
  });

  describe('rejects', () => {
    it('with { response }: what the response schema rejects', () => {
      expect(respondFail(Intl_ResponseTyped, { zoneLength: 'Asia/Dhaka', locale: 5 })).toStrictEqual([
        { field: 'zoneLength', code: 'INVALID_TYPE', params: { expected: 'number' } },
        { field: 'locale', code: 'INVALID_TYPE', params: { expected: 'union' } },
      ]);
    });

    it.each<[string, unknown]>([
      ['@TimeZone .transform()', TimeZone({}, (s) => s.transform((zone) => zone.length))],
      ['@Locale .transform()', Locale({}, (s) => s.transform((tag) => tag.split('-')))],
      ['@TimeZone .or()', TimeZone({}, (s) => s.or(z.literal(0)))],
      ['@Locale .nullable()', Locale({}, (s) => s.nullable())],
    ])(
      '%s without { response }: the response schema throws, naming the field; the request works',
      (_label, decorator) => {
        const dto = untyped(decorator);
        expect(() => schemaOf(dto, 'response')).toThrow(
          "nest-zod-kit: 'Intl_Untyped.value': its extend callback changes the value's type",
        );
        expect(ok(dto, { value: 'UTC' })).toBeDefined();
      },
    );
  });

  describe('edge cases', () => {
    it('a callback that keeps the type (refine, overwrite) leaves the response a plain string check', () => {
      @Dto(uniqueName('Intl_ResponseSame'))
      class Intl_ResponseSame {
        @TimeZone({}, (s) => s.refine((zone) => zone.startsWith('Asia/'))) zone!: string;
        @Locale({}, (s) => s.overwrite((tag) => tag.toLowerCase())) locale!: string;
      }
      const sent = { zone: 'not a zone', locale: 'EN-us' };
      expect(respond(Intl_ResponseSame, sent)).toStrictEqual(sent);
      expect(respondFail(Intl_ResponseSame, { zone: 1, locale: 'en' })).toStrictEqual([
        { field: 'zone', code: 'INVALID_TYPE', params: { expected: 'string' } },
      ]);
    });
  });
});
