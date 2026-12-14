import { type CallHandler, type ExecutionContext, Inject, Injectable, type NestInterceptor } from '@nestjs/common';
import { catchError, map, Observable, throwError } from 'rxjs';
import { streamWithErrors } from './checked-stream.js';
import { factoryMapper } from './exception-factory.js';
import { assertResolvedOptions, type ResolvedNestZodOptions } from './options.js';
import { runInRequestScope } from './request-scope.js';
import { NEST_ZOD_OPTIONS } from './tokens.js';

/**
 * The transports whose replies `exceptionFactory` builds: HTTP, and GraphQL (Nest formats an
 * `HttpException` thrown by a resolver). A gateway or a microservice gets the validation error
 * itself: map it with an exception filter of your own.
 */
const FACTORY_TRANSPORTS: ReadonlySet<string> = new Set(['http', 'graphql']);

/**
 * The global interceptor of `NestZodModule`. Around every request it:
 *
 * - opens the request's scope (`runInRequestScope`) with the app's options: the module's pipe
 *   validates (another `ZodValidationPipe` passes values through), `fieldError()` takes the app's
 *   status, and the check of a route that declares a body other than JSON knows `onMissingReturns`;
 * - with `exceptionFactory`, on HTTP and GraphQL: turns every validation error that awaits it (a
 *   pipe error, a `fieldError()` or `parseDto` error thrown by the handler, a service it calls, an
 *   interceptor inside this one, or the async generator / stream the handler returned) into what
 *   the factory builds, before any exception filter sees it. The project's own filters
 *   (`@Catch(ApiError)`) then see the factory's exception, wherever the error came from. Guards and
 *   middleware run before any interceptor: `DtoValidationFilter` applies the factory to theirs.
 */
@Injectable()
export class ValidationInterceptor implements NestInterceptor {
  constructor(@Inject(NEST_ZOD_OPTIONS) private readonly options: ResolvedNestZodOptions) {
    assertResolvedOptions(options);
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const mapError = FACTORY_TRANSPORTS.has(context.getType())
      ? factoryMapper(this.options.exceptionFactory)
      : undefined;
    // Subscribed inside the scope, so the pipes and the handler run in it.
    return new Observable((subscriber) =>
      runInRequestScope({ options: this.options }, () => throughFactory(next.handle(), mapError).subscribe(subscriber)),
    );
  }
}

function throughFactory(
  source: Observable<unknown>,
  mapError: ((error: unknown) => unknown) | undefined,
): Observable<unknown> {
  if (!mapError) return source;
  return source.pipe(
    // A generator's code runs when Nest reads it, after this interceptor is done: its errors too.
    // A stream that an interceptor inside this one wrapped (`{ data: stream }`) or piped is mapped
    // where it was made: by the `@Returns` check, the non-JSON body check or, on any other route,
    // `StreamErrorMapper` (`requestFactoryMapper`).
    map((value: unknown) => streamWithErrors(value, mapError) ?? value),
    catchError((error: unknown) => throwError(() => mapError(error))),
  );
}
