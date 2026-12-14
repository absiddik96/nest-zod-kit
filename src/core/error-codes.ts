/** Codes the package itself reports. Projects add their own (`SALARY_RANGE`, `INVALID_PHONE`, …). */
export const ErrorCode = {
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  REQUIRED: 'REQUIRED',
  INVALID_TYPE: 'INVALID_TYPE',
  TOO_SHORT: 'TOO_SHORT',
  TOO_LONG: 'TOO_LONG',
  TOO_FEW: 'TOO_FEW',
  TOO_MANY: 'TOO_MANY',
  TOO_SMALL: 'TOO_SMALL',
  TOO_BIG: 'TOO_BIG',
  INVALID_FORMAT: 'INVALID_FORMAT',
  INVALID_EMAIL: 'INVALID_EMAIL',
  INVALID_URL: 'INVALID_URL',
  INVALID_DATE: 'INVALID_DATE',
  INVALID_OPTION: 'INVALID_OPTION',
  NOT_MULTIPLE_OF: 'NOT_MULTIPLE_OF',
  NOT_UNIQUE: 'NOT_UNIQUE',
  TOO_EARLY: 'TOO_EARLY',
  TOO_LATE: 'TOO_LATE',
  TOO_MANY_DECIMALS: 'TOO_MANY_DECIMALS',
  INVALID_TIMEZONE: 'INVALID_TIMEZONE',
  INVALID_LOCALE: 'INVALID_LOCALE',
  UNKNOWN_FIELD: 'UNKNOWN_FIELD',
  TOO_MANY_UNKNOWN_FIELDS: 'TOO_MANY_UNKNOWN_FIELDS',
  TOO_MANY_ISSUES: 'TOO_MANY_ISSUES',
  TOO_DEEP: 'TOO_DEEP',
  INVALID: 'INVALID',
} as const;

/** One of the codes the package itself reports (`'REQUIRED'`, `'TOO_LONG'`, …). Project codes are plain strings. */
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** A code written as a zod error message (`{ error: 'INVALID_PHONE' }`) is reported as the code. */
const CODE = /^[A-Z][A-Z0-9_]*$/;

/** True for an UPPER_SNAKE_CASE error code (`INVALID_PHONE`). */
export function isErrorCode(value: string): boolean {
  return CODE.test(value);
}
