import { describe, expect, it } from 'vitest';
import { DtoValidationError, ErrorCode } from '../../src/core/index.js';
import * as validationError from '../../src/core/validation-error.js';

const details = [{ field: 'a', code: ErrorCode.REQUIRED }];

describe('DtoValidationError', () => {
  describe('accepts', () => {
    it.each<[string, string | undefined, string]>([
      ['with a DTO name', 'Some_Dto', 'Validation failed for Some_Dto: a REQUIRED, (root) INVALID'],
      ['without a DTO name', undefined, 'Validation failed: a REQUIRED, (root) INVALID'],
      ['with an empty DTO name', '', 'Validation failed: a REQUIRED, (root) INVALID'],
    ])('%s', (_title, dto, message) => {
      const all = [...details, { field: null, code: ErrorCode.INVALID }];
      const error = new DtoValidationError(all, dto);
      expect(error.message).toBe(message);
      expect(error.details).toBe(all);
      expect(error.dto).toBe(dto);
      expect(error.name).toBe('DtoValidationError');
    });

    it('is an Error and a DtoValidationError (instanceof)', () => {
      const error = new DtoValidationError(details);
      expect(error instanceof Error).toBe(true);
      expect(error instanceof DtoValidationError).toBe(true);
    });

    it('the module exports the class only: no brand check (one copy of the package is loaded)', () => {
      expect(Object.keys(validationError)).toStrictEqual(['DtoValidationError']);
    });
  });

  describe('rejects', () => {
    it.each<[string, unknown]>([
      ['a plain Error', new Error('Validation failed')],
      ['an Error named DtoValidationError', Object.assign(new Error('x'), { name: 'DtoValidationError' })],
      ['a look-alike object', { name: 'DtoValidationError', details, message: 'x' }],
      ['an object with the old brand', { [Symbol.for('nest-zod-kit.DtoValidationError')]: true }],
      ['null', null],
      ['undefined', undefined],
      ['a string', 'DtoValidationError'],
      ['a number', 1],
    ])('%s is not a DtoValidationError', (_title, value) => {
      expect(value instanceof DtoValidationError).toBe(false);
    });
  });

  describe('edge cases', () => {
    it('with no details', () => {
      expect(new DtoValidationError([]).message).toBe('Validation failed: ');
    });

    it('its own keys and JSON hold the details, the DTO name and the name only', () => {
      const error = new DtoValidationError(details, 'Some_Dto');
      expect(Object.keys(error)).toStrictEqual(['details', 'dto', 'name']);
      expect(Object.getOwnPropertySymbols(error)).toStrictEqual([]);
      expect(JSON.stringify(error)).toBe(
        '{"details":[{"field":"a","code":"REQUIRED"}],"dto":"Some_Dto","name":"DtoValidationError"}',
      );
    });

    it('a subclass checks its own instances only', () => {
      class JobPayloadError extends DtoValidationError {}
      const sub = new JobPayloadError(details);
      expect(sub instanceof JobPayloadError).toBe(true);
      expect(sub instanceof DtoValidationError).toBe(true);
      expect(new DtoValidationError(details) instanceof JobPayloadError).toBe(false);
    });
  });
});
