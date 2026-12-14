import { AsyncLocalStorage } from 'node:async_hooks';
import type { ResolvedNestZodOptions } from './options.js';

/** What a request's scope knows: the app that handles it. */
export interface RequestContext {
  /** The options of the app that handles the request. */
  readonly options: ResolvedNestZodOptions;
}

const scope = new AsyncLocalStorage<RequestContext>();

/**
 * Runs `run` (a request: its pipes, its handler and the reading of a streamed body) in a scope of
 * its own. `NestZodModule`'s interceptor opens one for every request it handles, so the pipes, the
 * check of a route that declares a body other than JSON, and `fieldError()` know the app's options,
 * and a `ZodValidationPipe` that is not the module's knows that the module's pipe runs.
 */
export function runInRequestScope<T>(context: RequestContext, run: () => T): T {
  return scope.run({ options: context.options }, run);
}

/** The scope of the request being handled; `undefined` outside one (a guard, a pipe used on its own). */
export function currentRequest(): RequestContext | undefined {
  return scope.getStore();
}
