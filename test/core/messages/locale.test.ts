import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { resolveLocale } from '../../../src/core/index.js';
import {
  assertMessagesOptions,
  DEFAULT_LOCALE,
  DEFAULT_LOCALES,
  resolveLocale as fromModule,
  localeFallbacks,
} from '../../../src/core/messages/locale.js';
import { propertyOptions } from '../../properties/settings.js';

function runs(defaultRuns: number, offset: number): { numRuns?: number; seed?: number } {
  const { numRuns, seed } = propertyOptions(defaultRuns, offset);
  return { numRuns, seed };
}

describe('resolveLocale', () => {
  const locales = ['en', 'bn'];

  describe('accepts', () => {
    it.each<[string | readonly string[], string]>([
      ['bn', 'bn'],
      ['BN', 'bn'],
      ['bn-BD', 'bn'],
      ['bn_BD', 'bn'],
      ['BN_bd', 'bn'],
      ['fr, bn;q=0.5', 'bn'],
      ['en;q=0.4, bn-BD;q=0.9', 'bn'],
      ['bn-BD,bn;q=0.9,en-US;q=0.8,en;q=0.7', 'bn'],
      ['en-US,en;q=0.9,bn;q=0.8', 'en'],
      ['bn;q=0, en', 'en'],
      ['de;q=0.9, bn', 'bn'],
      ['bn;q=abc, en;q=0.1', 'en'],
      [' bn ; q=1.0 ', 'bn'],
      ['bn;Q=0.9, en;q=0.1', 'bn'],
      // An upper-case `Q` is read too: it lowers `bn` below `en`, and `Q=0` excludes it.
      ['bn;Q=0.1, en;q=0.9', 'en'],
      ['bn;Q=0, en;q=0.5', 'en'],
      ['en;q=0.5, bn;q=0.5', 'en'],
      // A `q` outside RFC 9110's `0`–`1` with at most three decimals ignores the tag.
      ['en;q=0.5, bn;q=2', 'en'],
      ['en;q=0.5, bn;q=0x1', 'en'],
      ['en;q=0.5, bn;q=1e-1', 'en'],
      ['en;q=0.5, bn;q=0.0001', 'en'],
      ['en;q=0.5, bn;q=1.001', 'en'],
      ['en;q=0.5, bn;q=.5', 'en'],
      ['en;q=0.1, bn;q=1.000', 'bn'],
      ['en;q=0.1, bn;q=0.123', 'bn'],
      ['en;q=0.1, bn;q=1.', 'bn'],
      ['bn;level=1', 'bn'],
      ['bn;q=0.1;q=0.9, en;q=0.5', 'bn'],
      [['fr-FR', 'bn-IN', 'en'], 'bn'],
      [['en;q=0.1', 'bn'], 'bn'],
      [['fr', 42, 'bn'] as never, 'bn'],
    ])('%j → %s', (input, expected) => {
      expect(resolveLocale(input, locales, 'en')).toBe(expected);
    });

    it('returns the configured spelling, and matches a base tag to a regional locale', () => {
      expect(resolveLocale('pt-br', ['en', 'pt-BR'], 'en')).toBe('pt-BR');
      expect(resolveLocale('pt', ['en', 'pt-BR'], 'en')).toBe('pt-BR');
      expect(resolveLocale('pt-PT', ['en', 'pt-BR', 'pt'], 'en')).toBe('pt');
      expect(resolveLocale('pt-PT', ['en', 'pt-BR'], 'en')).toBe('pt-BR');
      expect(resolveLocale('zh-Hant-TW', ['zh_hant_tw', 'en'], 'en')).toBe('zh_hant_tw');
    });

    it.each<[string, readonly string[], string]>([
      // The script subtag decides: the tag's prefixes are tried before its bare language.
      ['zh-Hant-TW', ['zh-Hans', 'zh-Hant', 'en'], 'zh-Hant'],
      ['zh-Hans-CN', ['zh-Hant', 'zh-Hans', 'en'], 'zh-Hans'],
      ['sr-Latn-RS', ['sr-Cyrl', 'sr-Latn', 'en'], 'sr-Latn'],
      ['zh-Hant', ['zh-Hans-CN', 'zh-Hant-TW', 'en'], 'zh-Hant-TW'],
      ['zh-Hant-HK', ['zh-Hans-CN', 'zh-Hant-TW', 'en'], 'zh-Hant-TW'],
      ['en-US', ['en-GB', 'en', 'bn'], 'en'],
      ['de-x-foo', ['de', 'en'], 'de'],
    ])('%s with %j → %s', (input, supported, expected) => {
      expect(resolveLocale(input, supported, 'en')).toBe(expected);
    });
  });

  describe('rejects', () => {
    it.each<[unknown, string]>([
      [undefined, 'en'],
      [null, 'en'],
      ['', 'en'],
      [[], 'en'],
      [42, 'en'],
      [{ bn: 1 }, 'en'],
      ['fr', 'en'],
      ['bn;q=0', 'en'],
      ['bn;q=0.000', 'en'],
      ['bn;q=-1', 'en'],
      ['bn;q=', 'en'],
      ['bn;q=Infinity', 'en'],
      [',,;q=1,', 'en'],
      [';;;', 'en'],
      ['\u0000', 'en'],
      ['x'.repeat(1000), 'en'],
    ])('%j → the default %s', (input, expected) => {
      expect(resolveLocale(input as never, locales, 'en')).toBe(expected);
    });

    it.each(['bn;q=0.5=3', 'bn;q==1', 'bn;q=1=', 'bn; q = 0.5 = 3'])(
      'a q-value with a second `=` is not a qvalue, so %j is ignored',
      (header) => {
        expect(resolveLocale(`${header}, en;q=0.1`, ['bn', 'en'], 'en')).toBe('en');
        expect(resolveLocale(header, ['bn', 'en'], 'en')).toBe('en');
      },
    );
  });

  describe('edge cases', () => {
    it.each<[string, string]>([
      ['*', 'en'],
      ['fr, *;q=0.5, bn;q=0.1', 'en'],
      ['bn;q=0.1, *', 'en'],
      ['*;q=0, bn', 'bn'],
    ])('the wildcard in %j picks the default', (input, expected) => {
      expect(resolveLocale(input, locales, 'en')).toBe(expected);
    });

    it.each<[string, readonly string[], string]>([
      // `q=0` refuses a range: `*` then picks the first supported locale that is not refused.
      ['en;q=0, *', ['en', 'bn'], 'bn'],
      ['EN;Q=0, *', ['en', 'bn'], 'bn'],
      ['en;q=0, *', ['en-GB', 'en-US', 'bn'], 'bn'],
      ['en;q=0.000, *', ['en', 'bn'], 'bn'],
      // Only what the range covers: `en-US;q=0` does not refuse `en`.
      ['en-US;q=0, *', ['en', 'bn'], 'en'],
      // A refused locale is not matched through another tag's language either.
      ['bn-BD, bn;q=0', ['en', 'bn'], 'en'],
      ['bn-BD, bn-BD;q=0, en', ['bn-BD', 'en'], 'en'],
      // Everything refused: the default.
      ['en;q=0, bn;q=0, *', ['en', 'bn'], 'en'],
    ])('%j with %j → %s', (input, supported, expected) => {
      expect(resolveLocale(input, supported, 'en')).toBe(expected);
    });

    it('returns the default even when it is not in locales', () => {
      expect(resolveLocale('fr', ['en', 'bn'], 'bn')).toBe('bn');
      expect(resolveLocale('*', ['en'], 'xx')).toBe('xx');
    });

    it('no supported locales: always the default', () => {
      expect(resolveLocale('bn', [], 'en')).toBe('en');
    });

    it('the public entry exports the function of messages/locale.ts', () => {
      expect(resolveLocale).toBe(fromModule);
    });
  });
});

describe('assertMessagesOptions', () => {
  describe('accepts', () => {
    it.each<[object]>([[{}], [{ locales: ['bn', 'en'], defaultLocale: 'bn' }], [{ locales: [] }], [{ catalog: 5 }]])(
      '%j',
      (options) => {
        expect(() => {
          assertMessagesOptions(options);
        }).not.toThrow();
      },
    );
  });

  describe('rejects', () => {
    it.each<[unknown]>([[5], [''], ['  '], [null], [['en']]])('defaultLocale %j, with a clear setup error', (value) => {
      expect(() => {
        assertMessagesOptions({ defaultLocale: value });
      }).toThrow("nest-zod-kit: messages.defaultLocale must be a locale string, such as 'en'.");
    });

    it.each<[unknown]>([['en'], [[5]], [['en', '']], [null], [{ 0: 'en' }]])('locales %j', (value) => {
      expect(() => {
        assertMessagesOptions({ locales: value });
      }).toThrow("nest-zod-kit: messages.locales must be a list of locale strings, such as ['en', 'bn'].");
    });
  });
});

describe('localeFallbacks', () => {
  describe('accepts', () => {
    it.each<[string, string[]]>([
      ['en', ['en']],
      ['bn-BD', ['bn-BD', 'bn']],
      ['bn_BD', ['bn_BD', 'bn']],
      ['zh-Hant-TW', ['zh-Hant-TW', 'zh-Hant', 'zh']],
    ])('%s → %j', (locale, expected) => {
      expect(localeFallbacks(locale)).toEqual(expected);
    });
  });

  describe('edge cases', () => {
    it.each<[string, string[]]>([
      // A prefix that would end in a one-letter subtag (an extension or private-use marker) is skipped.
      ['de-x-foo', ['de-x-foo', 'de']],
      ['en-u-nu-beng', ['en-u-nu-beng', 'en-u-nu', 'en']],
      ['', []],
      ['-en', ['-en']],
      ['en-', ['en-', 'en']],
    ])('%j → %j', (locale, expected) => {
      expect(localeFallbacks(locale)).toEqual(expected);
    });
  });
});

describe('DEFAULT_LOCALES / DEFAULT_LOCALE', () => {
  describe('accepts', () => {
    it('English and Bangla, English first', () => {
      expect([DEFAULT_LOCALES, DEFAULT_LOCALE]).toEqual([['en', 'bn'], 'en']);
    });
  });

  describe('edge cases', () => {
    it('the default locale is one of the default locales', () => {
      expect(DEFAULT_LOCALES).toContain(DEFAULT_LOCALE);
    });
  });
});

/**
 * Reference for the differential below, written from the documented rules (RFC 9110 `qvalue`,
 * RFC 4647 lookup, then the start of a supported tag; `q=0` refuses a range; `*` the default).
 */
function reference(header: string, locales: readonly string[], defaultLocale: string): string {
  const normalize = (tag: string): string => tag.trim().replace(/_/g, '-').toLowerCase();
  const entries = header.split(',').flatMap((part, index) => {
    const [tag = '', ...params] = part.split(';');
    let q: number | undefined = 1;
    for (const param of params) {
      // The value is everything after the first `=` (`q=0.5=3` has the value `0.5=3`).
      const [key = '', ...rest] = param.split('=');
      const value = rest.join('=').trim();
      if (key.trim().toLowerCase() === 'q')
        q = /^(0(\.\d{0,3})?|1(\.0{0,3})?)$/.test(value) ? Number(value) : undefined;
    }
    return normalize(tag) === '' || q === undefined ? [] : [{ tag: normalize(tag), q, index }];
  });
  const refused = entries.filter((e) => e.q === 0 && e.tag !== '*').map((e) => e.tag);
  const allowed = (tag: string): boolean => !refused.some((range) => tag === range || tag.startsWith(`${range}-`));
  const supported = locales.map((locale) => ({ locale, tag: normalize(locale) })).filter((s) => allowed(s.tag));
  const wanted = entries.filter((e) => e.q > 0).sort((a, b) => b.q - a.q || a.index - b.index);
  for (const { tag } of wanted) {
    if (tag === '*') {
      if (allowed(normalize(defaultLocale))) return defaultLocale;
      if (supported[0]) return supported[0].locale;
      continue;
    }
    const parts = tag.split('-');
    for (let length = parts.length; length >= 1; length--) {
      if (length < parts.length && parts[length - 1]?.length === 1) continue;
      const prefix = parts.slice(0, length).join('-');
      if (prefix === '') continue;
      const hit = supported.find((s) => s.tag === prefix) ?? supported.find((s) => s.tag.startsWith(`${prefix}-`));
      if (hit) return hit.locale;
    }
  }
  return defaultLocale;
}

describe('resolveLocale: properties', () => {
  const tag = fc.constantFrom(
    'en',
    'EN',
    'en-US',
    'en_GB',
    'bn',
    'bn-BD',
    'BN-in',
    'fr',
    'zh-Hant-TW',
    'zh-Hans-CN',
    'sr-Latn-RS',
    'de-x-foo',
    '*',
    '',
    ' ',
    'x-klingon',
    'en-',
    '-en',
  );
  const quality = fc.constantFrom(
    '',
    ';q=1',
    ';q=0',
    ';q=0.5',
    ';q=0.9',
    ';q=0.001',
    ';q=abc',
    ';q=',
    ';q=2',
    ';q=-1',
    ';Q=0.3',
    '; q = 0.7',
    ';q=0x1',
    ';q=1e-1',
    ';q=1.000',
    ';q=0.0000',
    ';q=0.5=3',
    ';q==1',
    ';q=1=',
    ';level=1',
  );
  const header = fc
    .array(fc.tuple(tag, quality), { maxLength: 6 })
    .map((entries) => entries.map(([t, q]) => t + q).join(', '));
  const localeLists: fc.Arbitrary<readonly [string, ...string[]]> = fc.constantFrom(
    ['en', 'bn'],
    ['bn', 'en'],
    ['bn-BD', 'en'],
    ['en-GB', 'en-US', 'bn'],
    ['zh-Hans', 'zh-Hant', 'en'],
    ['sr-Cyrl', 'sr-Latn'],
    ['de', 'fr'],
  );

  it('never throws, and returns a supported locale or the default, for any input', () => {
    fc.assert(
      fc.property(fc.oneof(fc.anything(), fc.string(), fc.array(fc.anything())), localeLists, (input, locales) => {
        const locale = resolveLocale(input as string, locales, 'DEFAULT');
        expect(locale === 'DEFAULT' || locales.includes(locale)).toBe(true);
      }),
      runs(300, 40),
    );
  });

  it('agrees with the documented rules (RFC 4647 lookup, RFC 9110 q-values, q=0 refusals)', () => {
    fc.assert(
      fc.property(header, localeLists, (input, locales) => {
        const [defaultLocale] = locales;
        expect(resolveLocale(input, locales, defaultLocale)).toBe(reference(input, locales, defaultLocale));
      }),
      runs(500, 41),
    );
  });
});
