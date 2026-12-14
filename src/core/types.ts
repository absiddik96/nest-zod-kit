import type { z } from 'zod';
import type { ErrorCode } from './error-codes.js';

/** A message in one language (`'Too long'`) or per locale (`{ bn: '…', en: '…' }`). */
export type LocalizedMessage = string | Readonly<Record<string, string>>;

/** Options every field decorator accepts to report its own error code. */
export interface ErrorOptions {
  /**
   * Code reported instead of the codes of the field's own rules (UPPER_SNAKE_CASE, e.g.
   * `INVALID_USERNAME`), also for the items of an array or record field. Never replaced:
   * `REQUIRED`, `UNKNOWN_FIELD`, `TOO_DEEP`, `TOO_MANY_UNKNOWN_FIELDS`, `TOO_MANY_ISSUES`, the
   * codes of a nested DTO's own fields, and the codes of `@Check`s (they describe the object, not the field).
   */
  readonly error?: string;
  /** Message for `error`, used when server-side messages are on. Needs `error`. */
  readonly message?: LocalizedMessage;
}

/** Options of a field decorator that takes zod rules (an extend callback, or a zod schema). */
export interface FieldOptions extends ErrorOptions {
  /**
   * The field's schema in a response (`@Returns`), used as written: what a handler returns goes in,
   * what is sent comes out. Needed when the field's value changes type on the way in (an extend
   * callback that changes the type, a raw `.transform()`, pipe, codec, preprocess, default, lazy, or
   * a bigint, which JSON cannot carry); building the response schema throws without it. Use
   * `schemaOf(Dto, 'response')` for a DTO inside it.
   */
  readonly response?: z.ZodType;
}

/** One entry of `details` in a `VALIDATION_FAILED` response. */
export interface IssueDetail {
  /** Dot path from the root of the input, e.g. `experience.2.bullets.0`; `null` for the root. */
  readonly field: string | null;
  /** Stable machine-readable code, e.g. `TOO_LONG`. */
  readonly code: string;
  /** Values the message needs, e.g. `{ max: 300 }`. */
  readonly params?: Readonly<Record<string, unknown>>;
  /** Human-readable message, only when server-side messages are on. */
  readonly message?: string;
}

/**
 * Body of a validation error response: what `DtoValidationFilter` (nest-zod-kit/nest) answers,
 * and what a client receives.
 *
 * @example
 * { "error": { "code": "VALIDATION_FAILED", "details": [{ "field": "email", "code": "REQUIRED" }] } }
 */
export interface ValidationErrorBody {
  /** The error, under one key so other top-level keys can be added later. */
  readonly error: {
    /** Always `VALIDATION_FAILED`. */
    readonly code: typeof ErrorCode.VALIDATION_FAILED;
    /** Only when server-side messages are on. */
    readonly message?: string;
    /** One entry per issue (one per field with `errors: 'first'`). */
    readonly details: readonly IssueDetail[];
  };
}

/** OpenAPI documentation for a field or a DTO. */
export interface DocOptions {
  /** Shown under the field or schema in OpenAPI. */
  readonly description?: string;
  /** An example value, shown as the OpenAPI `example`. */
  readonly example?: unknown;
  /** Marks the field or schema `deprecated: true` in OpenAPI. */
  readonly deprecated?: boolean;
}

/** `'first'`: one issue per field (default). `'all'`: every issue. */
export type ErrorsMode = 'first' | 'all';
