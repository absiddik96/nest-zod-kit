import 'reflect-metadata';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  ArrayOf,
  Check,
  Dto,
  ErrorCode,
  Field,
  type IssueDetail,
  type MessagesOptions,
  missingMessages,
  safeParseDto,
  Str,
  summaryMessage,
  translateDetails,
  z,
} from '../../../src/core/index.js';
import { propertyOptions } from '../../properties/settings.js';

function runs(defaultRuns: number, offset: number): { numRuns?: number; seed?: number } {
  const { numRuns, seed } = propertyOptions(defaultRuns, offset);
  return { numRuns, seed };
}

const codes = Object.values(ErrorCode);

/** The message of one detail. */
function one(detail: IssueDetail, locale: string, options?: MessagesOptions): string | undefined {
  return translateDetails([detail], locale, options)[0]?.message;
}

@Dto('Msg_Profile')
@Check((p: Msg_Profile) => p.name !== 'root', {
  error: 'MSG_ROOT_NAME',
  message: { en: 'Pick another name.', bn: 'অন্য নাম দিন।' },
})
class Msg_Profile {
  @Str({
    max: 5,
    error: 'MSG_X_CODE',
    message: { bn: '{attribute} খুব বড়, সর্বোচ্চ {max}', en: '{attribute} is way too long, max {max}' },
  })
  name!: string;
  @Str({ max: 5, error: 'MSG_ONE_LANG', message: 'Same text everywhere' }) nick!: string;
  @Str({ max: 5, error: 'MSG_BN_ONLY', message: { bn: 'শুধু বাংলা' } }) bio!: string;
  @Str({ max: 5, error: 'MSG_NEEDS_PARAM', message: 'Needs {nope}' }) note!: string;
  @ArrayOf(Str({ max: 3 }), { max: 2 }) tags!: string[];
  @Field(z.enum(['draft', 'live'])) status!: 'draft' | 'live';
}

const valid = { name: 'ab', nick: 'ab', bio: 'ab', note: 'ab', tags: [], status: 'draft' };

function details(input: unknown): readonly IssueDetail[] {
  const result = safeParseDto(Msg_Profile, input, { errors: 'all' });
  if (result.success) throw new Error('expected failure');
  return result.details;
}

describe('translateDetails', () => {
  describe('accepts', () => {
    it.each<[IssueDetail, string, string]>([
      [{ field: 'name', code: 'REQUIRED' }, 'en', 'This field is required.'],
      [{ field: 'name', code: 'REQUIRED' }, 'bn', 'এই তথ্য দিতে হবে।'],
      [{ field: null, code: 'INVALID' }, 'en', 'This field is invalid.'],
      [{ field: 'f', code: 'TOO_LONG', params: { max: 300 } }, 'bn', 'এই তথ্য সর্বোচ্চ ৩০০ অক্ষরের হতে পারে।'],
      [{ field: 'f', code: 'TOO_BIG', params: { max: 100000 } }, 'bn', 'এই তথ্য সর্বোচ্চ ১,০০,০০০ হতে পারে।'],
      [{ field: 'f', code: 'TOO_BIG', params: { max: 100000 } }, 'en', 'This field must be at most 100,000.'],
      [{ field: 'f', code: 'NOT_MULTIPLE_OF', params: { multipleOf: 0.5 } }, 'bn', 'এই তথ্য ০.৫-এর গুণিতক হতে হবে।'],
      [
        { field: 'f', code: 'TOO_MANY_DECIMALS', params: { decimals: 2 } },
        'bn',
        'এই তথ্য দশমিকের পর সর্বোচ্চ ২টি অঙ্কের হতে পারে।',
      ],
      [
        { field: 'status', code: 'INVALID_OPTION', params: { options: ['draft', 'live', 'archived'] } },
        'en',
        'This field must be draft, live, or archived.',
      ],
      [
        { field: 'status', code: 'INVALID_OPTION', params: { options: ['draft', 'live', 'archived'] } },
        'bn',
        'এই তথ্য draft, live, বা archived হতে হবে।',
      ],
      [
        { field: 'f', code: 'TOO_EARLY', params: { min: '2024-01-31' } },
        'en',
        'This field must be on or after Jan 31, 2024.',
      ],
      [
        { field: 'f', code: 'TOO_LATE', params: { max: '2024-01-31T00:00:00.000Z' } },
        'en',
        'This field must be on or before Jan 31, 2024, 12:00:00 AM UTC.',
      ],
      [
        { field: 'f', code: 'TOO_LATE', params: { max: '2024-01-31T10:30:00Z' } },
        'en',
        'This field must be on or before Jan 31, 2024, 10:30:00 AM UTC.',
      ],
      [
        { field: 'f', code: 'TOO_EARLY', params: { min: '2024-01-31T16:30:00+06:00' } },
        'bn',
        'এই তথ্য ৩১ জানু, ২০২৪, ১০:৩০:০০ AM UTC বা তার পরের হতে হবে।',
      ],
      [{ field: 'f', code: 'INVALID_OPTION', params: { options: [1000, 2] } }, 'bn', 'এই তথ্য ১০০০ বা ২ হতে হবে।'],
      [
        { field: 'f', code: 'INVALID_OPTION', params: { options: ['2024-01-31', '2024-01-31T00:00:00Z'] } },
        'en',
        'This field must be 2024-01-31 or 2024-01-31T00:00:00Z.',
      ],
      [
        { field: 'f', code: 'TOO_LATE', params: { max: '2024-02-31' } },
        'en',
        'This field must be on or before 2024-02-31.',
      ],
    ])('%j in %s → %s', (detail, locale, expected) => {
      expect(one(detail, locale)).toBe(expected);
    });

    it('keeps field, code and params, and does not mutate the input', () => {
      const input: IssueDetail[] = [{ field: 'a.0', code: 'TOO_FEW', params: { min: 2 } }];
      expect(translateDetails(input, 'en')).toEqual([
        { field: 'a.0', code: 'TOO_FEW', params: { min: 2 }, message: 'This field must have at least 2 items.' },
      ]);
      expect(input[0]).not.toHaveProperty('message');
    });

    it('replaces a message the detail already has', () => {
      expect(translateDetails([{ field: 'f', code: 'REQUIRED', message: 'old' }], 'en')).toEqual([
        { field: 'f', code: 'REQUIRED', message: 'This field is required.' },
      ]);
    });

    it('translates every detail of a list, in order', () => {
      expect(translateDetails([], 'en')).toEqual([]);
      expect(
        translateDetails(
          [
            { field: 'a', code: 'REQUIRED' },
            { field: 'b', code: 'NOBODY_KNOWS' },
            { field: 'c', code: 'INVALID' },
          ],
          'en',
        ).map((d) => d.message),
      ).toEqual(['This field is required.', undefined, 'This field is invalid.']);
    });

    it('fills any param of a custom template, lists joined with "and"', () => {
      const options: MessagesOptions = {
        catalog: { en: { MSG_LIST: 'Both {names}', MSG_TWO: '{a} then {a} then {b}' } },
      };
      expect(one({ field: 'f', code: 'MSG_LIST', params: { names: [1, 2] } }, 'en', options)).toBe('Both 1 and 2');
      expect(one({ field: 'f', code: 'MSG_TWO', params: { a: 'x', b: true } }, 'en', options)).toBe(
        'x then x then true',
      );
    });

    it('a template without placeholders needs no params', () => {
      expect(one({ field: null, code: 'NOT_UNIQUE' }, 'en')).toBe('This value is a duplicate.');
    });
  });

  describe('exclusive bounds', () => {
    it.each<[IssueDetail, string, string]>([
      [
        { field: 'f', code: 'TOO_SMALL', params: { min: 0, inclusive: false } },
        'en',
        'This field must be greater than 0.',
      ],
      [
        { field: 'f', code: 'TOO_BIG', params: { max: 1000, inclusive: false } },
        'en',
        'This field must be less than 1,000.',
      ],
      [{ field: 'f', code: 'TOO_SMALL', params: { min: 0, inclusive: false } }, 'bn', 'এই তথ্য ০-এর বেশি হতে হবে।'],
      [{ field: 'f', code: 'TOO_BIG', params: { max: 1000, inclusive: false } }, 'bn', 'এই তথ্য ১,০০০-এর কম হতে হবে।'],
      [{ field: 'f', code: 'TOO_SMALL', params: { min: 0, inclusive: true } }, 'en', 'This field must be at least 0.'],
      [{ field: 'f', code: 'TOO_SMALL', params: { min: 0 } }, 'en', 'This field must be at least 0.'],
      [
        { field: 'f', code: 'TOO_SMALL', params: { min: 0, inclusive: 'false' } },
        'en',
        'This field must be at least 0.',
      ],
    ])('%j in %s → %s', (detail, locale, expected) => {
      expect(one(detail, locale)).toBe(expected);
    });

    it('options.catalog can replace the variant under <CODE>.exclusive', () => {
      const options: MessagesOptions = { catalog: { en: { 'TOO_SMALL.exclusive': '{attribute} must exceed {min}' } } };
      expect(one({ field: 'f', code: 'TOO_SMALL', params: { min: 1, inclusive: false } }, 'en', options)).toBe(
        'This field must exceed 1',
      );
    });

    it('the built-in variant beats a catalog template for the plain code ("at least" would be wrong)', () => {
      const options: MessagesOptions = { catalog: { en: { TOO_SMALL: '{attribute} ≥ {min}' } } };
      expect(one({ field: 'f', code: 'TOO_SMALL', params: { min: 1, inclusive: false } }, 'en', options)).toBe(
        'This field must be greater than 1.',
      );
      expect(one({ field: 'f', code: 'TOO_SMALL', params: { min: 1 } }, 'en', options)).toBe('This field ≥ 1');
    });

    it('a locale with no variant uses its template for the plain code', () => {
      const options: MessagesOptions = {
        catalog: { fr: { TOO_SMALL: '{attribute} : au moins {min}' } },
        attributes: { fr: { '*': 'Ce champ' } },
      };
      expect(one({ field: 'f', code: 'TOO_SMALL', params: { min: 1, inclusive: false } }, 'fr', options)).toBe(
        'Ce champ : au moins 1',
      );
    });

    it('a decorator message for a custom code is used as it is', () => {
      expect(one({ field: 'nick', code: 'MSG_ONE_LANG', params: { min: 1, inclusive: false } }, 'en')).toBe(
        'Same text everywhere',
      );
    });
  });

  describe('rejects', () => {
    it.each<[string, IssueDetail]>([
      ['an unknown code', { field: 'f', code: 'NOBODY_KNOWS', params: { a: 1 } }],
      ['a code that is an Object.prototype key', { field: 'x', code: 'constructor' }],
      ['a code that is __proto__', { field: 'x', code: '__proto__' }],
      ['a template whose param is missing', { field: 'f', code: 'TOO_LONG' }],
      ['a template whose param is null', { field: 'f', code: 'TOO_LONG', params: { max: null } }],
      ['a param inherited from Object.prototype', { field: 'f', code: 'TOO_LONG', params: Object.create({ max: 1 }) }],
    ])('leaves message out for %s', (_, detail) => {
      expect(translateDetails([detail], 'bn')).toEqual([detail]);
    });

    it('a template that needs a param the detail lacks is skipped for the next one', () => {
      const options: MessagesOptions = { catalog: { en: { TOO_LONG: 'Too long by {over}' } } };
      expect(one({ field: 'f', code: 'TOO_LONG', params: { max: 3 } }, 'en', options)).toBe(
        'This field must be at most 3 characters.',
      );
      expect(one({ field: 'f', code: 'TOO_LONG', params: { max: 3, over: 2 } }, 'en', options)).toBe('Too long by 2');
    });
  });

  describe('attributes', () => {
    const options: MessagesOptions = {
      attributes: {
        bn: { title: 'পদবি', bullets: 'বুলেট', 'salary.max': 'সর্বোচ্চ বেতন', max: 'সর্বোচ্চ' },
        en: { title: 'Job title' },
      },
    };

    it.each<[string, string, string]>([
      ['experience.2.title', 'bn', 'পদবি দিতে হবে।'],
      ['experience.2.title', 'en', 'Job title is required.'],
      ['salary.max', 'bn', 'সর্বোচ্চ বেতন দিতে হবে।'],
      ['limits.max', 'bn', 'সর্বোচ্চ দিতে হবে।'],
      ['experience.2.bullets.4', 'bn', 'বুলেট দিতে হবে।'],
      ['title', 'en', 'Job title is required.'],
      ['0.1', 'bn', 'এই তথ্য দিতে হবে।'],
      ['other', 'en', 'This field is required.'],
      ['title.other', 'en', 'This field is required.'],
      // A key that is not plain is written in brackets (see fieldPath); it has no label of its own.
      ['meta["a.title"]', 'en', 'This field is required.'],
      ['title["x"]', 'en', 'This field is required.'],
      ['meta["x"].title', 'en', 'Job title is required.'],
      ['meta["x"].title.0', 'en', 'Job title is required.'],
      ['a\\u000atitle', 'en', 'This field is required.'],
      // A cut path names no field.
      ['experience.…', 'en', 'This field is required.'],
    ])('%s in %s → %s', (field, locale, expected) => {
      expect(one({ field, code: 'REQUIRED' }, locale, options)).toBe(expected);
    });

    it("'*' replaces the generic label, also for root errors", () => {
      const starred: MessagesOptions = { attributes: { en: { '*': 'This value' } } };
      expect(one({ field: 'x', code: 'REQUIRED' }, 'en', starred)).toBe('This value is required.');
      expect(one({ field: null, code: 'INVALID' }, 'en', starred)).toBe('This value is invalid.');
      expect(one({ field: 'x', code: 'REQUIRED' }, 'bn', starred)).toBe('এই তথ্য দিতে হবে।');
    });

    it('a label is used in the locale it is given for only', () => {
      expect(one({ field: 'title', code: 'REQUIRED' }, 'en', { attributes: { bn: { title: 'পদবি' } } })).toBe(
        'This field is required.',
      );
    });

    it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])('ignores the inherited key %s', (field) => {
      expect(one({ field, code: 'REQUIRED' }, 'en', { attributes: { en: {} } })).toBe('This field is required.');
    });

    it('ignores labels and catalogs that are not objects or not strings (plain JavaScript config)', () => {
      const broken = {
        attributes: { en: 'oops', bn: null },
        catalog: { en: { REQUIRED: 42 }, bn: 'oops' },
      } as unknown as MessagesOptions;
      expect(one({ field: 'f', code: 'REQUIRED' }, 'en', broken)).toBe('This field is required.');
      expect(one({ field: 'f', code: 'REQUIRED' }, 'bn', broken)).toBe('এই তথ্য দিতে হবে।');
      expect(one({ field: 'f', code: 'REQUIRED' }, 'en', { attributes: { en: { f: 7 } } } as never)).toBe(
        'This field is required.',
      );
    });

    it('ignores params that are not an object', () => {
      const detail = { field: 'f', code: 'TOO_LONG', params: 'max' } as unknown as IssueDetail;
      expect(translateDetails([detail], 'en')).toEqual([detail]);
    });
  });

  describe('lookup order', () => {
    it.each(['en', 'en-US', 'EN'])(
      'your own template for a count code also covers a count of 1 (%s): it beats the built-in plural variant',
      (locale) => {
        const options: MessagesOptions = { catalog: { en: { TOO_FEW: 'Pick at least {min} for {attribute}.' } } };
        for (const min of [1, 2]) {
          expect(one({ field: 'f', code: 'TOO_FEW', params: { min } }, locale, options)).toBe(
            `Pick at least ${String(min)} for This field.`,
          );
        }
      },
    );

    it('your own plural variant beats your own template for the code', () => {
      const options: MessagesOptions = {
        catalog: { en: { TOO_LONG: 'Max {max} chars.', 'TOO_LONG.one': 'One char.' } },
      };
      expect(one({ field: 'f', code: 'TOO_LONG', params: { max: 1 } }, 'en', options)).toBe('One char.');
      expect(one({ field: 'f', code: 'TOO_LONG', params: { max: 2 } }, 'en', options)).toBe('Max 2 chars.');
    });

    it('an exclusive variant still comes first in both catalogs: the meaning must stay right', () => {
      const options: MessagesOptions = { catalog: { en: { TOO_SMALL: 'Use at least {min}.' } } };
      const detail: IssueDetail = { field: 'f', code: 'TOO_SMALL', params: { min: 0, inclusive: false } };
      expect(one(detail, 'en', options)).toBe('This field must be greater than 0.');
    });

    it.each<[string, MessagesOptions, string]>([
      ['BN', {}, 'এই তথ্য দিতে হবে।'],
      ['bn_bd', {}, 'এই তথ্য দিতে হবে।'],
      ['bn', { catalog: { BN: { REQUIRED: '{attribute} চাই।' } } }, 'এই তথ্য চাই।'],
      ['bn-bd', { catalog: { 'bn-BD': { REQUIRED: '{attribute} চাই।' } } }, 'এই তথ্য চাই।'],
      ['BN', { attributes: { Bn: { f: 'নাম' } } }, 'নাম দিতে হবে।'],
      ['EN', { attributes: { en: { '*': 'It' } } }, 'It is required.'],
    ])('locale keys match case-insensitively: %s with %j', (locale, options, expected) => {
      expect(one({ field: 'f', code: 'REQUIRED' }, locale, options)).toBe(expected);
    });

    it('an exact own key wins over a key that only matches case-insensitively', () => {
      const options: MessagesOptions = { catalog: { EN: { MSG_CASE: 'upper' }, en: { MSG_CASE: 'exact' } } };
      expect(one({ field: 'f', code: 'MSG_CASE' }, 'en', options)).toBe('exact');
    });

    it('options.catalog[locale] beats defaultCatalog[locale]', () => {
      const options: MessagesOptions = { catalog: { bn: { REQUIRED: 'অনুগ্রহ করে {attribute} দিন।' } } };
      expect(one({ field: 'f', code: 'REQUIRED' }, 'bn', options)).toBe('অনুগ্রহ করে এই তথ্য দিন।');
      expect(one({ field: 'f', code: 'REQUIRED' }, 'en', options)).toBe('This field is required.');
    });

    it('falls back to the default locale chain, with that locale’s labels', () => {
      const options: MessagesOptions = {
        defaultLocale: 'en',
        catalog: { en: { MSG_EN_ONLY: '{attribute} only in English' } },
        attributes: { en: { f: 'Eff' }, bn: { f: 'এফ' } },
      };
      expect(one({ field: 'f', code: 'MSG_EN_ONLY' }, 'bn', options)).toBe('Eff only in English');
    });

    it.each<[string, MessagesOptions, string]>([
      ['fr', {}, 'This field is required.'],
      ['fr', { defaultLocale: 'bn' }, 'এই তথ্য দিতে হবে।'],
      ['EN', {}, 'This field is required.'],
      ['', {}, 'This field is required.'],
    ])('the locale %j, not in the catalog, falls back to defaultLocale', (locale, options, expected) => {
      expect(one({ field: 'f', code: 'REQUIRED' }, locale, options)).toBe(expected);
    });

    it.each<[string, MessagesOptions, string]>([
      // A regional locale uses its language's catalog before the default locale (bn-BD → bn).
      ['bn-BD', {}, 'এই তথ্য সর্বোচ্চ ১২০ অক্ষরের হতে পারে।'],
      ['bn_BD', {}, 'এই তথ্য সর্বোচ্চ ১২০ অক্ষরের হতে পারে।'],
      ['en-US', { defaultLocale: 'bn' }, 'This field must be at most 120 characters.'],
      ['bn-BD', { attributes: { bn: { f: 'নাম' } } }, 'নাম সর্বোচ্চ ১২০ অক্ষরের হতে পারে।'],
      ['bn-BD', { attributes: { 'bn-BD': { f: 'নামটি' }, bn: { f: 'নাম' } } }, 'নামটি সর্বোচ্চ ১২০ অক্ষরের হতে পারে।'],
      ['bn-BD', { attributes: { bn: { '*': 'ঘর' } } }, 'ঘর সর্বোচ্চ ১২০ অক্ষরের হতে পারে।'],
      ['bn-BD', { catalog: { 'bn-BD': { TOO_LONG: '{attribute}: {max}' } } }, 'এই তথ্য: ১২০'],
      ['bn-BD', { catalog: { bn: { TOO_LONG: '{attribute}: {max}' } } }, 'এই তথ্য: ১২০'],
      // The default locale's prefixes too.
      ['fr', { defaultLocale: 'bn-BD' }, 'এই তথ্য সর্বোচ্চ ১২০ অক্ষরের হতে পারে।'],
    ])('the locale %j with %j → %s', (locale, options, expected) => {
      expect(one({ field: 'f', code: 'TOO_LONG', params: { max: 120 } }, locale, options)).toBe(expected);
    });

    it('a regional template is formatted in its own locale', () => {
      const options: MessagesOptions = { catalog: { 'en-IN': { TOO_BIG: 'max {max}' } } };
      expect(one({ field: 'f', code: 'TOO_BIG', params: { max: 1_000_000 } }, 'en-IN', options)).toBe('max 10,00,000');
    });

    it('a default locale without the code leaves message out', () => {
      expect(one({ field: 'f', code: 'REQUIRED' }, 'xx', { defaultLocale: 'yy' })).toBeUndefined();
    });

    it('a new locale through options; without a generic label its {attribute} templates fall back', () => {
      const options: MessagesOptions = {
        locales: ['en', 'bn', 'hi'],
        catalog: { hi: { REQUIRED: '{attribute} आवश्यक है।', INVALID: 'अमान्य' } },
        attributes: { hi: { name: 'नाम' } },
      };
      expect(one({ field: 'name', code: 'REQUIRED' }, 'hi', options)).toBe('नाम आवश्यक है।');
      expect(one({ field: 'other', code: 'REQUIRED' }, 'hi', options)).toBe('This field is required.');
      expect(one({ field: 'other', code: 'INVALID' }, 'hi', options)).toBe('अमान्य');
      expect(
        one({ field: 'other', code: 'REQUIRED' }, 'hi', { ...options, attributes: { hi: { '*': 'यह फ़ील्ड' } } }),
      ).toBe('यह फ़ील्ड आवश्यक है।');
    });

    it('a new locale with a generic label never mixes in English (AUDIT5-errors F1)', () => {
      const options: MessagesOptions = {
        locales: ['fr', 'en'],
        catalog: { fr: { REQUIRED: '{attribute} est obligatoire.' } },
        attributes: { fr: { '*': 'Ce champ', email: 'E-mail' } },
      };
      const fields = [
        { field: 'email', code: 'REQUIRED' },
        { field: 'name', code: 'REQUIRED' },
      ];
      expect(translateDetails(fields, 'fr', options).map((detail) => detail.message)).toEqual([
        'E-mail est obligatoire.',
        'Ce champ est obligatoire.',
      ]);
      expect(translateDetails(fields, 'fr-CA', options).map((detail) => detail.message)).toEqual([
        'E-mail est obligatoire.',
        'Ce champ est obligatoire.',
      ]);
    });

    it('a locale tag Intl rejects still renders (values unformatted)', () => {
      const options: MessagesOptions = { catalog: { 'x-bad!': { TOO_LONG: 'max {max} of {options}' } } };
      expect(one({ field: 'f', code: 'TOO_LONG', params: { max: 1000, options: ['a', 'b'] } }, 'x-bad!', options)).toBe(
        'max 1000 of a, b',
      );
    });

    it.each<[string, unknown]>([
      ['a null-prototype object', Object.create(null)],
      [
        'an object whose toString throws',
        {
          toString: () => {
            throw new Error('no');
          },
        },
      ],
      ['a list holding a null-prototype object', [Object.create(null)]],
    ])('%s as a param leaves the template unfilled, never throws (AUDIT5-errors F10)', (_title, value) => {
      const options: MessagesOptions = { catalog: { en: { MSG_ODD: 'got {odd}' } } };
      const detail: IssueDetail = { field: 'f', code: 'MSG_ODD', params: { odd: value } };
      expect(translateDetails([detail], 'en', options)).toEqual([detail]);
    });

    it('a sparse list param writes its holes as empty text (AUDIT5-errors F10)', () => {
      // eslint-disable-next-line no-sparse-arrays -- the hole is what is tested
      const options = [1, , 3];
      expect(one({ field: 'f', code: 'INVALID_OPTION', params: { options } }, 'en')).toBe(
        'This field must be 1, , or 3.',
      );
    });

    it('an invalid Date param does not throw', () => {
      const options: MessagesOptions = { catalog: { en: { MSG_AT: 'at {at}' } } };
      expect(one({ field: 'f', code: 'MSG_AT', params: { at: new Date(Number.NaN) } }, 'en', options)).toBe(
        'at Invalid Date',
      );
    });
  });

  describe('decorator-registered messages', () => {
    it('are used first, per locale, with placeholders filled', () => {
      expect(details({ ...valid, name: 'abcdefgh' })).toEqual([
        { field: 'name', code: 'MSG_X_CODE', params: { max: 5 } },
      ]);
      const detail: IssueDetail = { field: 'name', code: 'MSG_X_CODE', params: { max: 5 } };
      const attributes = { bn: { name: 'নাম' }, en: { name: 'Name' } };
      expect(one(detail, 'bn', { attributes })).toBe('নাম খুব বড়, সর্বোচ্চ ৫');
      expect(one(detail, 'en', { attributes })).toBe('Name is way too long, max 5');
    });

    it('beat options.catalog for the same code', () => {
      const options: MessagesOptions = { catalog: { bn: { MSG_X_CODE: 'ক্যাটালগ' } } };
      expect(one({ field: 'name', code: 'MSG_X_CODE', params: { max: 5 } }, 'bn', options)).toBe(
        'এই তথ্য খুব বড়, সর্বোচ্চ ৫',
      );
    });

    it('a decorator template that cannot be filled gives way to the catalog', () => {
      const options: MessagesOptions = { catalog: { en: { MSG_X_CODE: 'From the catalog' } } };
      expect(one({ field: 'name', code: 'MSG_X_CODE' }, 'en', options)).toBe('From the catalog');
      expect(one({ field: 'note', code: 'MSG_NEEDS_PARAM' }, 'en')).toBeUndefined();
      expect(one({ field: 'note', code: 'MSG_NEEDS_PARAM', params: { nope: 'x' } }, 'en')).toBe('Needs x');
    });

    it.each(['bn', 'en', 'fr'])('a plain string serves every locale (%s)', (locale) => {
      expect(one({ field: 'nick', code: 'MSG_ONE_LANG' }, locale)).toBe('Same text everywhere');
    });

    it('a record missing the locale continues the chain (catalog, then default locale)', () => {
      expect(one({ field: 'bio', code: 'MSG_BN_ONLY' }, 'bn')).toBe('শুধু বাংলা');
      expect(one({ field: 'bio', code: 'MSG_BN_ONLY' }, 'en')).toBeUndefined();
      expect(
        one({ field: 'bio', code: 'MSG_BN_ONLY' }, 'en', { catalog: { en: { MSG_BN_ONLY: 'Bangla only' } } }),
      ).toBe('Bangla only');
      expect(one({ field: 'bio', code: 'MSG_BN_ONLY' }, 'en', { defaultLocale: 'bn' })).toBe('শুধু বাংলা');
    });

    it('a record is looked up case-insensitively too (BN finds bn)', () => {
      expect(one({ field: 'bio', code: 'MSG_BN_ONLY' }, 'BN')).toBe('শুধু বাংলা');
    });

    it('@Check messages too', () => {
      expect(translateDetails(details({ ...valid, name: 'root' }), 'bn')).toEqual([
        { field: null, code: 'MSG_ROOT_NAME', message: 'অন্য নাম দিন।' },
      ]);
    });
  });

  describe('edge cases', () => {
    it('keys inherited from Object.prototype are never templates, labels or params', () => {
      const proto = Object.prototype as Record<string, unknown>;
      const keys = ['MSG_PROTO_CODE', 'protoField', 'over'];
      try {
        for (const key of keys) {
          Object.defineProperty(proto, key, { value: `polluted {attribute}`, configurable: true, writable: true });
        }
        expect(one({ field: 'f', code: 'MSG_PROTO_CODE' }, 'en')).toBeUndefined();
        expect(one({ field: 'protoField', code: 'REQUIRED' }, 'en', { attributes: { en: {} } })).toBe(
          'This field is required.',
        );
        const options: MessagesOptions = { catalog: { en: { MSG_OVER: 'Over by {over}' } } };
        expect(one({ field: 'f', code: 'MSG_OVER', params: {} }, 'en', options)).toBeUndefined();
      } finally {
        for (const key of keys) Reflect.deleteProperty(proto, key);
      }
      expect(Object.hasOwn(proto, 'MSG_PROTO_CODE')).toBe(false);
    });

    it('a template rendered many times gives the same text (compiled once)', () => {
      const detail: IssueDetail = { field: 'f', code: 'TOO_LONG', params: { max: 3 } };
      const first = one(detail, 'en');
      for (let i = 0; i < 5; i += 1) expect(one(detail, 'en')).toBe(first);
    });

    it('more distinct templates than the cache holds still render', () => {
      const catalog = Object.fromEntries(
        Array.from({ length: 1100 }, (_, i) => [`MSG_N${String(i)}`, `n{n}-${String(i)}`]),
      );
      const options: MessagesOptions = { catalog: { en: catalog } };
      for (let i = 0; i < 1100; i += 1) {
        expect(one({ field: 'f', code: `MSG_N${String(i)}`, params: { n: 1 } }, 'en', options)).toBe(`n1-${String(i)}`);
      }
      expect(one({ field: 'f', code: 'MSG_N0', params: { n: 2 } }, 'en', options)).toBe('n2-0');
    });

    it('end to end: a real DTO in bn', () => {
      const out = translateDetails(
        details({ ...valid, nick: '', tags: ['a', 'b', 'c'], status: 'gone', extra: 1 }),
        'bn',
        { attributes: { bn: { nick: 'ডাকনাম', tags: 'ট্যাগ', status: 'অবস্থা' } } },
      );
      expect(out.map((d) => [d.field, d.message])).toEqual([
        ['nick', 'ডাকনাম দিতে হবে।'],
        ['tags', 'ট্যাগ সর্বোচ্চ ২টি দেওয়া যাবে।'],
        ['status', 'অবস্থা draft বা live হতে হবে।'],
        ['extra', 'এই তথ্য এখানে দেওয়া যাবে না।'],
      ]);
    });

    it.each<[unknown]>([[5], [null], [{}]])(
      'a defaultLocale that is not a string (plain JavaScript) never throws: it counts as en (%j)',
      (defaultLocale) => {
        const options = { defaultLocale } as unknown as MessagesOptions;
        expect(one({ field: 'f', code: 'REQUIRED' }, 'fr', options)).toBe('This field is required.');
        expect(summaryMessage('fr', options)).toBe(summaryMessage('en'));
      },
    );

    it('params that cannot be read (throwing getter, throwing Proxy) never throw: the template is skipped', () => {
      const getter = {
        get max(): number {
          throw new Error('boom');
        },
      };
      const trap = (): never => {
        throw new Error('trap');
      };
      const proxy = new Proxy({}, { get: trap, has: trap, getOwnPropertyDescriptor: trap, ownKeys: trap });
      const options: MessagesOptions = { catalog: { en: { MSG_P: 'p {max}', MSG_P2: 'fallback' } } };
      for (const params of [getter, proxy]) {
        expect(one({ field: 'f', code: 'TOO_LONG', params }, 'en')).toBeUndefined();
        expect(one({ field: 'f', code: 'MSG_P', params }, 'en', options)).toBeUndefined();
        expect(one({ field: 'f', code: 'MSG_P2', params }, 'en', options)).toBe('fallback');
      }
      const detailGetter = Object.defineProperty({ field: 'f', code: 'TOO_LONG' }, 'params', { get: trap });
      expect(() => translateDetails([detailGetter as IssueDetail], 'en')).not.toThrow();
    });

    it.each<[unknown]>([[1n], ['1']])('a count of %s picks the singular, as 1 does', (max) => {
      expect(one({ field: 'f', code: 'TOO_LONG', params: { max } }, 'en')).toBe(
        'This field must be at most 1 character.',
      );
    });

    it('a label containing a placeholder is not filled again', () => {
      expect(
        one({ field: 'f', code: 'TOO_LONG', params: { max: 3 } }, 'en', { attributes: { en: { f: '{max}' } } }),
      ).toBe('{max} must be at most 3 characters.');
    });

    it('braces that are not a placeholder are kept', () => {
      const options: MessagesOptions = { catalog: { en: { MSG_BRACES: '{ not one } {} {a-b} {{x}}' } } };
      expect(one({ field: 'f', code: 'MSG_BRACES', params: { x: 1 } }, 'en', options)).toBe('{ not one } {} {a-b} {1}');
    });
  });
});

describe('summaryMessage', () => {
  it.each<[string, MessagesOptions, string | undefined]>([
    ['en', {}, 'Some fields are not valid.'],
    ['bn', {}, 'কিছু তথ্য সঠিক নয়।'],
    ['fr', {}, 'Some fields are not valid.'],
    ['fr', { defaultLocale: 'bn' }, 'কিছু তথ্য সঠিক নয়।'],
    ['bn', { catalog: { bn: { VALIDATION_FAILED: 'ভুল আছে' } } }, 'ভুল আছে'],
    [
      'bn',
      { catalog: { bn: { VALIDATION_FAILED: '{attribute}: ভুল' } }, attributes: { bn: { '*': 'ফর্ম' } } },
      'ফর্ম: ভুল',
    ],
    ['en', { catalog: { en: { VALIDATION_FAILED: 'Fix {count}' } } }, 'Some fields are not valid.'],
    ['xx', { defaultLocale: 'yy' }, undefined],
  ])('%s with %j → %s', (locale, options, expected) => {
    expect(summaryMessage(locale, options)).toBe(expected);
  });
});

describe('missingMessages', () => {
  it('reports every locale lacking a template, from all sources', () => {
    expect(missingMessages(['REQUIRED', 'MSG_NEW', 'MSG_BN_ONLY', 'MSG_ONE_LANG', 'MSG_NEW'])).toEqual([
      { locale: 'en', code: 'MSG_NEW' },
      { locale: 'en', code: 'MSG_BN_ONLY' },
      { locale: 'bn', code: 'MSG_NEW' },
    ]);
  });

  it('finds nothing for the built-in codes', () => {
    expect(missingMessages(codes)).toEqual([]);
  });

  it('uses options.locales and options.catalog', () => {
    const options: MessagesOptions = {
      locales: ['bn', 'hi'],
      catalog: { bn: { MSG_NEW: 'নতুন' }, hi: { REQUIRED: 'आवश्यक' } },
      attributes: { hi: { '*': 'यह फ़ील्ड' } },
    };
    expect(missingMessages(['REQUIRED', 'MSG_NEW'], options)).toEqual([{ locale: 'hi', code: 'MSG_NEW' }]);
  });

  it('a configured locale in another case finds the catalogs and the generic label (BN → bn)', () => {
    expect(missingMessages(codes, { locales: ['BN', 'En_us'] })).toEqual([]);
  });

  it("reports a locale without a generic label as { code: '*' } (AUDIT5-errors F1)", () => {
    const catalog = { fr: { REQUIRED: '{attribute} est obligatoire.' } };
    expect(missingMessages(['REQUIRED'], { locales: ['fr', 'en'], catalog })).toEqual([{ locale: 'fr', code: '*' }]);
    expect(
      missingMessages(['REQUIRED'], { locales: ['fr', 'en'], catalog, attributes: { fr: { '*': 'Ce champ' } } }),
    ).toEqual([]);
  });

  it.each<[string, MessagesOptions]>([
    ['bn-BD', {}],
    ['en-US', {}],
    ['fr-CA', { catalog: { fr: { REQUIRED: 'R' } }, attributes: { fr: { '*': 'Ce champ' } } }],
  ])('a regional locale %s is covered by its language (AUDIT5-errors F2)', (locale, options) => {
    expect(missingMessages(['REQUIRED'], { ...options, locales: [locale] })).toEqual([]);
  });

  it('a regional catalog alone does not cover the language', () => {
    expect(missingMessages(['REQUIRED'], { locales: ['fr'], catalog: { 'fr-CA': { REQUIRED: 'R' } } })).toEqual([
      { locale: 'fr', code: 'REQUIRED' },
      { locale: 'fr', code: '*' },
    ]);
  });

  it('counts a template even when its placeholders cannot be filled', () => {
    expect(missingMessages(['MSG_NEEDS_PARAM'])).toEqual([]);
  });

  it.each<[Iterable<string>, MessagesOptions]>([
    [[], {}],
    [new Set(codes), { locales: ['bn'] }],
    [['MSG_NEW'], { locales: [] }],
    [
      (function* () {
        yield 'REQUIRED';
      })(),
      {},
    ],
  ])('nothing missing for %j with %j', (input, options) => {
    expect(missingMessages(input, options)).toEqual([]);
  });

  it('does not count the defaultLocale fallback', () => {
    expect(missingMessages(['REQUIRED'], { locales: ['fr'], defaultLocale: 'en' })).toEqual([
      { locale: 'fr', code: 'REQUIRED' },
      { locale: 'fr', code: '*' },
    ]);
  });
});

describe('translateDetails: properties', () => {
  const anyValue = fc.anything({
    withBigInt: true,
    withDate: true,
    withNullPrototype: true,
    withMap: true,
    withSet: true,
    withTypedArray: true,
    withSparseArray: true,
  });
  const paramName = fc.constantFrom(
    'min',
    'max',
    'options',
    'count',
    'decimals',
    'multipleOf',
    'expected',
    'inclusive',
  );
  const locale = fc.constantFrom('en', 'bn', 'bn-BD', 'fr', 'xx-invalid-@@', '', '__proto__');

  it('never throws, and never leaves a placeholder unfilled, whatever the params (AUDIT5-errors F10)', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...codes, 'MSG_ANY'),
        fc.dictionary(paramName, anyValue),
        locale,
        (code, params, tag) => {
          const options: MessagesOptions = { catalog: { [tag]: { MSG_ANY: '{min} {max} {options}' } } };
          const [detail] = translateDetails([{ field: 'f', code, params }], tag, options);
          // A filled message has no `{name}` left, unless a param's own text has one.
          const message = detail?.message ?? '';
          const paramText = Object.values(params).map((value) => {
            try {
              return String(value);
            } catch {
              return '';
            }
          });
          if (!paramText.some((text) => /\{\w+\}/.test(text))) expect(message).not.toMatch(/\{\w+\}/);
        },
      ),
      runs(300, 50),
    );
  });

  it('never throws for catalogs, labels and locales of any shape (plain JavaScript config)', () => {
    fc.assert(
      fc.property(fc.anything(), fc.anything(), fc.string(), (catalog, attributes, tag) => {
        const options = { catalog, attributes } as MessagesOptions;
        translateDetails(
          [
            { field: 'f', code: 'TOO_LONG', params: { max: 1 } },
            { field: null, code: 'X' },
          ],
          tag,
          options,
        );
        summaryMessage(tag, options);
        missingMessages(['REQUIRED'], { ...options, locales: [tag] });
      }),
      runs(300, 51),
    );
  });

  it('every built-in code has a full en and bn message for any count (plural variants included)', () => {
    const count = fc.oneof(fc.integer({ min: 0, max: 1_000_000 }), fc.double({ min: 0, max: 1e6, noNaN: true }));
    fc.assert(
      fc.property(fc.constantFrom(...codes), count, fc.constantFrom('en', 'bn', 'en-GB', 'bn-BD'), (code, n, tag) => {
        const params = { min: n, max: n, count: n, decimals: n, multipleOf: n, options: ['a', n] };
        const message = translateDetails([{ field: 'f', code, params }], tag, { defaultLocale: 'xx' })[0]?.message;
        expect(message).toEqual(expect.any(String));
        expect(message).not.toMatch(/\{\w+\}/);
      }),
      runs(300, 52),
    );
  });
});
