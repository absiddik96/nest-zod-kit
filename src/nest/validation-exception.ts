import { HttpException, HttpStatus } from '@nestjs/common';
import { describeIssues, ErrorCode } from '../core/errors.js';
import type { IssueDetail, ValidationErrorBody } from '../core/types.js';
import { currentRequest } from './request-scope.js';

/** The default status of a validation error (`options.status` changes it). */
export const VALIDATION_STATUS: number = HttpStatus.UNPROCESSABLE_ENTITY;

/**
 * The status of an exception built without one: the `options.status` of the app handling the
 * request (`NestZodModule`'s interceptor opens its scope around the pipes, the handler and a
 * streamed body), else 422: in a guard or a middleware, which run before it, and outside a request.
 */
export function defaultValidationStatus(): number {
  return currentRequest()?.options.status ?? VALIDATION_STATUS;
}

/** Exceptions given a status explicitly: the filter answers with it, not with `options.status`. */
const explicitStatuses = new WeakSet<DtoValidationHttpException>();

/** The status `exception` was given explicitly, if any. */
export function explicitStatusOf(exception: DtoValidationHttpException): number | undefined {
  return explicitStatuses.has(exception) ? exception.getStatus() : undefined;
}

/**
 * Invalid input, as an `HttpException`: what `ZodValidationPipe` throws (unless
 * `exceptionFactory` says otherwise) and what `fieldError()` returns.
 *
 * `DtoValidationFilter` answers it with `{ error: { code: 'VALIDATION_FAILED', message?, details } }`
 * and the module's `options.status` (or the `status` given here), with messages in the
 * request's locale. Because it is an `HttpException`, a project's catch-all filter (`@Catch()`
 * extending `BaseExceptionFilter`) that runs first still answers with the status and the same
 * body (codes only, no messages), never with a 500.
 *
 * @example
 * throw new DtoValidationHttpException([{ field: 'email', code: 'EMAIL_TAKEN' }], undefined, 409);
 */
export class DtoValidationHttpException extends HttpException {
  override readonly name = 'DtoValidationHttpException';
  constructor(
    /** Why the input was rejected: one entry per issue. */
    readonly details: readonly IssueDetail[],
    /** The DTO the input was checked against, when there was one. */
    readonly dto?: string,
    /**
     * The status of the response; it wins over `options.status` and `exceptionFactory`. Without
     * it: the `options.status` of the app that answers (422 by default).
     */
    status?: number,
  ) {
    const body: ValidationErrorBody = { error: { code: ErrorCode.VALIDATION_FAILED, details } };
    super(body, status ?? defaultValidationStatus());
    if (status !== undefined) explicitStatuses.add(this);
    const where = dto === undefined ? '' : ` for ${dto}`;
    this.message = `Validation failed${where}: ${describeIssues(details)}`;
  }
}

/**
 * A validation error found by a service, answered like one from the pipe: e.g. an email that
 * is already taken. `field: null` is an error of the whole input. It is answered with the
 * `options.status` of the app that handles the request (422 by default); with `exceptionFactory`,
 * with what the factory builds, as for the pipe.
 *
 * @example
 * if (await this.users.exists(body.email)) throw fieldError('email', 'EMAIL_TAKEN');
 * throw fieldError('quantity', 'OUT_OF_STOCK', { available: 3 });
 */
export function fieldError(
  field: string | null,
  code: string,
  params?: Readonly<Record<string, unknown>>,
): DtoValidationHttpException {
  return new DtoValidationHttpException([{ field, code, ...(params ? { params } : {}) }]);
}
