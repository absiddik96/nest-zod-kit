import { HttpStatus, RequestMethod } from '@nestjs/common';
import type * as SwaggerModule from '@nestjs/swagger';
import { z } from 'zod';
import { VALIDATION_FAILED_COMPONENT } from '../core/dto-names.js';
import { ErrorCode } from '../core/errors.js';
import { prototypeOf } from '../core/metadata.js';
import { isRecord } from '../core/values.js';
import { httpCodeOf } from './nest-internals.js';
import { documentedResponseSchema, documentOwnSchema } from './openapi-schema.js';
import type { ReturnsSpec } from './returns.js';
import type { Route } from './routes.js';

/** The `@nestjs/swagger` module. */
export type Swagger = typeof SwaggerModule;

/** The value of the `SWAGGER_MODULE` provider. Internal. */
export interface SwaggerHolder {
  /** `@nestjs/swagger`, or `undefined` when it is not installed. */
  readonly swagger: Swagger | undefined;
}
type ResponseOptions = Parameters<Swagger['ApiResponse']>[0];
type Responses = Readonly<Record<string, unknown>>;

const CREATED: number = HttpStatus.CREATED;

/** What a route's OpenAPI responses are built from. */
interface RouteResponses {
  /** The route's `@Returns`, if any. */
  readonly returns: ReturnsSpec | undefined;
  /** True when the route validates input, so it can answer with a validation error. */
  readonly validates: boolean;
  /** The status of a validation error (`options.status`). */
  readonly errorStatus: number;
  /**
   * True when the module has an `exceptionFactory`: the app builds the validation error itself,
   * so its body is not documented (only the status, with a description saying so).
   */
  readonly customErrors?: boolean;
  /** The binder run documenting the route (one per app). */
  readonly run: object;
}

/** The validation error body, as OpenAPI documents it (component `ValidationFailedResponse`). */
const VALIDATION_FAILED_BODY = z
  .object({
    error: z.object({
      code: z.literal(ErrorCode.VALIDATION_FAILED),
      message: z.string().optional(),
      details: z.array(
        z.object({
          field: z.string().nullable(),
          code: z.string(),
          params: z.record(z.string(), z.unknown()).optional(),
          message: z.string().optional(),
        }),
      ),
    }),
  })
  .meta({ id: VALIDATION_FAILED_COMPONENT });
documentOwnSchema(VALIDATION_FAILED_BODY, {
  schema: () => VALIDATION_FAILED_BODY,
  origin: `the package's ${VALIDATION_FAILED_COMPONENT}`,
});

/**
 * Per handler: what the last binder run that documented it changed: the statuses it added, and the
 * generated entries it replaced (see `isGeneratedFor`), so another run can undo it.
 */
interface Change {
  readonly run: object;
  readonly statuses: Set<string>;
  readonly replaced: Record<string, unknown>;
}
const changes = new WeakMap<object, Change>();

/** Per binder run: the routes it documented, so `documentRoutesOf` can document them again. */
const runs = new WeakMap<
  object,
  { readonly swagger: Swagger; readonly route: Route; readonly responses: RouteResponses }[]
>();

/**
 * `@nestjs/swagger`, when the app has it installed (it is an optional peer dependency).
 * Only "`@nestjs/swagger` is not installed" counts as absent: any other failure while loading
 * it (a broken install, a missing dependency of its own) is thrown. `load` is for tests.
 */
export async function loadSwagger(
  load: () => Promise<Swagger> = () => import('@nestjs/swagger'),
): Promise<Swagger | undefined> {
  try {
    return await load();
  } catch (error) {
    if (isSwaggerNotFound(error)) return undefined;
    throw error;
  }
}

/**
 * The codes of an `import()` whose package or file does not exist: Node's own (`import()`), and
 * `require`'s, which Jest's module loader and webpack bundles use for `import()` too.
 */
const MODULE_NOT_FOUND: ReadonlySet<unknown> = new Set(['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND']);

/** True when the error says `@nestjs/swagger` itself is missing (not a dependency of its own). */
export function isSwaggerNotFound(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { readonly code?: unknown; readonly message?: unknown };
  return (
    MODULE_NOT_FOUND.has(code) &&
    typeof message === 'string' &&
    /^Cannot find (package|module) '@nestjs\/swagger'/.test(message)
  );
}

/**
 * Documents the route's `@Returns` response and its validation error response. A status the
 * route already documents with the user's own `@ApiResponse` is left as it is, and so is the
 * user's swagger metadata: `createOpenApiDocument` reports a `@Dto` class given where
 * `@nestjs/swagger` reads classes itself (`@ApiResponse({ type: Dto })`, …). The exception is the
 * success entry the `@nestjs/swagger` CLI plugin writes from the return type (`find():
 * Promise<User>`): it is replaced by the `@Returns` response (see `isGeneratedFor`).
 *
 * The metadata lives on the handler, which every app in the process shares: a run replaces what
 * another app's run added, and `createOpenApiDocument` documents the app's own routes again
 * (`documentRoutesOf`) right before it builds the document.
 */
export function documentRoute(swagger: Swagger, route: Route, responses: RouteResponses): void {
  const documented = runs.get(responses.run) ?? [];
  documented.push({ swagger, route, responses });
  runs.set(responses.run, documented);
  apply(swagger, route, responses);
}

/** Documents again every route the binder run `run` documented, with its own options. */
export function documentRoutesOf(run: object): void {
  for (const { swagger, route, responses } of runs.get(run) ?? []) apply(swagger, route, responses);
}

function apply(swagger: Swagger, route: Route, responses: RouteResponses): void {
  const previous = changes.get(route.handler);
  if (previous && previous.run !== responses.run) undo(swagger, route.handler, previous);
  const change: Change =
    previous?.run === responses.run ? previous : { run: responses.run, statuses: new Set(), replaced: {} };
  changes.set(route.handler, change);
  const descriptor: TypedPropertyDescriptor<unknown> = { value: route.handler };
  const add = (options: ResponseOptions): void => {
    const status = String(options.status);
    // Added by this run already (a handler two controllers share).
    if (change.statuses.has(status)) return;
    const documented = (Reflect.getMetadata(swagger.DECORATORS.API_RESPONSE, route.handler) ?? {}) as Responses;
    // The user's own response.
    if (status in documented) return;
    const description = descriptionOf(change.replaced[status]);
    const response = description === undefined ? options : { ...options, description };
    swagger.ApiResponse(response)(prototypeOf(route.controller), route.method, descriptor);
    change.statuses.add(status);
  };
  if (responses.returns) {
    const options = returnsResponse(route, responses.returns);
    const target = { dto: responses.returns.dto, statuses: [String(options.status), String(verbStatus(route))] };
    Object.assign(change.replaced, takeGenerated(swagger, route.handler, target));
    add(options);
  }
  if (responses.validates) add(validationResponse(responses));
}

/** The `@Returns` DTO, and the statuses the CLI plugin can give its entry. */
interface ReturnsTarget {
  readonly dto: ReturnsSpec['dto'];
  /**
   * The `@Returns` status, and the verb's default one: the plugin reads a `@HttpCode` written in
   * the source, not the one `@Returns(Dto, status)` sets.
   */
  readonly statuses: readonly string[];
}

/**
 * Removes the success entries the `@nestjs/swagger` CLI plugin writes from the return type, and
 * returns them, by status, for `undo` (see `isGeneratedFor`).
 */
function takeGenerated(swagger: Swagger, handler: object, target: ReturnsTarget): Responses {
  const key = swagger.DECORATORS.API_RESPONSE;
  const current = (Reflect.getMetadata(key, handler) ?? {}) as Responses;
  const entries = Object.entries(current);
  const generated = entries.filter(([status, entry]) => isGeneratedFor(entry, status, target));
  if (generated.length > 0) {
    Reflect.defineMetadata(key, Object.fromEntries(entries.filter((entry) => !generated.includes(entry))), handler);
  }
  return Object.fromEntries(generated);
}

/**
 * An entry the CLI plugin could have written from the return type, at a status it can give it
 * (see `ReturnsTarget`), with no schema of its own: its `type` is the `@Returns` DTO, or `Object`
 * (`any`, `unknown`, a `Record` or an interface), `[Dto]` and `[Object]` too; or it has neither a
 * type nor a description (`void`, an object literal, a generator). An entry at another status is
 * your own.
 */
function isGeneratedFor(entry: unknown, status: string, target: ReturnsTarget): boolean {
  if (!/^2\d\d$/.test(status) || !target.statuses.includes(status) || !isRecord(entry)) return false;
  if (entry.schema !== undefined || entry.content !== undefined || entry.standardSchema !== undefined) return false;
  if (entry.type === undefined) return !entry.description;
  return entry.type === target.dto || entry.type === Object;
}

/** A replaced entry's own description (the CLI plugin takes it from the handler's comment). */
function descriptionOf(entry: unknown): string | undefined {
  return isRecord(entry) && typeof entry.description === 'string' && entry.description !== ''
    ? entry.description
    : undefined;
}

/** The status and body of a validation error; with an `exceptionFactory`, the body is the app's own. */
function validationResponse(responses: RouteResponses): ResponseOptions {
  if (responses.customErrors === true) {
    return {
      status: responses.errorStatus,
      description:
        "Validation failed. The body (and the status, when it sets one) comes from the app's exceptionFactory.",
    };
  }
  return {
    status: responses.errorStatus,
    description: 'Validation failed',
    standardSchema: VALIDATION_FAILED_BODY as never,
  };
}

/** Undoes what another binder run did to a handler's responses. */
function undo(swagger: Swagger, handler: object, change: Change): void {
  const key = swagger.DECORATORS.API_RESPONSE;
  const current = (Reflect.getMetadata(key, handler) ?? {}) as Responses;
  const kept = Object.entries(current).filter(([status]) => !change.statuses.has(status));
  Reflect.defineMetadata(key, { ...Object.fromEntries(kept), ...change.replaced }, handler);
}

function returnsResponse(route: Route, returns: ReturnsSpec): ResponseOptions {
  // The status Nest answers with: `@Returns(Dto, status)` sets it through `@HttpCode`, and when
  // both decorators are written, the upper one wins at runtime, so the docs follow `@HttpCode`.
  const status = httpCodeOf(route.handler) ?? verbStatus(route);
  if (returns.dto === null) return { status, description: 'No content' };
  return {
    status,
    description: status === CREATED ? 'Created' : 'OK',
    standardSchema: documentedResponseSchema(returns.dto) as never,
    ...(returns.isArray ? { isArray: true } : {}),
  };
}

/** The status Nest answers a route with when nothing sets one: 201 for `POST`, else 200. */
function verbStatus(route: Route): number {
  return route.verb === RequestMethod.POST ? CREATED : HttpStatus.OK;
}
