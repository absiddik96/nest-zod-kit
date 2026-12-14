import { type ArgumentsHost, Catch, type ExceptionFilter, Inject, type INestApplicationContext } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import { DtoValidationError } from '../core/parse.js';
import { buildErrorBody } from './error-body.js';
import {
  awaitsFactory,
  buildWithFactory,
  isValidationException,
  type ValidationException,
} from './exception-factory.js';
import type { ResolvedNestZodOptions } from './options.js';
import { NEST_ZOD_OPTIONS } from './tokens.js';
import { DtoValidationHttpException, explicitStatusOf } from './validation-exception.js';

/** The status and body of a reply. */
interface Reply {
  readonly status: number;
  readonly body: unknown;
}

/**
 * Turns `DtoValidationHttpException` (from the pipe or `fieldError()`) and `DtoValidationError`
 * (from `parseDto` in a service) into the HTTP response
 * `{ error: { code: 'VALIDATION_FAILED', message?, details } }` with the configured status (422),
 * or the status a `DtoValidationHttpException` was given explicitly.
 *
 * With `exceptionFactory`, `NestZodModule`'s interceptor already turned the errors of the pipes,
 * the handler and its streamed body into what the factory builds. An error thrown where no
 * interceptor runs (a guard, a middleware) still reaches this filter: it is built with the factory
 * here, and the result is answered like Nest's `BaseExceptionFilter` answers it (an `HttpException`
 * with its status and body, anything else with 500). One given a status explicitly is answered as
 * it is, without the factory.
 *
 * HTTP only: in a gateway, a microservice or a resolver the exception is rethrown, as Nest's own
 * filter does for a context it does not answer. There, catch it in a filter of your own (or call
 * `safeParseDto` yourself) and send `details` in your transport's format.
 */
@Catch(DtoValidationHttpException, DtoValidationError)
export class DtoValidationFilter implements ExceptionFilter<ValidationException> {
  constructor(
    @Inject(NEST_ZOD_OPTIONS) private readonly options: ResolvedNestZodOptions,
    @Inject(HttpAdapterHost) private readonly adapterHost: HttpAdapterHost,
  ) {}

  catch(exception: ValidationException, host: ArgumentsHost): void {
    if (host.getType() !== 'http') throw exception;
    const http = host.switchToHttp();
    const adapter = this.adapterHost.httpAdapter;
    const response: unknown = http.getResponse();
    // A handler that already started its response (e.g. with `@Res()`) cannot get another one.
    if (adapter.isHeadersSent(response)) {
      adapter.end(response);
      return;
    }
    const answer = this.throughFactory(exception);
    if (!isValidationException(answer)) {
      // What the factory built (or threw), answered as Nest answers it after a pipe error.
      new BaseExceptionFilter(adapter).catch(answer, host);
      return;
    }
    const reply = this.replyTo(answer, http.getRequest());
    adapter.reply(response, reply.body, reply.status);
  }

  /** What `exceptionFactory` builds for an error that awaits it; the error itself otherwise. */
  private throughFactory(exception: ValidationException): unknown {
    const factory = this.options.exceptionFactory;
    if (!factory || !awaitsFactory(exception)) return exception;
    try {
      return buildWithFactory(factory, exception);
    } catch (error) {
      return error;
    }
  }

  private replyTo(exception: ValidationException, request: unknown): Reply {
    const explicit = exception instanceof DtoValidationHttpException ? explicitStatusOf(exception) : undefined;
    const body = buildErrorBody(exception.details, this.options.messages, request);
    return { status: explicit ?? this.options.status, body };
  }
}

/**
 * A `DtoValidationFilter` with the options of `app`'s `NestZodModule`, for
 * `app.useGlobalFilters()`. Nest checks global filters from the last registered to the first,
 * and those of `useGlobalFilters()` after the module's: list this one last so validation errors
 * keep their 422 body when the project has a catch-all `@Catch()` or an `@Catch(HttpException)`
 * filter of its own.
 *
 * @throws Error when the app does not import `NestZodModule`
 *
 * @example
 * const app = await NestFactory.create(AppModule);
 * app.useGlobalFilters(new AllExceptionsFilter(), validationFilter(app));
 */
export function validationFilter(app: INestApplicationContext): DtoValidationFilter {
  let options: ResolvedNestZodOptions;
  try {
    options = app.get<ResolvedNestZodOptions>(NEST_ZOD_OPTIONS, { strict: false });
  } catch (error) {
    throw new Error('nest-zod-kit: NestZodModule is not imported in this app.', { cause: error });
  }
  return new DtoValidationFilter(options, app.get(HttpAdapterHost, { strict: false }));
}
