import 'reflect-metadata';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { bn, en, EXCLUSIVE, genericAttribute, PLURAL_PARAMS } from '../../../src/core/messages/catalog.js';
import {
  ArrayOf,
  Bool,
  DateOnly,
  defaultCatalog,
  Dto,
  Email,
  Enum,
  ErrorCode,
  Field,
  Int,
  type IssueDetail,
  Literal,
  Nested,
  Num,
  oneOf,
  Optional,
  QueryArray,
  QueryInt,
  safeParseDto,
  Str,
  TimeZone,
  translateDetails,
  Url,
  z,
} from '../../../src/core/index.js';
import { propertyOptions } from '../../properties/settings.js';

const PLACEHOLDER = /\{(\w+)\}/g;
const codes: string[] = Object.values(ErrorCode);
/** Template keys of the exclusive-bound variants. */
const variants = ['TOO_SMALL', 'TOO_BIG'].map((code) => `${code}${EXCLUSIVE}`);
const keys = [...codes, ...variants];
/** Template keys of the singular variants (`en` only: Bangla counts take no plural). */
const singulars = Object.keys(PLURAL_PARAMS).map((code) => `${code}.one`);
const locales = ['en', 'bn'] as const;
const keysOf = (locale: string): string[] => (locale === 'en' ? [...keys, ...singulars] : keys);
const pairs = locales.flatMap((locale) => keysOf(locale).map((key) => [locale, key] as const));

/** Params each built-in code always carries, so its template can always be filled. */
const PARAMS: Readonly<Record<string, readonly string[]>> = {
  TOO_SHORT: ['min'],
  TOO_LONG: ['max'],
  TOO_FEW: ['min'],
  TOO_MANY: ['max'],
  TOO_SMALL: ['min'],
  TOO_BIG: ['max'],
  INVALID_OPTION: ['options'],
  NOT_MULTIPLE_OF: ['multipleOf'],
  TOO_EARLY: ['min'],
  TOO_LATE: ['max'],
  TOO_MANY_DECIMALS: ['decimals'],
  TOO_DEEP: ['max'],
  TOO_MANY_UNKNOWN_FIELDS: ['max', 'count'],
  TOO_MANY_ISSUES: ['max', 'count'],
};

const allParams = { min: 2, max: 1000, options: ['draft', 'live'], multipleOf: 0.5, decimals: 2, count: 25 };

/** The code a template key is for (`TOO_SMALL.exclusive` → `TOO_SMALL`, `TOO_LONG.one` → `TOO_LONG`). */
const codeOf = (key: string): string => key.replace(/\..*$/, '');

/** The detail a template key renders for: its code, with `inclusive: false` or a count of 1 for a variant. */
function detailOf(key: string, params: Record<string, unknown>, field: string | null = 'f'): IssueDetail {
  const code = codeOf(key);
  if (key.endsWith(EXCLUSIVE)) return { field, code, params: { ...params, inclusive: false } };
  const count = PLURAL_PARAMS[code];
  return { field, code, params: key.endsWith('.one') && count !== undefined ? { ...params, [count]: 1 } : params };
}

function placeholders(template: string): string[] {
  return [...template.matchAll(PLACEHOLDER)].map((match) => match[1] ?? '');
}

/** Every built-in template, rendered with `allParams` for a field without a label. */
const TEXTS: readonly (readonly [locale: string, key: string, text: string])[] = [
  ['en', 'VALIDATION_FAILED', 'Some fields are not valid.'],
  ['en', 'REQUIRED', 'This field is required.'],
  ['en', 'INVALID_TYPE', 'This field has the wrong type.'],
  ['en', 'TOO_SHORT', 'This field must be at least 2 characters.'],
  ['en', 'TOO_LONG', 'This field must be at most 1,000 characters.'],
  ['en', 'TOO_FEW', 'This field must have at least 2 items.'],
  ['en', 'TOO_MANY', 'This field must have at most 1,000 items.'],
  ['en', 'TOO_SMALL', 'This field must be at least 2.'],
  ['en', 'TOO_BIG', 'This field must be at most 1,000.'],
  ['en', 'TOO_SMALL.exclusive', 'This field must be greater than 2.'],
  ['en', 'TOO_BIG.exclusive', 'This field must be less than 1,000.'],
  ['en', 'INVALID_FORMAT', 'This field is not in the correct format.'],
  ['en', 'INVALID_EMAIL', 'This field must be a valid email address.'],
  ['en', 'INVALID_URL', 'This field must be a valid URL.'],
  ['en', 'INVALID_DATE', 'This field must be a valid date.'],
  ['en', 'INVALID_OPTION', 'This field must be draft or live.'],
  ['en', 'NOT_MULTIPLE_OF', 'This field must be a multiple of 0.5.'],
  ['en', 'NOT_UNIQUE', 'This value is a duplicate.'],
  ['en', 'TOO_EARLY', 'This field must be on or after 2.'],
  ['en', 'TOO_LATE', 'This field must be on or before 1,000.'],
  ['en', 'TOO_MANY_DECIMALS', 'This field can have at most 2 decimal places.'],
  ['en', 'INVALID_TIMEZONE', 'This field must be a valid time zone.'],
  ['en', 'INVALID_LOCALE', 'This field must be a valid locale.'],
  ['en', 'UNKNOWN_FIELD', 'This field is not allowed.'],
  ['en', 'TOO_MANY_UNKNOWN_FIELDS', 'Too many fields that are not allowed (25); only the first 1,000 are listed.'],
  ['en', 'TOO_MANY_ISSUES', 'Too many errors (25); only the first 1,000 are listed.'],
  ['en', 'TOO_DEEP', 'This field is nested too deeply (at most 1,000 levels).'],
  ['en', 'INVALID', 'This field is invalid.'],
  ['en', 'TOO_SHORT.one', 'This field must be at least 1 character.'],
  ['en', 'TOO_LONG.one', 'This field must be at most 1 character.'],
  ['en', 'TOO_FEW.one', 'This field must have at least 1 item.'],
  ['en', 'TOO_MANY.one', 'This field must have at most 1 item.'],
  ['en', 'TOO_MANY_DECIMALS.one', 'This field can have at most 1 decimal place.'],
  ['en', 'TOO_DEEP.one', 'This field is nested too deeply (at most 1 level).'],
  ['bn', 'VALIDATION_FAILED', 'কিছু তথ্য সঠিক নয়।'],
  ['bn', 'REQUIRED', 'এই তথ্য দিতে হবে।'],
  ['bn', 'INVALID_TYPE', 'এই তথ্য সঠিক ধরনের নয়।'],
  ['bn', 'TOO_SHORT', 'এই তথ্য কমপক্ষে ২ অক্ষরের হতে হবে।'],
  ['bn', 'TOO_LONG', 'এই তথ্য সর্বোচ্চ ১,০০০ অক্ষরের হতে পারে।'],
  ['bn', 'TOO_FEW', 'এই তথ্য কমপক্ষে ২টি দিতে হবে।'],
  ['bn', 'TOO_MANY', 'এই তথ্য সর্বোচ্চ ১,০০০টি দেওয়া যাবে।'],
  ['bn', 'TOO_SMALL', 'এই তথ্য কমপক্ষে ২ হতে হবে।'],
  ['bn', 'TOO_BIG', 'এই তথ্য সর্বোচ্চ ১,০০০ হতে পারে।'],
  ['bn', 'TOO_SMALL.exclusive', 'এই তথ্য ২-এর বেশি হতে হবে।'],
  ['bn', 'TOO_BIG.exclusive', 'এই তথ্য ১,০০০-এর কম হতে হবে।'],
  ['bn', 'INVALID_FORMAT', 'এই তথ্য সঠিক ফরম্যাটে নেই।'],
  ['bn', 'INVALID_EMAIL', 'এই তথ্য একটি সঠিক ইমেইল ঠিকানা হতে হবে।'],
  ['bn', 'INVALID_URL', 'এই তথ্য একটি সঠিক লিংক (URL) হতে হবে।'],
  ['bn', 'INVALID_DATE', 'এই তথ্য একটি সঠিক তারিখ হতে হবে।'],
  ['bn', 'INVALID_OPTION', 'এই তথ্য draft বা live হতে হবে।'],
  ['bn', 'NOT_MULTIPLE_OF', 'এই তথ্য ০.৫-এর গুণিতক হতে হবে।'],
  ['bn', 'NOT_UNIQUE', 'এই মান একাধিকবার দেওয়া হয়েছে।'],
  ['bn', 'TOO_EARLY', 'এই তথ্য ২ বা তার পরের হতে হবে।'],
  ['bn', 'TOO_LATE', 'এই তথ্য ১,০০০ বা তার আগের হতে হবে।'],
  ['bn', 'TOO_MANY_DECIMALS', 'এই তথ্য দশমিকের পর সর্বোচ্চ ২টি অঙ্কের হতে পারে।'],
  ['bn', 'INVALID_TIMEZONE', 'এই তথ্য একটি সঠিক টাইম জোন হতে হবে।'],
  ['bn', 'INVALID_LOCALE', 'এই তথ্য একটি সঠিক ভাষা-কোড হতে হবে।'],
  ['bn', 'UNKNOWN_FIELD', 'এই তথ্য এখানে দেওয়া যাবে না।'],
  ['bn', 'TOO_MANY_UNKNOWN_FIELDS', 'অনুমোদিত নয় এমন তথ্য অনেক বেশি (২৫টি); শুধু প্রথম ১,০০০টি দেখানো হলো।'],
  ['bn', 'TOO_MANY_ISSUES', 'ভুল অনেক বেশি (২৫টি); শুধু প্রথম ১,০০০টি দেখানো হলো।'],
  ['bn', 'TOO_DEEP', 'এই তথ্য সর্বোচ্চ ১,০০০ স্তর পর্যন্ত ভেতরে থাকতে পারে।'],
  ['bn', 'INVALID', 'এই তথ্য সঠিক নয়।'],
];

describe('catalog', () => {
  describe('accepts', () => {
    it('defaultCatalog is exactly the en and bn catalogs', () => {
      expect(defaultCatalog).toEqual({ en, bn });
      expect(defaultCatalog.en).toBe(en);
      expect(defaultCatalog.bn).toBe(bn);
    });

    it.each(TEXTS)('%s.%s renders exactly %j', (locale, key, text) => {
      expect(translateDetails([detailOf(key, allParams)], locale)[0]?.message).toBe(text);
    });

    it('the text table covers every template of both locales', () => {
      expect(TEXTS.map(([locale, key]) => `${locale}.${key}`).sort()).toEqual(
        pairs.map(([locale, key]) => `${locale}.${key}`).sort(),
      );
    });

    it.each(pairs)('%s has a non-empty template for %s', (locale, key) => {
      expect(defaultCatalog[locale]?.[key]).toMatch(/\S/);
    });

    it.each(locales)('%s has templates for the ErrorCode codes and its variants only', (locale) => {
      expect(Object.keys(defaultCatalog[locale] ?? {}).sort()).toEqual(keysOf(locale).sort());
    });

    it.each(Object.entries(PLURAL_PARAMS))('%s counts with {%s}, which its template uses', (code, param) => {
      expect(placeholders(en[code] ?? '')).toContain(param);
      expect(placeholders(en[`${code}.one`] ?? '')).toContain(param);
    });

    it.each(locales)('%s has a generic attribute label', (locale) => {
      expect(genericAttribute[locale]).toMatch(/\S/);
    });

    it.each(pairs)('%s.%s uses only {attribute} and the params its code always has', (locale, key) => {
      const allowed = ['attribute', ...(PARAMS[codeOf(key)] ?? [])];
      for (const name of placeholders(defaultCatalog[locale]?.[key] ?? '')) expect(allowed).toContain(name);
    });
  });

  describe('rejects: no template outside the built-in codes', () => {
    it.each(['SALARY_RANGE', 'INVALID_PHONE', 'constructor', '__proto__', 'toString', 'TOO_BIG.inclusive', ''])(
      '%j has no template in either locale',
      (key) => {
        for (const locale of locales) expect(Object.hasOwn(defaultCatalog[locale] ?? {}, key)).toBe(false);
      },
    );

    it.each(['fr', 'EN', 'en-US', '__proto__'])('the default catalog has no locale %j', (locale) => {
      expect(Object.hasOwn(defaultCatalog, locale)).toBe(false);
    });

    it.each(['SALARY_RANGE', 'constructor'])('a detail with code %j gets no built-in message', (code) => {
      const [detail] = translateDetails([{ field: 'f', code }], 'en');
      expect(detail).toStrictEqual({ field: 'f', code });
    });
  });

  describe('edge cases', () => {
    it.each(pairs)('%s.%s renders fully with only the params its code always has', (locale, key) => {
      const params = Object.fromEntries((PARAMS[codeOf(key)] ?? []).map((name) => [name, allParams[name as 'min']]));
      const [detail] = translateDetails([detailOf(key, params)], locale);
      expect(detail?.message).toEqual(expect.any(String));
      expect(detail?.message).not.toMatch(PLACEHOLDER);
    });

    it.each(pairs)('%s.%s renders with a field label', (locale, key) => {
      const [detail] = translateDetails([detailOf(key, allParams)], locale, {
        attributes: { [locale]: { f: 'LABEL' } },
      });
      const template = defaultCatalog[locale]?.[key] ?? '';
      expect(detail?.message?.includes('LABEL')).toBe(template.includes('{attribute}'));
    });

    it.each(locales)('%s: TOO_MANY_UNKNOWN_FIELDS reads well for its root detail (field null)', (locale) => {
      const [detail] = translateDetails([detailOf('TOO_MANY_UNKNOWN_FIELDS', { max: 20, count: 45 }, null)], locale);
      expect(detail?.message).toBe(
        locale === 'en'
          ? 'Too many fields that are not allowed (45); only the first 20 are listed.'
          : 'অনুমোদিত নয় এমন তথ্য অনেক বেশি (৪৫টি); শুধু প্রথম ২০টি দেখানো হলো।',
      );
    });

    it.each(locales)('%s: TOO_MANY_ISSUES reads well for its root detail (field null)', (locale) => {
      const [detail] = translateDetails([detailOf('TOO_MANY_ISSUES', { max: 100, count: 250 }, null)], locale);
      expect(detail?.message).toBe(
        locale === 'en'
          ? 'Too many errors (250); only the first 100 are listed.'
          : 'ভুল অনেক বেশি (২৫০টি); শুধু প্রথম ১০০টি দেখানো হলো।',
      );
    });

    it.each(locales)('%s: the generic label fills {attribute}', (locale) => {
      const [detail] = translateDetails([{ field: 'f', code: 'REQUIRED' }], locale);
      expect(detail?.message?.startsWith(genericAttribute[locale] ?? '?')).toBe(true);
    });

    it('bn templates are in Bangla script', () => {
      for (const key of keys) expect(bn[key]).toMatch(/[ঀ-৿]/);
    });

    it.each<[string, number, string]>([
      ['TOO_LONG', 1, 'This field must be at most 1 character.'],
      ['TOO_LONG', 0, 'This field must be at most 0 characters.'],
      ['TOO_LONG', 2, 'This field must be at most 2 characters.'],
      ['TOO_LONG', 1.5, 'This field must be at most 1.5 characters.'],
      ['TOO_FEW', 1, 'This field must have at least 1 item.'],
      ['TOO_DEEP', 1, 'This field is nested too deeply (at most 1 level).'],
    ])('en %s with a count of %s agrees in number', (code, count, text) => {
      const param = PLURAL_PARAMS[code] ?? '';
      expect(translateDetails([{ field: 'f', code, params: { [param]: count } }], 'en')[0]?.message).toBe(text);
    });

    it.each([0, 1, 2])('bn has no plural: TOO_FEW with %s uses the one template', (count) => {
      const [detail] = translateDetails([{ field: 'f', code: 'TOO_FEW', params: { min: count } }], 'bn');
      expect(detail?.message).toBe(`এই তথ্য কমপক্ষে ${new Intl.NumberFormat('bn').format(count)}টি দিতে হবে।`);
    });

    it('every bn template that names the field in en names it in bn too', () => {
      for (const key of keys) expect(bn[key]?.includes('{attribute}')).toBe(en[key]?.includes('{attribute}'));
    });
  });
});

@Dto('Catalog_Address')
class Catalog_Address {
  @Str({ min: 2, max: 5 }) city!: string;
  @Int({ min: 1, max: 9, multipleOf: 2 }) zip!: number;
}

@Dto('Catalog_A')
class Catalog_A {
  @Literal('a') kind!: 'a';
  @Str({ max: 1 }) a!: string;
}

@Dto('Catalog_B')
class Catalog_B {
  @Enum(['b', 'c']) kind!: 'b' | 'c';
  @Num({ min: 0, max: 5, decimals: 1 }) b!: number;
}

/** A DTO with one field of each common kind, so the generated inputs hit most codes. */
@Dto('Catalog_Kitchen')
class Catalog_Kitchen {
  @Str({ min: 1, max: 1 }) s!: string;
  @Optional() @Int({ min: 1, max: 9, multipleOf: 2 }) i?: number | null;
  @Optional() @Num({ min: 0, max: 5, decimals: 1 }) n?: number | null;
  @Optional() @Email() e?: string | null;
  @Optional() @Url() u?: string | null;
  @Optional() @DateOnly({ min: '0001-01-01', max: '2030-12-31' }) d?: string | null;
  @Optional() @TimeZone() tz?: string | null;
  @Optional() @Enum(['x', 'y']) en?: 'x' | 'y' | null;
  @Optional() @Bool() b?: boolean | null;
  @Optional() @QueryArray(QueryInt({ min: 0 }), { max: 1 }) qa?: number[] | null;
  @Optional() @ArrayOf(Str({ max: 1 }), { min: 1, max: 1, unique: true }) tags?: string[] | null;
  @Optional() @Nested(() => Catalog_Address) addr?: Catalog_Address | null;
  @Optional() @Field(oneOf('kind', [Catalog_A, Catalog_B])) one?: Catalog_A | Catalog_B | null;
  @Optional() @Field(z.record(z.string().max(1), z.int().positive())) rec?: Record<string, number> | null;
  @Optional() @Field(z.number().gt(0).lt(10)) gl?: number | null;
}

describe('catalog: properties', () => {
  const nearMiss = fc.oneof(
    fc.constantFrom('', ' ', 'a', 'ab', '1', '-1', '1.55', 'x', 'true', '0000-01-01', '2031-01-01', '2024-02-30'),
    fc.constantFrom('Mars/Phobos', 'not-mail', 'ftp:/', '1,2', '1,x', 'üñí', '\u0000', '__proto__'),
    fc.constantFrom(0, 1, 2, 3, 10, -1, 0.5, 1.25, 1e21, -0, 5.55),
    fc.constantFrom(null, true, [], {}, ['a', 'a'], ['ab', 'cd'], { kind: 'a', a: 'ab' }, { kind: 'b', b: 9.99 }),
    fc.constantFrom({ kind: 'z' }, { city: 'x', zip: 3 }, { ab: 1, a: -1 }, { a: 1.5 }),
    fc.anything({ maxDepth: 2 }),
  );
  const keys = ['s', 'i', 'n', 'e', 'u', 'd', 'tz', 'en', 'b', 'qa', 'tags', 'addr', 'one', 'rec', 'gl'];
  const input = fc
    .tuple(
      fc.dictionary(fc.constantFrom(...keys), nearMiss, { maxKeys: keys.length }),
      fc.dictionary(fc.string({ maxLength: 8 }), fc.anything({ maxDepth: 1 }), { maxKeys: 30 }),
    )
    .map(([known, unknown]) => ({ ...unknown, ...known }));
  const { numRuns, seed } = propertyOptions(200, 60);

  it.each(locales)('every detail a DTO reports has a full %s message', (locale) => {
    fc.assert(
      fc.property(input, (value) => {
        const result = safeParseDto(Catalog_Kitchen, value, { errors: 'all' });
        if (result.success) return;
        for (const detail of translateDetails(result.details, locale, { defaultLocale: locale })) {
          expect(detail.message, JSON.stringify(detail)).toEqual(expect.any(String));
          expect(detail.message).not.toMatch(/\{\w+\}/);
        }
      }),
      { numRuns, seed },
    );
  });
});
