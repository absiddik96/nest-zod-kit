import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common';
import { map, type Observable } from 'rxjs';
import { streamWithErrors } from './checked-stream.js';
import { requestFactoryMapper } from './exception-factory.js';
import { interceptorsOf, setInterceptors } from './nest-internals.js';

/**
 * The innermost interceptor of a route without `@Returns` whose result Nest sends as JSON. The
 * errors of a stream the handler returns (an async generator, a `Readable`, a `ReadableStream`)
 * are mapped where the stream is made, with the `exceptionFactory` of the app handling the
 * request, as the `@Returns` check does: an interceptor of the project that wraps the stream
 * (`{ data: stream }`) or pipes it does not hide them from the factory and the project's filters.
 */
export class StreamErrorMapper implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return context.getType() === 'http' ? mapStreamErrors(next.handle()) : next.handle();
  }
}

/** `source` with the errors of a stream it gives mapped by the request's `exceptionFactory`, if any. */
export function mapStreamErrors(source: Observable<unknown>): Observable<unknown> {
  const mapError = requestFactoryMapper();
  if (!mapError) return source;
  return source.pipe(map((value: unknown) => streamWithErrors(value, mapError) ?? value));
}

const MAPPER = new StreamErrorMapper();

/** Makes a `StreamErrorMapper` the innermost interceptor of `handler` (the last of its `@UseInterceptors()`), once. */
export function mapStreamErrorsInnermost(handler: object): void {
  const interceptors = interceptorsOf(handler);
  if (interceptors.at(-1) === MAPPER) return;
  setInterceptors(handler, [...interceptors.filter((entry) => entry !== MAPPER), MAPPER]);
}
