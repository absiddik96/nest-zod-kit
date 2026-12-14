import { type CallHandler, type ExecutionContext, Logger, type NestInterceptor, StreamableFile } from '@nestjs/common';
import { map, type Observable } from 'rxjs';
import { types } from 'node:util';
import { isObject } from '../core/values.js';
import { checkedStream } from './checked-stream.js';
import { MissingReturnsError } from './errors.js';
import { requestFactoryMapper } from './exception-factory.js';
import { interceptorsOf, setInterceptors } from './nest-internals.js';
import type { ResolvedNestZodOptions } from './options.js';
import { currentRequest } from './request-scope.js';
import { methodNameOf } from './routes.js';
import { mapStreamErrors } from './stream-errors.js';
import { isStreamingBody, isWebResponse } from './streaming.js';
import { LOGGER_CONTEXT } from './tokens.js';

/** The routes each app has warned about already (by its options), so `'warn'` logs once per route. */
const warned = new WeakMap<ResolvedNestZodOptions, Set<string>>();

/**
 * The check of a route without `@Returns` that the startup check lets through because of what it
 * declares: a body that is not JSON (`@Header('Content-Type', 'text/csv')`) or a body of bytes (a
 * declared `: StreamableFile` / `: Response` return type). Such a route needs no `@Returns` at
 * startup, but a handler that returns a value that carries fields (see `carriesFields`), or streams
 * one, relies on something else (an interceptor, Nest's JSON) to send those fields, unchecked. That
 * is reported like a missing `@Returns`, by the `onMissingReturns` of the app handling the request:
 * `'throw'` answers 500 (`MissingReturnsError`), `'warn'` logs once per route and sends the result.
 * Strings, numbers, binary data, a `StreamableFile`, a web `Response`, arrays of strings, and
 * streams of them pass.
 *
 * The binder keeps it the innermost interceptor of the handler, so it sees what the handler
 * returned before any interceptor turns it into text. A stream keeps its kind (`checkedStream`),
 * and its errors are mapped by the request's `exceptionFactory` there, under `'ignore'` too.
 */
export class NonJsonBodyGuard implements NestInterceptor {
  private static readonly logger = new Logger(LOGGER_CONTEXT);

  constructor(
    /** What the route declares, e.g. `Content-Type text/csv` or `return type StreamableFile`. */
    readonly declared: string,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const options = currentRequest()?.options;
    if (context.getType() !== 'http' || !options) return next.handle();
    if (options.onMissingReturns === 'ignore') return mapStreamErrors(next.handle());
    const handler = `${context.getClass().name}.${methodNameOf(context.getHandler())}`;
    const report = { handler, options };
    return next.handle().pipe(map((value: unknown) => this.check(value, report)));
  }

  private check(value: unknown, report: Report): unknown {
    if (isStreamingBody(value)) {
      const check = (chunk: unknown): unknown => (carriesFields(chunk) ? this.violation(chunk, report) : chunk);
      return checkedStream(value, check, requestFactoryMapper()) ?? value;
    }
    return carriesFields(value) ? this.violation(value, report) : value;
  }

  private violation(value: unknown, { handler, options }: Report): unknown {
    const error = new MissingReturnsError(handler, this.declared);
    if (options.onMissingReturns === 'throw') {
      NonJsonBodyGuard.logger.error(error.message);
      throw error;
    }
    const routes = warned.get(options) ?? new Set<string>();
    warned.set(options, routes);
    if (!routes.has(handler)) NonJsonBodyGuard.logger.warn(error.message);
    routes.add(handler);
    return value;
  }
}

interface Report {
  readonly handler: string;
  readonly options: ResolvedNestZodOptions;
}

/**
 * True when `value` carries fields that something may serialize one by one: an object, a `Map`, a
 * class instance…, an array that holds one at any depth, or one with a `toJSON` of its own. Not: a
 * primitive, binary data (an `ArrayBuffer` or a view of one), a `Date`, a boxed string, number or
 * boolean, a `StreamableFile`, a web `Response`, or an array of only those (`['email', 'a@x.io']`,
 * rows of strings). Arrays are walked without recursion, each one once.
 */
export function carriesFields(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length > 0) {
    const current = pending.pop();
    if (!isObject(current) || seen.has(current)) continue;
    if (Object.hasOwn(current, 'toJSON')) return true;
    if (!Array.isArray(current)) {
      if (!isFieldless(current)) return true;
      continue;
    }
    seen.add(current);
    for (const item of current as readonly unknown[]) pending.push(item);
  }
  return false;
}

/**
 * An object that sends no fields of its own: bytes, a date, a boxed primitive, a file or a web
 * `Response`. An `ArrayBuffer`, a `DataView`, a date or a boxed primitive other than a string with a
 * key of its own (`Object.assign(new Date(), { password })`) is not. The keys of a typed array or a
 * boxed string are not looked at: there is one per index.
 */
function isFieldless(value: object): boolean {
  if (value instanceof StreamableFile || isWebResponse(value)) return true;
  if (types.isTypedArray(value) || types.isStringObject(value)) return true;
  const fieldlessKind =
    types.isDataView(value) || types.isAnyArrayBuffer(value) || types.isDate(value) || types.isBoxedPrimitive(value);
  return fieldlessKind && Object.keys(value).length === 0;
}

/**
 * Makes a `NonJsonBodyGuard` for `declared` the innermost interceptor of `handler` (the last of its
 * `@UseInterceptors()`), once: a handler shared by several routes or apps gets one.
 */
export function guardNonJsonBody(handler: object, declared: string): void {
  const interceptors = interceptorsOf(handler);
  const others = interceptors.filter((entry) => !(entry instanceof NonJsonBodyGuard));
  const guard = interceptors.find((entry) => entry instanceof NonJsonBodyGuard) ?? new NonJsonBodyGuard(declared);
  if (interceptors.at(-1) === guard) return;
  setInterceptors(handler, [...others, guard]);
}
