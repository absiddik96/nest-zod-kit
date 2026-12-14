/**
 * Every Nest internal this package depends on, in one place.
 *
 * The binder reads and rewrites the route metadata that Nest's own decorators write
 * (`@Body()`, `@Get()`, `@HttpCode()`, `@Res()`, `@UseInterceptors()`, …). Nest does not export
 * these metadata keys or the `RouteParamtypes` enum from `@nestjs/common`'s public entry; they
 * come from `@nestjs/common/internal`, the entry Nest's own packages use. Keeping every such
 * import and every assumption about their shape (such as the `"<paramtype>:<index>"` key format)
 * in this file means a Nest release that changes them breaks this one file, and
 * `test/nest/nest-internals.test.ts` says so loudly.
 */
import type { RequestMethod } from '@nestjs/common';
import {
  HEADERS_METADATA,
  HTTP_CODE_METADATA,
  INTERCEPTORS_METADATA,
  METHOD_METADATA,
  MODULE_PATH,
  PARAMTYPES_METADATA,
  PATH_METADATA,
  REDIRECT_METADATA,
  RENDER_METADATA,
  RESPONSE_PASSTHROUGH_METADATA,
  ROUTE_ARGS_METADATA,
  RouteParamtypes,
  SSE_METADATA,
  VERSION_METADATA,
} from '@nestjs/common/internal';
import { isObject } from '../core/values.js';

/** One entry of a handler's route-argument metadata, as `@Body()`, `@Query('x')`, … write it. */
export interface RouteArg {
  readonly index: number;
  readonly data?: unknown;
  readonly schema?: unknown;
  readonly [key: string]: unknown;
}

/** A handler's route arguments, keyed `"<paramtype>:<index>"` (custom decorators: `"<id>__customRouteArgs__:<index>"`). */
export type RouteArgs = Readonly<Record<string, RouteArg>>;

/** The argument kinds the pipe validates. Everything else reaches the pipe as `'custom'`. */
export type ValidatedParamtype = 'body' | 'query' | 'param';

const VALIDATED: Readonly<Partial<Record<string, ValidatedParamtype>>> = {
  [RouteParamtypes.BODY]: 'body',
  [RouteParamtypes.QUERY]: 'query',
  [RouteParamtypes.PARAM]: 'param',
};

const RAW_RESPONSE: ReadonlySet<string> = new Set([String(RouteParamtypes.RESPONSE), String(RouteParamtypes.NEXT)]);

/**
 * Nest's own argument decorators whose arguments reach the pipe as `'custom'` (or not at all): a
 * `@Dto` type on them is never applied. Only a `schema` in their metadata is validated.
 */
const PASSED_THROUGH: Readonly<Partial<Record<string, string>>> = {
  [RouteParamtypes.HEADERS]: 'Headers',
  [RouteParamtypes.SESSION]: 'Session',
  [RouteParamtypes.FILE]: 'UploadedFile',
  [RouteParamtypes.FILES]: 'UploadedFiles',
  [RouteParamtypes.HOST]: 'HostParam',
  [RouteParamtypes.IP]: 'Ip',
  [RouteParamtypes.RAW_BODY]: 'RawBody',
  [RouteParamtypes.COOKIES]: 'Cookies',
  [RouteParamtypes.SIGNED_COOKIES]: 'SignedCookies',
};

/** `"3:0"` → `"3"`. */
function paramtypeOfKey(key: string): string {
  return key.replace(/:.*$/s, '');
}

/** `'body'` for the key of a `@Body()` argument, `undefined` for arguments the pipe does not validate. */
export function validatedParamtype(key: string): ValidatedParamtype | undefined {
  return VALIDATED[paramtypeOfKey(key)];
}

/** `'Cookies'` for the key of a `@Cookies()` argument; `undefined` unless it is one of `PASSED_THROUGH`. */
export function passedThroughDecorator(key: string): string | undefined {
  return PASSED_THROUGH[paramtypeOfKey(key)];
}

/** True for the key of a `@Res()` or `@Next()` argument. */
export function isRawResponseKey(key: string): boolean {
  return RAW_RESPONSE.has(paramtypeOfKey(key));
}

/**
 * The class the parameter decorators of `method` stored their metadata on, found as Nest finds
 * it (`getParamsHost` in `@nestjs/core/helpers/class-ref-registry.js`): the `constructor` of the
 * controller's prototype when that class has the very same method, otherwise the controller.
 * For an ordinary class both are the controller. They differ for a class a class decorator
 * wrapped in a `Proxy` (its prototype's `constructor` is the wrapped class) and for a class a
 * mixin helper built by copying another class's methods together with `constructor`. Reading
 * the metadata anywhere else would miss the arguments Nest passes to the pipe.
 */
export function paramsHostOf(controller: object, method: string): object {
  const prototype: unknown = Reflect.get(controller, 'prototype');
  if (!isObject(prototype)) return controller;
  const host: unknown = prototype.constructor;
  if (typeof host !== 'function') return controller;
  const hostPrototype: unknown = Reflect.get(host, 'prototype');
  return isObject(hostPrototype) && hostPrototype[method] === prototype[method] ? host : controller;
}

/** The route arguments of `method` of `controller` (inherited ones included), where Nest reads them. */
export function routeArgsOf(controller: object, method: string): RouteArgs {
  return (Reflect.getMetadata(ROUTE_ARGS_METADATA, paramsHostOf(controller, method), method) ?? {}) as RouteArgs;
}

/** True when the class Nest reads the route arguments of `method` from holds them itself (not a base class). */
export function ownsRouteArgs(controller: object, method: string): boolean {
  return Reflect.hasOwnMetadata(ROUTE_ARGS_METADATA, paramsHostOf(controller, method), method);
}

/** Replaces the route arguments of `method` where Nest reads them (a base class keeps its own). */
export function setRouteArgs(controller: object, method: string, args: RouteArgs): void {
  Reflect.defineMetadata(ROUTE_ARGS_METADATA, args, paramsHostOf(controller, method), method);
}

/**
 * The parameter types TypeScript emitted for `method` (`emitDecoratorMetadata`), read like Nest
 * reads them: on the prototype of the params host, then on the controller's own prototype.
 * Empty without them.
 */
export function paramTypesOf(controller: object, method: string): readonly unknown[] {
  return (designMetadataOf(controller, method, PARAMTYPES_METADATA) ?? []) as readonly unknown[];
}

/** The return type TypeScript emitted for `method` (`emitDecoratorMetadata`), if any. */
export function returnTypeOf(controller: object, method: string): unknown {
  return designMetadataOf(controller, method, 'design:returntype');
}

/** `design:*` metadata lives on the prototype that declared the method. */
function designMetadataOf(controller: object, method: string, key: string): unknown {
  for (const owner of [paramsHostOf(controller, method), controller]) {
    const prototype: unknown = Reflect.get(owner, 'prototype');
    const value: unknown = isObject(prototype) ? Reflect.getMetadata(key, prototype, method) : undefined;
    if (value !== undefined) return value;
  }
  return undefined;
}

/** The path of `@Controller(path)` or of `@Get(path)` / `@Post(path)` …; `undefined` when it is not a route. */
export function routePathOf(target: object): string | readonly string[] | undefined {
  return Reflect.getMetadata(PATH_METADATA, target) as string | readonly string[] | undefined;
}

/** The HTTP method of a route handler. */
export function requestMethodOf(handler: object): RequestMethod | undefined {
  return Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
}

/** The status set with `@HttpCode()`. */
export function httpCodeOf(handler: object): number | undefined {
  return Reflect.getMetadata(HTTP_CODE_METADATA, handler) as number | undefined;
}

/** True for an `@Sse()` handler. */
export function isSse(handler: object): boolean {
  return Reflect.getMetadata(SSE_METADATA, handler) === true;
}

/** True for a `@Redirect()` handler: Nest reads its result as the redirect target. */
export function isRedirect(handler: object): boolean {
  return Reflect.getMetadata(REDIRECT_METADATA, handler) !== undefined;
}

/**
 * True for a `@Render()` handler with a template: Nest renders it with the handler's result.
 * Nest checks the template for truthiness, so `@Render('')` sends the result as JSON.
 */
export function isRender(handler: object): boolean {
  return Boolean(Reflect.getMetadata(RENDER_METADATA, handler));
}

/** A response header set with `@Header(name, value)`; `value` may be a function Nest calls per request. */
export interface ResponseHeader {
  readonly name: string;
  readonly value: unknown;
}

/** The headers of `@Header()` on a handler. */
export function responseHeadersOf(handler: object): readonly ResponseHeader[] {
  return (Reflect.getMetadata(HEADERS_METADATA, handler) ?? []) as readonly ResponseHeader[];
}

/** True when `@Res({ passthrough: true })` / `@Next({ passthrough: true })` leaves the response to Nest. */
export function isPassthrough(controller: object, method: string): boolean {
  return Boolean(Reflect.getMetadata(RESPONSE_PASSTHROUGH_METADATA, paramsHostOf(controller, method), method));
}

/** The version of `@Version()` on a handler or of `@Controller({ version })` on a class. */
export function versionOf(target: object): unknown {
  return Reflect.getMetadata(VERSION_METADATA, target);
}

/** The path `RouterModule.register()` gives a module in the app with `applicationId`. */
export function modulePathOf(module: object, applicationId: string): string | undefined {
  return Reflect.getMetadata(MODULE_PATH + applicationId, module) as string | undefined;
}

/** The interceptors of `@UseInterceptors()` on a handler, outermost first. */
export function interceptorsOf(handler: object): readonly unknown[] {
  return (Reflect.getMetadata(INTERCEPTORS_METADATA, handler) ?? []) as readonly unknown[];
}

/** Replaces the interceptors of a handler (outermost first). */
export function setInterceptors(handler: object, interceptors: readonly unknown[]): void {
  Reflect.defineMetadata(INTERCEPTORS_METADATA, interceptors, handler);
}
