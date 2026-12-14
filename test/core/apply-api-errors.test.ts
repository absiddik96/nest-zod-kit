import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import {
  type ApiFieldError,
  applyApiErrors,
  type ApplyApiErrorsOptions,
  type IssueDetail,
} from '../../src/core/index.js';
import { propertyOptions } from '../properties/settings.js';

/** `numRuns` and `seed` only: the shared helper's full `Parameters<never>` does not fit a typed property. */
function runs(defaultRuns: number, offset: number): { numRuns?: number; seed?: number } {
  const { numRuns, seed } = propertyOptions(defaultRuns, offset);
  return { numRuns, seed };
}

function collect(body: unknown, options?: ApplyApiErrorsOptions) {
  const calls: [string, ApiFieldError][] = [];
  const ok = applyApiErrors(body, (name, error) => calls.push([name, error]), options);
  return { ok, calls };
}

const body = (details: unknown, code: unknown = 'VALIDATION_FAILED') => ({
  error: { code, message: 'Some fields are not valid.', details },
});

describe('applyApiErrors', () => {
  describe('accepts', () => {
    it('sets one error per detail, with the server message', () => {
      expect(
        collect(
          body([
            { field: 'experience.2.bullets.4', code: 'TOO_LONG', params: { max: 300 }, message: 'Too long' },
            { field: 'email', code: 'REQUIRED', message: 'Email is required.' },
          ]),
        ),
      ).toEqual({
        ok: true,
        calls: [
          ['experience.2.bullets.4', { type: 'TOO_LONG', message: 'Too long' }],
          ['email', { type: 'REQUIRED', message: 'Email is required.' }],
        ],
      });
    });

    it('accepts an empty details list', () => {
      expect(collect(body([]))).toEqual({ ok: true, calls: [] });
    });

    it('ignores extra keys on the body, the error and the details', () => {
      expect(
        collect({
          status: 422,
          error: { ...body([]).error, traceId: 'x', details: [{ field: 'a', code: 'X', extra: 1 }] },
        }),
      ).toEqual({ ok: true, calls: [['a', { type: 'X' }]] });
    });

    it('works with a react-hook-form-like setError on a JSON round-tripped body', () => {
      const errors: Record<string, ApiFieldError> = {};
      applyApiErrors(
        JSON.parse(JSON.stringify(body([{ field: 'title', code: 'REQUIRED', message: 'পদবি দিতে হবে।' }]))),
        (name, error) => {
          errors[name] = error;
        },
      );
      expect(errors).toEqual({ title: { type: 'REQUIRED', message: 'পদবি দিতে হবে।' } });
    });
  });

  describe('rejects', () => {
    it.each<[string, unknown]>([
      ['undefined', undefined],
      ['null', null],
      ['a number', 42],
      ['a string', 'VALIDATION_FAILED'],
      ['an array', [body([])]],
      ['an empty object', {}],
      ['no error', { details: [] }],
      ['error is null', { error: null }],
      ['error is a string', { error: 'VALIDATION_FAILED' }],
      ['error is an array', { error: [] }],
      ['another code', body([{ field: 'a', code: 'X' }], 'NOT_FOUND')],
      ['a lowercase code', body([{ field: 'a', code: 'X' }], 'validation_failed')],
      ['code missing', { error: { details: [] } }],
      ['details missing', { error: { code: 'VALIDATION_FAILED' } }],
      ['details null', body(null)],
      ['details an object', body({ field: 'a', code: 'X' })],
      ['details a string', body('[]')],
    ])('returns false and sets nothing for %s', (_, input) => {
      expect(collect(input)).toEqual({ ok: false, calls: [] });
    });

    it.each<[string, unknown]>([
      ['null', null],
      ['a string', 'x'],
      ['a number', 42],
      ['an array', []],
      ['no code', { field: 'a' }],
      ['a numeric code', { field: 'a', code: 7 }],
      ['an empty code', { field: 'a', code: '' }],
      ['a null code', { field: 'a', code: null }],
      ['a numeric field', { field: 3, code: 'X' }],
      ['an object field', { field: {}, code: 'X' }],
      ['an array field', { field: ['a'], code: 'X' }],
      ['a boolean field', { field: false, code: 'X' }],
    ])('skips a malformed detail: %s', (_, detail) => {
      expect(collect(body([detail, { field: 'ok', code: 'GOOD' }]))).toEqual({
        ok: true,
        calls: [['ok', { type: 'GOOD' }]],
      });
    });
  });

  describe('edge cases', () => {
    it.each<[string, Record<string, unknown>]>([
      ['field null', { field: null, code: 'SALARY_RANGE' }],
      ['field missing', { code: 'SALARY_RANGE' }],
      ['field ""', { field: '', code: 'SALARY_RANGE' }],
    ])('sends a root error (%s) to root.serverError', (_, detail) => {
      expect(collect(body([detail])).calls).toEqual([['root.serverError', { type: 'SALARY_RANGE' }]]);
    });

    it.each<[string, string]>([
      ['an empty client key', '[""]'],
      ['a dotted client key', 'meta["b.c"]'],
      ['a bracketed key under an index', 'tags.0["x"]'],
      ['an escaped key', 'v.a\\u000ab'],
      ['a cut key', `${'k'.repeat(99)}…`],
      ['a cut path', 'a.b.…'],
    ])('sends a field that names no form field (%s) to root.serverError, with its type and message', (_, field) => {
      expect(collect(body([{ field, code: 'UNKNOWN_FIELD', message: 'Not allowed.' }])).calls).toEqual([
        ['root.serverError', { type: 'UNKNOWN_FIELD', message: 'Not allowed.' }],
      ]);
    });

    it('translate still gets the field as sent for a field that goes to the root', () => {
      const translate = vi.fn(() => 'x');
      collect(body([{ field: '[""]', code: 'UNKNOWN_FIELD' }]), { translate });
      expect(translate).toHaveBeenCalledWith({ field: '[""]', code: 'UNKNOWN_FIELD' });
    });

    it('uses rootName, and keeps only the first root error', () => {
      expect(collect(body([{ code: 'X' }, { field: '', code: 'Y' }]), { rootName: 'root.form' }).calls).toEqual([
        ['root.form', { type: 'X' }],
      ]);
    });

    it('a field named like rootName counts as the same field', () => {
      expect(
        collect(
          body([
            { field: 'root.serverError', code: 'A' },
            { field: null, code: 'B' },
          ]),
        ).calls,
      ).toEqual([['root.serverError', { type: 'A' }]]);
    });

    it('keeps only the first error of a field (errors: "all")', () => {
      expect(
        collect(
          body([
            { field: 'a', code: 'TOO_SHORT' },
            { field: 'a', code: 'INVALID_FORMAT', message: 'later' },
            { field: 'b', code: 'X' },
            { field: 'a', code: 'Y' },
          ]),
        ).calls,
      ).toEqual([
        ['a', { type: 'TOO_SHORT' }],
        ['b', { type: 'X' }],
      ]);
    });

    it('a malformed first detail does not hide a later valid one for the same field', () => {
      expect(
        collect(
          body([
            { field: 'a', code: '' },
            { field: 'a', code: 'OK' },
          ]),
        ).calls,
      ).toEqual([['a', { type: 'OK' }]]);
    });

    it.each(['__proto__', 'constructor', 'a.0.b', ' spaced ', 'পদবি'])('passes the field name %j as sent', (field) => {
      expect(collect(body([{ field, code: 'X' }])).calls).toEqual([[field, { type: 'X' }]]);
    });

    it('an empty message from the server is kept', () => {
      expect(collect(body([{ field: 'a', code: 'X', message: '' }])).calls).toEqual([
        ['a', { type: 'X', message: '' }],
      ]);
    });
  });

  describe('translate', () => {
    it('is used when the server sent codes only, and message is left out when it has none', () => {
      const translate = vi.fn((d: IssueDetail) => (d.code === 'TOO_LONG' ? `max ${String(d.params?.max)}` : undefined));
      const { calls } = collect(
        body([
          { field: 'a', code: 'TOO_LONG', params: { max: 3 } },
          { field: 'b', code: 'CUSTOM' },
          { field: 'c', code: 'REQUIRED', message: 'From server' },
        ]),
        { translate },
      );
      expect(calls).toEqual([
        ['a', { type: 'TOO_LONG', message: 'max 3' }],
        ['b', { type: 'CUSTOM' }],
        ['c', { type: 'REQUIRED', message: 'From server' }],
      ]);
      expect(translate).toHaveBeenCalledTimes(2);
      expect(translate).toHaveBeenNthCalledWith(1, { field: 'a', code: 'TOO_LONG', params: { max: 3 } });
      expect(translate).toHaveBeenNthCalledWith(2, { field: 'b', code: 'CUSTOM' });
      expect(calls[1]?.[1]).not.toHaveProperty('message');
    });

    it('gets a clean detail: bad params and message dropped, root field as null', () => {
      const translate = vi.fn(() => 'translated');
      collect(
        body([
          { code: 'GOOD', message: 9, params: 'nope' },
          { field: 'b', code: 'P', params: [1] },
        ]),
        {
          translate,
        },
      );
      expect(translate.mock.calls).toEqual([[{ field: null, code: 'GOOD' }], [{ field: 'b', code: 'P' }]]);
    });

    it('is not called for a duplicate field', () => {
      const translate = vi.fn(() => 'x');
      collect(
        body([
          { field: 'a', code: 'A' },
          { field: 'a', code: 'B' },
        ]),
        { translate },
      );
      expect(translate).toHaveBeenCalledTimes(1);
    });

    it('a non-string result is ignored (plain JavaScript translate)', () => {
      const translate = (() => 42) as unknown as ApplyApiErrorsOptions['translate'];
      expect(collect(body([{ field: 'a', code: 'X' }]), { translate }).calls).toEqual([['a', { type: 'X' }]]);
    });
  });
});

describe('properties', () => {
  const detail = fc.oneof(
    fc.record(
      {
        field: fc.oneof(
          fc.constant(null),
          fc.constant(''),
          fc.constantFrom('a', 'a.0.b', 'tags.1', '__proto__', 'constructor', '[""]', 'm["b.c"]', 'x.…'),
          fc.anything(),
        ),
        code: fc.oneof(fc.constantFrom('REQUIRED', 'TOO_LONG', 'WHATEVER', ''), fc.anything()),
        params: fc.oneof(fc.object(), fc.anything()),
        message: fc.oneof(fc.string(), fc.anything()),
      },
      { requiredKeys: [] },
    ),
    fc.anything(),
  );
  const anyBody = fc.oneof(
    fc.record({
      error: fc.record({
        code: fc.constantFrom('VALIDATION_FAILED', 'OTHER'),
        details: fc.oneof(fc.array(detail, { maxLength: 8 }), fc.anything()),
      }),
    }),
    fc.anything(),
  );
  const isValidationBody = (value: unknown): boolean => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const error: unknown = (value as { error?: unknown }).error;
    if (typeof error !== 'object' || error === null || Array.isArray(error)) return false;
    const { code, details } = error as { code?: unknown; details?: unknown };
    return code === 'VALIDATION_FAILED' && Array.isArray(details);
  };

  it('never throws; true exactly for a VALIDATION_FAILED body; each name once, a form path or the root', () => {
    fc.assert(
      fc.property(anyBody, (input) => {
        const { ok, calls } = collect(input);
        expect(ok).toBe(isValidationBody(input));
        const names = calls.map(([name]) => name);
        expect(new Set(names).size).toBe(names.length);
        for (const [name, error] of calls) {
          expect(name === 'root.serverError' || /^[^[\]"\\…]+$/u.test(name)).toBe(true);
          expect(typeof error.type === 'string' && error.type !== '').toBe(true);
          if ('message' in error) expect(typeof error.message).toBe('string');
        }
      }),
      runs(300, 111),
    );
  });
});
