import { describe, expect, it } from 'vitest';
import { ErrorCode, isErrorCode } from '../../src/core/error-codes.js';

describe('ErrorCode', () => {
  it('each code is its own name', () => {
    for (const [name, code] of Object.entries(ErrorCode)) expect(code).toBe(name);
  });

  it('has the codes of the depth and unknown-key limits', () => {
    expect(ErrorCode.TOO_DEEP).toBe('TOO_DEEP');
    expect(ErrorCode.TOO_MANY_UNKNOWN_FIELDS).toBe('TOO_MANY_UNKNOWN_FIELDS');
  });

  it('every code is UPPER_SNAKE_CASE', () => {
    expect(Object.values(ErrorCode).every((code) => isErrorCode(code))).toBe(true);
  });
});

describe('isErrorCode', () => {
  describe('accepts', () => {
    it.each(['X', 'INVALID_PHONE', 'E_2FA_1', 'A1'])('%s', (code) => {
      expect(isErrorCode(code)).toBe(true);
    });
  });

  describe('rejects', () => {
    it.each(['', 'invalid_phone', 'Invalid', '1CODE', '_CODE', 'BAD-CODE', 'BAD CODE', 'Bad value'])('%j', (code) => {
      expect(isErrorCode(code)).toBe(false);
    });
  });

  describe('edge cases', () => {
    it.each(['CODE\n', 'CODE\nOTHER', ' CODE', 'CODÉ', 'কোড'])('%j is not a code', (code) => {
      expect(isErrorCode(code)).toBe(false);
    });
  });
});
