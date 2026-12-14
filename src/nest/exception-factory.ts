import { DtoValidationError } from '../core/parse.js';
import { isObject } from '../core/values.js';
import type { NestZodModuleOptions } from './options.js';
import { currentRequest } from './request-scope.js';
import { DtoValidationHttpException, explicitStatusOf } from './validation-exception.js';

/** A validation error the package answers: from the pipe, `fieldError()` or `parseDto`. */
export type ValidationException = DtoValidationError | DtoValidationHttpException;

/** The project's `exceptionFactory`. */
export type ExceptionFactory = NonNullable<NestZodModuleOptions['exceptionFactory']>;

/**
 * What `exceptionFactory` built, or the error it declined to build for (it returned `undefined`):
 * the filter must not run it a second time on an error the interceptor already handed to it. Weak,
 * one entry per exception object.
 */
const factoryApplied = new WeakSet<object>();

/** True for a `DtoValidationHttpException` or a `DtoValidationError`. */
export function isValidationException(error: unknown): error is ValidationException {
  return error instanceof DtoValidationHttpException || error instanceof DtoValidationError;
}

/**
 * True for a validation error `exceptionFactory` has yet to build the reply of: a pipe error, a
 * `fieldError()`, a `parseDto` error, or any `DtoValidationHttpException` built without a status.
 * One given a status explicitly (`new DtoValidationHttpException(details, dto, 409)`, a subclass
 * that passes one) keeps its status and body, and one the factory already had its say on is not
 * built again.
 */
export function awaitsFactory(error: unknown): error is ValidationException {
  if (!isObject(error) || factoryApplied.has(error)) return false;
  if (error instanceof DtoValidationHttpException) return explicitStatusOf(error) === undefined;
  return error instanceof DtoValidationError;
}

/**
 * Turns an error that awaits `factory` into what it builds (see `buildWithFactory`); passes any
 * other error. `undefined` without a factory.
 */
export function factoryMapper(factory: ExceptionFactory | undefined): ((error: unknown) => unknown) | undefined {
  if (!factory) return undefined;
  return (error) => (awaitsFactory(error) ? buildWithFactory(factory, error) : error);
}

/**
 * `factoryMapper` of the `exceptionFactory` of the app handling the request (HTTP), for a stream
 * the handler returned: mapped where it is made, the innermost interceptor, its errors still reach
 * the factory when an interceptor of the project wraps or pipes the stream afterwards.
 */
export function requestFactoryMapper(): ((error: unknown) => unknown) | undefined {
  return factoryMapper(currentRequest()?.options.exceptionFactory);
}

/**
 * What `factory` builds for `exception`, or `exception` itself when it returns `undefined` or
 * `null`, marked so that no filter runs the factory on it again. What the factory throws is thrown.
 */
export function buildWithFactory(factory: ExceptionFactory, exception: ValidationException): unknown {
  const built = factory(exception.details, exception.dto) ?? exception;
  if (isObject(built)) factoryApplied.add(built);
  return built;
}
