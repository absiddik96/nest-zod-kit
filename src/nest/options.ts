import { assertMaxDepth, DEFAULT_MAX_DEPTH } from '../core/depth.js';
import { assertMessagesOptions } from '../core/messages/locale.js';
import type { MessagesOptions } from '../core/messages/translate.js';
import type { ErrorsMode, IssueDetail } from '../core/types.js';
import { VALIDATION_STATUS } from './validation-exception.js';

/** Server-side messages for the HTTP error response. */
export interface NestZodMessagesOptions extends MessagesOptions {
  /**
   * Locale of a request, e.g. from the user's profile or a cookie.
   * When it returns `undefined`, `''` or anything but a string, or throws, the
   * `Accept-Language` header decides.
   */
  readonly resolveLocale?: (request: unknown) => string | undefined;
}

/** Options of `NestZodModule.forRoot()` / `forRootAsync()`. */
export interface NestZodModuleOptions {
  /** `'first'` (default): one issue per field. `'all'`: every issue. */
  readonly errors?: ErrorsMode;
  /** HTTP status of a validation error. Default `422`. */
  readonly status?: number;
  /**
   * How many levels of objects a request's body, query or param (or a `{ schema }` argument) may
   * hold, the root included: a whole number from 1 to 256, default 32. Deeper input is one
   * `TOO_DEEP` detail, found before it is parsed. A DTO's own `@Dto(name, { maxDepth })` wins.
   */
  readonly maxDepth?: number;
  /**
   * `false` (default): `details` carry codes and params only; the client translates them.
   * An object: each detail and the response get a `message` in the request's locale.
   */
  readonly messages?: false | NestZodMessagesOptions;
  /**
   * An HTTP `@Body()` / `@Query()` / `@Param()` argument (a whole object, or one field other
   * than a path param by name) whose type is not a `@Dto` class and that has no `schema`:
   * `'throw'` (default) stops the app at startup; `'warn'` logs it. Either way, a request
   * that reaches such an argument fails with `MissingSchemaError` (500), never unvalidated.
   */
  readonly onMissingSchema?: 'throw' | 'warn';
  /** A route without `@Returns`: `'warn'` (default) logs it at startup, `'throw'` stops the app, `'ignore'`. */
  readonly onMissingReturns?: 'throw' | 'warn' | 'ignore';
  /**
   * Builds the exception for invalid input, instead of `DtoValidationHttpException` (e.g. a
   * project's own `HttpException`), on HTTP and GraphQL. The module's interceptor throws what it
   * returns in place of a pipe error, or of a `fieldError()` / `parseDto` error from the handler, a
   * service, or the stream the handler returned, so the project's own filters see it;
   * `DtoValidationFilter` applies it to the errors of guards and middleware. A
   * `DtoValidationHttpException` given a status explicitly is not passed to it. Returning
   * `undefined` (or `null`) keeps the default.
   */
  readonly exceptionFactory?: (details: readonly IssueDetail[], dtoName: string | undefined) => unknown;
}

/** Options with their defaults applied: what `NEST_ZOD_OPTIONS` injects. */
export interface ResolvedNestZodOptions {
  /** `'first'` (default) or `'all'`: see `NestZodModuleOptions.errors`. */
  readonly errors: ErrorsMode;
  /** HTTP status of a validation error (422 by default). */
  readonly status: number;
  /** The depth limit of a parse (32 by default): see `NestZodModuleOptions.maxDepth`. */
  readonly maxDepth: number;
  /** `false` (default), or the server-side messages options. */
  readonly messages: false | NestZodMessagesOptions;
  /** `'throw'` (default) or `'warn'`: see `NestZodModuleOptions.onMissingSchema`. */
  readonly onMissingSchema: 'throw' | 'warn';
  /** `'warn'` (default), `'throw'` or `'ignore'`: see `NestZodModuleOptions.onMissingReturns`. */
  readonly onMissingReturns: 'throw' | 'warn' | 'ignore';
  /** The project's exception builder, when given. */
  readonly exceptionFactory?: NestZodModuleOptions['exceptionFactory'];
}

const RESOLVED_KEYS = ['errors', 'status', 'maxDepth', 'messages', 'onMissingSchema', 'onMissingReturns'] as const;

/**
 * Throws when `options`, as injected by `NEST_ZOD_OPTIONS`, lack a key `resolveOptions` always
 * sets: a test that overrides the token with a partial value (`useValue({})`) would otherwise
 * answer invalid input with the route's success status.
 */
export function assertResolvedOptions(options: ResolvedNestZodOptions): void {
  const missing = RESOLVED_KEYS.filter(
    (key) => (options as Partial<ResolvedNestZodOptions> | undefined)?.[key] === undefined,
  );
  if (missing.length === 0) return;
  throw new Error(
    `nest-zod-kit: NEST_ZOD_OPTIONS has no ${missing.join(', ')}: it holds the module's resolved options. ` +
      'To change them in a test, pass them to NestZodModule.forRoot({ … }) instead of overriding ' +
      'NEST_ZOD_OPTIONS with a partial value.',
  );
}

/**
 * `options` with their defaults applied.
 *
 * @throws Error for a `maxDepth` that is not a whole number from 1 to 256, or `messages` whose
 *   `locales` is not a list of locale strings or whose `defaultLocale` is not a locale string
 */
export function resolveOptions(options: NestZodModuleOptions = {}): ResolvedNestZodOptions {
  assertMaxDepth('NestZodModule options', options.maxDepth);
  if (options.messages) assertMessagesOptions(options.messages);
  return {
    errors: options.errors ?? 'first',
    status: options.status ?? VALIDATION_STATUS,
    maxDepth: options.maxDepth ?? DEFAULT_MAX_DEPTH,
    messages: options.messages ?? false,
    onMissingSchema: options.onMissingSchema ?? 'throw',
    onMissingReturns: options.onMissingReturns ?? 'warn',
    ...(options.exceptionFactory ? { exceptionFactory: options.exceptionFactory } : {}),
  };
}
