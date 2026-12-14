import { RequestMethod } from '@nestjs/common';
import type { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { type AnyClass, prototypeOf } from '../core/metadata.js';
import {
  isPassthrough,
  isRawResponseKey,
  modulePathOf,
  requestMethodOf,
  routeArgsOf,
  routePathOf,
  versionOf,
} from './nest-internals.js';

/** A controller method that handles a route. */
export interface Route {
  readonly controller: AnyClass;
  /** The method's name on the controller. */
  readonly method: string;
  /** The method itself: route decorators store their metadata on it. */
  readonly handler: object;
  readonly verb: RequestMethod;
  /** E.g. `JobsController.create`. */
  readonly name: string;
  /**
   * E.g. `POST /jobs` or `POST /admin/jobs (version 2)`: with the `RouterModule` path and the
   * version, without the global prefix (it is set on the app after the routes are bound).
   */
  readonly endpoint: string;
}

/** The method name of each handler the binder bound: a method-wrapping decorator renames the function. */
const methodNames = new WeakMap<object, string>();

/** Remembers the method name of `route`'s handler, for `methodNameOf`. */
export function rememberRoute(route: Route): void {
  methodNames.set(route.handler, route.method);
}

/**
 * The name of the controller method `handler` is, as the binder found it. A decorator that wraps
 * the method (`descriptor.value = function traced() {…}`) leaves the function another `name`, so
 * the function's own name is only the fallback, for an app without `NestZodModule`.
 */
export function methodNameOf(handler: object & { readonly name: string }): string {
  return methodNames.get(handler) ?? handler.name;
}

/** What `discoverRoutes` gets from Nest's `DiscoveryService`. */
type ControllerWrapper = ReturnType<DiscoveryService['getControllers']>[number];

/**
 * Every route of every controller in the app, inherited methods included. A controller
 * registered in two modules is listed once. `applicationId` (of the `ModulesContainer`) finds
 * the paths `RouterModule.register()` gave the controllers' modules.
 */
export function discoverRoutes(discovery: DiscoveryService, scanner: MetadataScanner, applicationId?: string): Route[] {
  const controllers = new Map<AnyClass, string | undefined>();
  for (const wrapper of discovery.getControllers()) {
    const controller: unknown = wrapper.metatype;
    if (typeof controller !== 'function' || controllers.has(controller as AnyClass)) continue;
    controllers.set(controller as AnyClass, modulePath(wrapper, applicationId));
  }
  return [...controllers].flatMap(([controller, prefix]) =>
    scanner
      .getAllMethodNames(prototypeOf(controller))
      .map((method) => routeOf(controller, method, prefix))
      .filter((route) => route !== undefined),
  );
}

function modulePath(wrapper: ControllerWrapper, applicationId: string | undefined): string | undefined {
  const module: unknown = (wrapper as { readonly host?: { readonly metatype?: unknown } }).host?.metatype;
  if (applicationId === undefined || typeof module !== 'function') return undefined;
  return modulePathOf(module, applicationId);
}

function routeOf(controller: AnyClass, method: string, prefix: string | undefined): Route | undefined {
  // `MetadataScanner` lists only methods, so this is a function.
  const handler = Reflect.get(prototypeOf(controller), method) as object;
  const path = routePathOf(handler);
  if (path === undefined) return undefined;
  const verb = requestMethodOf(handler) ?? RequestMethod.GET;
  const version = describeVersion(versionOf(handler) ?? versionOf(controller));
  return {
    controller,
    method,
    handler,
    verb,
    name: `${controller.name}.${method}`,
    endpoint: `${RequestMethod[verb]} ${joinPath(prefix, routePathOf(controller), path)}${version}`,
  };
}

/** `('jobs', ':id')` → `/jobs/:id`; of several paths, the first. */
function joinPath(...parts: readonly unknown[]): string {
  const segments = parts
    .map((part) => (Array.isArray(part) ? (part as readonly unknown[])[0] : part))
    .filter((part) => typeof part === 'string')
    .flatMap((part) => part.split('/'))
    .filter(Boolean);
  return `/${segments.join('/')}`;
}

/** `' (version 2)'`, `' (versions 1, 2)'`, `' (version neutral)'`, or `''` without a version. */
function describeVersion(version: unknown): string {
  if (version === undefined) return '';
  const versions = (Array.isArray(version) ? (version as readonly unknown[]) : [version]).map((value) =>
    typeof value === 'symbol' ? 'neutral' : String(value),
  );
  return ` (${versions.length > 1 ? 'versions' : 'version'} ${versions.join(', ')})`;
}

/** True when the handler writes the response itself (`@Res()` / `@Next()` without `passthrough`). */
export function usesRawResponse(controller: object, method: string): boolean {
  const raw = Object.keys(routeArgsOf(controller, method)).some(isRawResponseKey);
  return raw && !isPassthrough(controller, method);
}
