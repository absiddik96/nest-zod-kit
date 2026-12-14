import { Logger } from '@nestjs/common';
import type { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { isRedirect, isRender, isSse, responseHeadersOf, returnTypeOf } from './nest-internals.js';
import { documentRoute, type Swagger } from './openapi.js';
import type { ResolvedNestZodOptions } from './options.js';
import { guardNonJsonBody } from './non-json-guard.js';
import { keepAllowlistInnermost } from './response-interceptor.js';
import { unvalidatedDtoArgs } from './passed-through-args.js';
import { getReturns, type ReturnsSpec } from './returns.js';
import { bindRouteArgs } from './route-args.js';
import { discoverRoutes, rememberRoute, type Route, usesRawResponse } from './routes.js';
import { buildAtStartup } from './startup-build.js';
import { mapStreamErrorsInnermost } from './stream-errors.js';
import { byteStreamTypeOf } from './streaming.js';
import { type BinderReport, LOGGER_CONTEXT, type RouteViolation } from './tokens.js';

/**
 * Prepares every controller route when the app is created (a provider of `NestZodModule`,
 * so it runs inside `NestFactory.create()` / `Test…compile()`, before routes are registered
 * and before `SwaggerModule.createDocument()`):
 *
 * 1. Binds `@Dto` schemas to body/query/param arguments (`bindRouteArgs`).
 * 2. Builds every DTO a route uses in full (request and `@Returns` response schemas), so a
 *    broken nested DTO stops the app now, not on the first request.
 * 3. Keeps each `@Returns` interceptor the innermost one of its handler.
 * 4. Reports arguments without a schema (`onMissingSchema`) and routes without `@Returns`
 *    (`onMissingReturns`): one error listing all of them, or warnings. Warns about arguments of
 *    Nest's own pass-through decorators (`@Cookies()`, `@Headers()`, …) typed with a `@Dto` class.
 *    A route without `@Returns` that the report lets through because of what it declares (a body
 *    that is not JSON, or a `: StreamableFile` / `: Response` return type) gets a check per request
 *    instead (`NonJsonBodyGuard`): a value with fields it returns is reported then. The report is
 *    advice; the per-request check is what enforces it. Any other route without `@Returns` gets
 *    `StreamErrorMapper` as its innermost interceptor, for the errors of a stream it returns.
 * 5. When `@nestjs/swagger` is installed: documents each `@Returns` response and the
 *    validation error response (`documentRoute`); with `exceptionFactory`, its status and a
 *    description only, since the body is the app's own.
 */
export class SchemaBinder implements BinderReport {
  private static readonly logger = new Logger(LOGGER_CONTEXT);
  readonly violations: RouteViolation[] = [];

  constructor(
    private readonly options: ResolvedNestZodOptions,
    /** The app's `ModulesContainer.applicationId`, to find `RouterModule` paths. */
    private readonly applicationId?: string,
  ) {}

  /** Runs the binder. `swagger` is the `@nestjs/swagger` module, when installed. */
  bind(discovery: DiscoveryService, scanner: MetadataScanner, swagger: Swagger | undefined): this {
    for (const route of discoverRoutes(discovery, scanner, this.applicationId)) this.bindRoute(route, swagger);
    this.report();
    return this;
  }

  private bindRoute(route: Route, swagger: Swagger | undefined): void {
    rememberRoute(route);
    const { validates, violations, dtos } = bindRouteArgs(route);
    this.violations.push(...violations, ...unvalidatedDtoArgs(route));
    const usedBy = `${route.endpoint} (${route.name})`;
    for (const dto of dtos) buildAtStartup(dto, 'request', usedBy);
    const returns = getReturns(route.handler);
    if (returns) this.prepareReturns(route, returns, usedBy);
    const missing = this.missingReturns(route, returns);
    if (missing) this.violations.push(missing);
    if (!swagger) return;
    const { status: errorStatus, exceptionFactory } = this.options;
    const customErrors = exceptionFactory !== undefined;
    documentRoute(swagger, route, { returns, validates, errorStatus, customErrors, run: this });
  }

  private prepareReturns(route: Route, returns: ReturnsSpec, usedBy: string): void {
    if (returns.dto) buildAtStartup(returns.dto, 'response', usedBy);
    keepAllowlistInnermost(route.handler, returns);
  }

  /** A route without `@Returns` whose result Nest sends as a JSON body. */
  private missingReturns(route: Route, returns: ReturnsSpec | undefined): RouteViolation | undefined {
    if (returns || sendsNoBodyOfTheResult(route)) return undefined;
    const declared = declaredNonJsonBodyOf(route);
    if (declared !== undefined) {
      guardNonJsonBody(route.handler, declared);
      return undefined;
    }
    mapStreamErrorsInnermost(route.handler);
    if (this.options.onMissingReturns === 'ignore') return undefined;
    return {
      kind: 'missing-returns',
      handler: route.name,
      route: route.endpoint,
      message: `${route.endpoint} (${route.name}) has no @Returns, so its response is not checked and may leak fields. Add @Returns(Dto), @Returns([Dto]) or @Returns(null).`,
    };
  }

  /** Throws one error listing every violation its option makes fatal; warns about the rest. */
  private report(): void {
    const fatal = this.violations.filter((violation) => this.isFatal(violation));
    for (const violation of this.violations) {
      if (!fatal.includes(violation)) SchemaBinder.logger.warn(violation.message);
    }
    if (fatal.length === 0) return;
    const list = fatal.map((violation) => `  - ${violation.message}`).join('\n');
    throw new Error(`nest-zod-kit: ${String(fatal.length)} route problem(s) found at startup:\n${list}`);
  }

  private isFatal(violation: RouteViolation): boolean {
    if (violation.kind === 'unvalidated-dto') return false;
    const mode = violation.kind === 'missing-schema' ? this.options.onMissingSchema : this.options.onMissingReturns;
    return mode === 'throw';
  }
}

/**
 * Nest's own route metadata says the result is never sent as a JSON body: the handler writes the
 * response itself (`@Res()` without `passthrough`: the result is ignored), streams events
 * (`@Sse()`: the result is the event stream), redirects (`@Redirect()`: the result is the target)
 * or renders a view (`@Render('template')`: the result is the template's locals). Such a route
 * needs no `@Returns` and gets no per-request check.
 */
function sendsNoBodyOfTheResult(route: Route): boolean {
  return (
    usesRawResponse(route.controller, route.method) ||
    isSse(route.handler) ||
    isRedirect(route.handler) ||
    isRender(route.handler)
  );
}

/**
 * What a route declares that makes it send something other than JSON, as the per-request check
 * names it: `Content-Type text/csv` for a non-JSON `@Header('Content-Type', …)`, else `return type
 * StreamableFile` / `return type Response` for a declared body of bytes; `undefined` otherwise.
 * Both are only declarations (a cast or an `any` can return an object), hence the check.
 */
function declaredNonJsonBodyOf(route: Route): string | undefined {
  const contentType = nonJsonContentTypeOf(route.handler);
  if (contentType !== undefined) return `Content-Type ${contentType}`;
  const byteType = byteStreamTypeOf(returnTypeOf(route.controller, route.method));
  return byteType === undefined ? undefined : `return type ${byteType}`;
}

/**
 * The media type of `@Header('Content-Type', type)` when it is not JSON (`text/plain`, `text/csv`,
 * `text/html`); `undefined` otherwise. Nest sets the headers in order, so the last `Content-Type`
 * wins. Any type that contains `json` (`application/json`, `text/json`, `…+json`) is JSON, as for
 * Fastify; a value Nest computes per request (a function) or an empty one cannot be told at
 * startup, so it counts as JSON.
 */
function nonJsonContentTypeOf(handler: object): string | undefined {
  const value = responseHeadersOf(handler).findLast(({ name }) => name.toLowerCase() === 'content-type')?.value;
  if (typeof value !== 'string') return undefined;
  const type = value.replace(/;.*$/s, '').trim().toLowerCase();
  return type === '' || type.includes('json') ? undefined : type;
}
