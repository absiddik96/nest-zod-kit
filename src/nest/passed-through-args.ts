import { isDto } from '../core/metadata.js';
import { describeArg } from './errors.js';
import { paramTypesOf, passedThroughDecorator, routeArgsOf } from './nest-internals.js';
import type { Route } from './routes.js';
import type { RouteViolation } from './tokens.js';

/**
 * The arguments of `route` that come from one of Nest's own decorators the pipe passes through
 * (`@Cookies()`, `@SignedCookies()`, `@Headers()`, `@UploadedFile()`, `@RawBody()`, …) and are
 * typed with a `@Dto` class but have no `schema`. Nest hands them to the pipe as `custom` (or not
 * at all), so the class is never applied: a reader of `@Cookies() cookies: CookieDto` would expect
 * it to be. Each is reported as an `unvalidated-dto` warning.
 */
export function unvalidatedDtoArgs(route: Route): RouteViolation[] {
  const types = paramTypesOf(route.controller, route.method);
  const args = Object.entries(routeArgsOf(route.controller, route.method)).sort(([, a], [, b]) => a.index - b.index);
  return args.flatMap(([key, arg]) => {
    const decorator = passedThroughDecorator(key);
    const metatype = types[arg.index];
    if (decorator === undefined || arg.schema !== undefined || !isDto(metatype)) return [];
    const data = typeof arg.data === 'string' ? arg.data : undefined;
    const description = describeArg({ type: 'custom', decorator, data, metatype, index: arg.index });
    return [
      {
        kind: 'unvalidated-dto' as const,
        handler: route.name,
        route: route.endpoint,
        arg: description,
        message:
          `${route.endpoint} (${route.name}): ${description} is not validated: Nest passes @${decorator}() ` +
          `arguments through, so the @Dto type is not applied. Parse the value in the handler with ` +
          `parseDto(${metatype.name}, value).`,
      },
    ];
  });
}
