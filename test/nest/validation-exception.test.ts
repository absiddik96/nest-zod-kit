import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { DtoValidationError } from '../../src/core/index.js';
import { DtoValidationHttpException, fieldError } from '../../src/nest/index.js';
import { resolveOptions } from '../../src/nest/options.js';
import { runInRequestScope } from '../../src/nest/request-scope.js';
import { defaultValidationStatus, explicitStatusOf } from '../../src/nest/validation-exception.js';
import { exceptionShape } from './fixtures.js';

/** Runs `run` as in a request of an app with `options.status` = `status`. */
const inApp = <T>(status: number, run: () => T): T => runInRequestScope({ options: resolveOptions({ status }) }, run);

describe('DtoValidationHttpException', () => {
  describe('accepts', () => {
    it('details and a DTO name → status 422, the codes-only body, a message without values', () => {
      const details = [{ field: 'company', code: 'REQUIRED' }];
      const exception = new DtoValidationHttpException(details, 'Nest_CreateJob');
      expect([exceptionShape(exception), exception.message]).toStrictEqual([
        {
          name: 'DtoValidationHttpException',
          dto: 'Nest_CreateJob',
          details,
          status: 422,
          response: { error: { code: 'VALIDATION_FAILED', details } },
        },
        'Validation failed for Nest_CreateJob: company REQUIRED',
      ]);
    });

    it.each([400, 409, 422])('an explicit status %s → that status, recorded as explicit', (status) => {
      const exception = new DtoValidationHttpException([], undefined, status);
      expect([exception.getStatus(), explicitStatusOf(exception)]).toEqual([status, status]);
    });
  });

  describe('edge cases', () => {
    it('is an HttpException (a catch-all filter answers its status and body), not a DtoValidationError', () => {
      const exception = new DtoValidationHttpException([]);
      expect(exception).toBeInstanceOf(HttpException);
      expect(exception).not.toBeInstanceOf(DtoValidationError);
    });

    it('no DTO → "Validation failed: …"', () => {
      expect(new DtoValidationHttpException([{ field: null, code: 'X' }]).message).toBe('Validation failed: (root) X');
    });

    it('a client-chosen key with a line feed → escaped in the message', () => {
      const exception = new DtoValidationHttpException([{ field: 'a\nERROR forged', code: 'UNKNOWN_FIELD' }]);
      expect(exception.message).toBe('Validation failed: a\\u000aERROR forged UNKNOWN_FIELD');
    });
  });
});

describe('fieldError', () => {
  describe('accepts', () => {
    it.each<[string, Parameters<typeof fieldError>, unknown[]]>([
      ['a field and a code', ['email', 'EMAIL_TAKEN'], [{ field: 'email', code: 'EMAIL_TAKEN' }]],
      [
        'params',
        ['quantity', 'OUT_OF_STOCK', { available: 3 }],
        [{ field: 'quantity', code: 'OUT_OF_STOCK', params: { available: 3 } }],
      ],
      ['a root error (field null)', [null, 'NOT_ALLOWED'], [{ field: null, code: 'NOT_ALLOWED' }]],
      ['a nested path', ['items.2.sku', 'UNKNOWN_SKU'], [{ field: 'items.2.sku', code: 'UNKNOWN_SKU' }]],
    ])('%s → a DtoValidationHttpException with one detail, status 422', (_title, args, details) => {
      const exception = fieldError(...args);
      expect(exception).toBeInstanceOf(DtoValidationHttpException);
      expect([exception.details, exception.dto, exception.getStatus()]).toStrictEqual([details, undefined, 422]);
    });
  });

  describe('edge cases', () => {
    it('params undefined → no params key', () => {
      expect(fieldError('a', 'B', undefined).details[0]).toStrictEqual({ field: 'a', code: 'B' });
    });

    it('empty params → kept as given', () => {
      expect(fieldError('a', 'B', {}).details[0]).toStrictEqual({ field: 'a', code: 'B', params: {} });
    });
  });
});

describe("fieldError: status (the request's app)", () => {
  describe('accepts', () => {
    it('outside a request → 422, not recorded as explicit', () => {
      const exception = fieldError('a', 'B');
      expect([exception.getStatus(), explicitStatusOf(exception), defaultValidationStatus()]).toEqual([
        422,
        undefined,
        422,
      ]);
    });

    it.each([400, 409, 422])("in a request → the app's status %s, not recorded as explicit", (status) => {
      const exception = inApp(status, () => fieldError('a', 'B'));
      expect([exception.getStatus(), explicitStatusOf(exception)]).toEqual([status, undefined]);
    });

    it('a DtoValidationHttpException built without a status → the app’s, too', () => {
      const exception = inApp(400, () => new DtoValidationHttpException([]));
      expect([exception.getStatus(), explicitStatusOf(exception)]).toEqual([400, undefined]);
    });

    it('an explicit status wins over the app’s', () => {
      const exception = inApp(400, () => new DtoValidationHttpException([], undefined, 409));
      expect([exception.getStatus(), explicitStatusOf(exception)]).toEqual([409, 409]);
    });
  });

  describe('edge cases', () => {
    it('two apps’ requests at once: each exception takes its own app’s status (no global "most recent app")', async () => {
      const statuses = await Promise.all(
        [409, 418].map((status) =>
          inApp(status, async () => {
            await new Promise((resolve) => setTimeout(resolve, 1));
            return fieldError(null, 'B').getStatus();
          }),
        ),
      );
      expect([...statuses, fieldError(null, 'B').getStatus()]).toEqual([409, 418, 422]);
    });

    it('an exception built in a request keeps its status after the request', () => {
      const built = inApp(400, () => fieldError('a', 'B'));
      expect([built.getStatus(), fieldError('a', 'B').getStatus()]).toEqual([400, 422]);
    });
  });
});
