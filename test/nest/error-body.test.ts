import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { Dto, type IssueDetail, Str } from '../../src/core/index.js';
import { buildErrorBody } from '../../src/nest/error-body.js';
import type { NestZodMessagesOptions } from '../../src/nest/index.js';

@Dto('ErrorBody_Coded')
export class ErrorBody_Coded {
  @Str({ max: 5, error: 'FILTER_CODE', message: { en: 'Use a filter code.', bn: 'ফিল্টার কোড দিন।' } })
  code!: string;
}

const REQUIRED: readonly IssueDetail[] = [{ field: 'company', code: 'REQUIRED' }];

const withHeader = (value: string | string[]) => ({ headers: { 'accept-language': value } });

describe('buildErrorBody', () => {
  describe('accepts', () => {
    it('messages off → codes only, the request is not read', () => {
      expect(buildErrorBody(REQUIRED, false, withHeader('bn'))).toEqual({
        error: { code: 'VALIDATION_FAILED', details: [{ field: 'company', code: 'REQUIRED' }] },
      });
    });

    it('messages off → the details are passed on as they are', () => {
      expect(buildErrorBody(REQUIRED, false, undefined).error.details).toBe(REQUIRED);
    });

    const english = {
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Some fields are not valid.',
        details: [{ field: 'company', code: 'REQUIRED', message: 'This field is required.' }],
      },
    };
    const bangla = {
      error: {
        code: 'VALIDATION_FAILED',
        message: 'কিছু তথ্য সঠিক নয়।',
        details: [{ field: 'company', code: 'REQUIRED', message: 'এই তথ্য দিতে হবে।' }],
      },
    };

    it.each<[string, NestZodMessagesOptions, unknown, object]>([
      ['no header', {}, { headers: {} }, english],
      ['Accept-Language bn', {}, withHeader('bn'), bangla],
      ['Accept-Language bn-BD,bn;q=0.9', {}, withHeader('bn-BD,bn;q=0.9'), bangla],
      ['Accept-Language as an array', {}, withHeader(['fr', 'bn']), bangla],
      ['unsupported language', {}, withHeader('fr-FR'), english],
      ['unsupported language, defaultLocale bn', { defaultLocale: 'bn' }, withHeader('de'), bangla],
      ['resolveLocale(req) wins over the header', { resolveLocale: () => 'bn' }, withHeader('en'), bangla],
      [
        'resolveLocale(req) → undefined: the header decides',
        { resolveLocale: () => undefined },
        withHeader('bn'),
        bangla,
      ],
      ['request undefined', {}, undefined, english],
      ['request without headers', {}, {}, english],
      [
        'a Socket.IO socket (no headers of its own; the handshake is not read)',
        {},
        { handshake: withHeader('bn') },
        english,
      ],
      ['locales [en] only: bn is not answered', { locales: ['en'] }, withHeader('bn'), english],
    ])('%s → its locale', (_title, messages, request, expected) => {
      expect(buildErrorBody(REQUIRED, messages, request)).toEqual(expected);
    });

    it.each<[string, () => unknown]>([
      ["''", () => ''],
      ['null', () => null],
      ['a number', () => 42],
      ['an object', () => ({ locale: 'en' })],
      [
        'a throw',
        () => {
          throw new Error('no session');
        },
      ],
    ])('resolveLocale(req) → %s: the header decides, never a 500', (_title, resolveLocale) => {
      const messages = { resolveLocale } as unknown as NestZodMessagesOptions;
      expect(buildErrorBody(REQUIRED, messages, withHeader('bn'))).toEqual(bangla);
    });

    it('resolveLocale receives the request', () => {
      const resolveLocale = vi.fn(() => 'en');
      const request = withHeader('bn');
      buildErrorBody(REQUIRED, { resolveLocale }, request);
      expect(resolveLocale).toHaveBeenCalledWith(request);
    });

    it.each<[string, string, string]>([
      ['en', 'Company', 'Company is required.'],
      ['bn', 'প্রতিষ্ঠান', 'প্রতিষ্ঠান দিতে হবে।'],
    ])('attributes in %s → the field label (%s)', (locale, label, message) => {
      const body = buildErrorBody(REQUIRED, { attributes: { [locale]: { company: label } } }, withHeader(locale));
      expect(body.error.details).toEqual([{ field: 'company', code: 'REQUIRED', message }]);
    });

    it('catalog templates replace and add codes', () => {
      const details: IssueDetail[] = [
        { field: 'company', code: 'REQUIRED' },
        { field: 'salary.max', code: 'SALARY_RANGE' },
      ];
      const catalog = { en: { REQUIRED: '{attribute} please.', SALARY_RANGE: 'Max below min.' } };
      expect(buildErrorBody(details, { catalog }, { headers: {} }).error.details).toEqual([
        { field: 'company', code: 'REQUIRED', message: 'This field please.' },
        { field: 'salary.max', code: 'SALARY_RANGE', message: 'Max below min.' },
      ]);
    });

    it.each<[string, string]>([
      ['en', 'Use a filter code.'],
      ['bn', 'ফিল্টার কোড দিন।'],
    ])('a decorator message in %s → %s', (locale, message) => {
      const body = buildErrorBody([{ field: 'code', code: 'FILTER_CODE' }], {}, withHeader(locale));
      expect(body.error.details).toEqual([{ field: 'code', code: 'FILTER_CODE', message }]);
    });
  });

  describe('edge cases', () => {
    it('no template for the locale → no message keys at all', () => {
      expect(buildErrorBody(REQUIRED, { locales: ['fr'], defaultLocale: 'fr' }, withHeader('fr'))).toEqual({
        error: { code: 'VALIDATION_FAILED', details: [{ field: 'company', code: 'REQUIRED' }] },
      });
    });

    it('a code without any template → that detail has no message', () => {
      expect(buildErrorBody([{ field: null, code: 'FILTER_UNKNOWN' }], {}, { headers: {} }).error.details).toEqual([
        { field: null, code: 'FILTER_UNKNOWN' },
      ]);
    });

    it('params are kept and formatted in the message', () => {
      const details: IssueDetail[] = [{ field: 'tags', code: 'TOO_MANY', params: { max: 3 } }];
      expect(buildErrorBody(details, {}, withHeader('bn')).error.details).toEqual([
        { field: 'tags', code: 'TOO_MANY', params: { max: 3 }, message: 'এই তথ্য সর্বোচ্চ ৩টি দেওয়া যাবে।' },
      ]);
    });

    it('no details → an empty list', () => {
      expect(buildErrorBody([], false, undefined)).toEqual({ error: { code: 'VALIDATION_FAILED', details: [] } });
    });
  });
});
