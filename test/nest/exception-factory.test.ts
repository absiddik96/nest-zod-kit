import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { DtoValidationError, type IssueDetail } from '../../src/core/index.js';
import { awaitsFactory, buildWithFactory, isValidationException } from '../../src/nest/exception-factory.js';
import { DtoValidationHttpException, fieldError } from '../../src/nest/index.js';

const REQUIRED: readonly IssueDetail[] = [{ field: 'company', code: 'REQUIRED' }];

class ExceptionFactory_EmailTaken extends DtoValidationHttpException {
  constructor() {
    super(REQUIRED, undefined, 409);
  }
}

describe('awaitsFactory', () => {
  describe('accepts', () => {
    it.each<[string, () => unknown]>([
      ['fieldError()', () => fieldError('company', 'REQUIRED')],
      ['a DtoValidationHttpException without a status', () => new DtoValidationHttpException(REQUIRED, 'Nest_X')],
      ['a DtoValidationError (parseDto)', () => new DtoValidationError(REQUIRED, 'Nest_X')],
    ])('%s → true', (_title, error) => {
      expect(awaitsFactory(error())).toBe(true);
    });
  });

  describe('rejects', () => {
    it.each<[string, () => unknown]>([
      ['a DtoValidationHttpException given a status', () => new DtoValidationHttpException(REQUIRED, undefined, 422)],
      ['a subclass that passes a status', () => new ExceptionFactory_EmailTaken()],
      ['another HttpException', () => new BadRequestException()],
      ['a plain Error', () => new Error('x')],
      ['undefined', () => undefined],
      ['null', () => null],
      ['a string', () => 'VALIDATION_FAILED'],
    ])('%s → false', (_title, error) => {
      expect(awaitsFactory(error())).toBe(false);
    });

    it('an error the factory already had its say on (it returned undefined) → false', () => {
      const error = fieldError('company', 'REQUIRED');
      buildWithFactory(() => undefined, error);
      expect(awaitsFactory(error)).toBe(false);
    });

    it('what the factory built, even a DtoValidationHttpException without a status → false', () => {
      const built = new DtoValidationHttpException(REQUIRED);
      buildWithFactory(() => built, fieldError('company', 'REQUIRED'));
      expect(awaitsFactory(built)).toBe(false);
    });
  });
});

describe('isValidationException', () => {
  describe('accepts', () => {
    it.each<[string, () => unknown]>([
      ['fieldError()', () => fieldError('company', 'REQUIRED')],
      ['a DtoValidationHttpException given a status', () => new ExceptionFactory_EmailTaken()],
      ['a DtoValidationError', () => new DtoValidationError(REQUIRED)],
    ])('%s → true', (_title, error) => {
      expect(isValidationException(error())).toBe(true);
    });
  });

  describe('rejects', () => {
    it.each<[string, unknown]>([
      ['another HttpException', new BadRequestException()],
      ['a plain Error', new Error('x')],
      ['undefined', undefined],
    ])('%s → false', (_title, error) => {
      expect(isValidationException(error)).toBe(false);
    });
  });
});

describe('buildWithFactory', () => {
  describe('accepts', () => {
    it('what the factory returns, given the details and the DTO name', () => {
      const built = new BadRequestException('built');
      const factory = vi.fn(() => built);
      expect(buildWithFactory(factory, new DtoValidationError(REQUIRED, 'Nest_X'))).toBe(built);
      expect(factory.mock.calls).toStrictEqual([[REQUIRED, 'Nest_X']]);
    });
  });

  describe('rejects', () => {
    it('the factory throws → thrown', () => {
      const failure = new Error('factory failed');
      expect(() =>
        buildWithFactory(
          () => {
            throw failure;
          },
          fieldError('company', 'REQUIRED'),
        ),
      ).toThrow(failure);
    });
  });

  describe('edge cases', () => {
    it.each<[string, unknown]>([
      ['undefined', undefined],
      ['null', null],
    ])('the factory returns %s → the exception itself, which no longer awaits it', (_title, returned) => {
      const error = fieldError('company', 'REQUIRED');
      expect(buildWithFactory(() => returned, error)).toBe(error);
      expect(awaitsFactory(error)).toBe(false);
    });

    it('the factory returns a string → that string (nothing to mark)', () => {
      expect(buildWithFactory(() => 'nope', fieldError('company', 'REQUIRED'))).toBe('nope');
    });
  });
});
