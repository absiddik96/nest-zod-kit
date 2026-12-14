import { type DtoClass, isDto } from '../core/metadata.js';
import { dtoOfRequestSchema } from '../core/schema.js';
import { isClassicZodSchema } from '../core/zod-internals.js';
import { describeArg } from './errors.js';
import { missingSchemaMarker } from './fail-closed.js';
import { assertFlatFields, assertPathFields, flatSchemaOf } from './flat-schema.js';
import {
  ownsRouteArgs,
  paramTypesOf,
  type RouteArg,
  type RouteArgs,
  routeArgsOf,
  routePathOf,
  setRouteArgs,
  type ValidatedParamtype,
  validatedParamtype,
} from './nest-internals.js';
import { documentedArgSchema, originalArgSchema } from './arg-schema.js';
import { documentedDtoSchema } from './openapi-schema.js';
import type { Route } from './routes.js';
import { buildAtStartup } from './startup-build.js';
import type { RouteViolation } from './tokens.js';
import type { StandardSchema } from './validate.js';

/** What binding a route's arguments found. */
interface ArgsBinding {
  /** True when at least one argument is validated, so the route can answer with a validation error. */
  readonly validates: boolean;
  /** Body/query/param arguments that have neither a `@Dto` type nor a `schema`. */
  readonly violations: readonly RouteViolation[];
  /** The `@Dto` classes the arguments are bound to (by their type, or by `{ schema: schemaOf(Dto) }`). */
  readonly dtos: readonly DtoClass[];
}

/** What to do with one argument. */
type ArgOutcome =
  | { readonly kind: 'untouched' }
  | { readonly kind: 'validated'; readonly schema: StandardSchema; readonly dto?: DtoClass }
  | { readonly kind: 'ignored' }
  | { readonly kind: 'bound'; readonly dto: DtoClass; readonly schema: StandardSchema }
  | { readonly kind: 'missing'; readonly schema: StandardSchema; readonly violation: RouteViolation };

/** An argument the pipe validates, with the type TypeScript emitted for it. */
interface TypedArg {
  readonly arg: RouteArg;
  readonly paramtype: ValidatedParamtype;
  readonly metatype: unknown;
}

/** Route-argument records the binder wrote, with the keys whose `schema` it wrote. */
const written = new WeakMap<RouteArgs, ReadonlySet<string>>();
/** One marker per handler and argument, so binding twice changes nothing. */
const markers = new Map<string, StandardSchema>();

/**
 * Writes `schema: schemaOf(Dto)` into the route-argument metadata of each body/query/param
 * argument typed with a `@Dto` class (a whole `@Query()` / `@Param()` object gets
 * `flatSchemaOf(Dto)`), so the pipe and `@nestjs/swagger` both see it. An argument with neither
 * a `@Dto` type nor a `schema` is reported and gets a marker the pipe fails closed on (a path
 * param by name needs neither). A zod `schema` the user gave is replaced by a copy that validates
 * the same and is documented as the request checks it (see `documentedArgSchema`).
 *
 * The metadata is read and written where Nest reads it (`paramsHostOf`: the controller, or the
 * class a `Proxy` wraps or a mixin copied the method from), never on a base class that other
 * controllers share: each subclass is bound with its own parameter types. A `schema` the binder
 * wrote before (for another app, or on a base controller) is worked out again; one the user
 * gave (`@Body({ schema })`) is kept.
 */
export function bindRouteArgs(route: Route): ArgsBinding {
  const args = routeArgsOf(route.controller, route.method);
  const ours = written.get(args);
  const types = paramTypesOf(route.controller, route.method);
  const next: Record<string, RouteArg> = {};
  const keys = new Set<string>();
  const violations: RouteViolation[] = [];
  const dtos: DtoClass[] = [];
  let validates = false;
  for (const [key, arg] of Object.entries(args)) {
    const outcome = outcomeFor(route, { key, arg, metatype: types[arg.index], ours });
    next[key] = withSchema(arg, outcome);
    if ((outcome.kind === 'bound' || outcome.kind === 'validated') && outcome.dto) dtos.push(outcome.dto);
    if (outcome.kind === 'missing') violations.push(outcome.violation);
    if (outcome.kind === 'bound' || outcome.kind === 'missing') keys.add(key);
    validates ||= outcome.kind === 'bound' || outcome.kind === 'validated';
  }
  write(route, args, { next, keys });
  return { validates, violations, dtos };
}

/** One argument of a route, with what the binder knows about it. */
interface ArgContext {
  readonly key: string;
  readonly arg: RouteArg;
  readonly metatype: unknown;
  /** The keys whose `schema` the binder wrote, when it wrote these arguments. */
  readonly ours: ReadonlySet<string> | undefined;
}

function outcomeFor(route: Route, { key, arg, metatype, ours }: ArgContext): ArgOutcome {
  const paramtype = validatedParamtype(key);
  if (!paramtype) return { kind: 'untouched' };
  // A schema the user gave; one the binder wrote is worked out again, for this controller.
  if (arg.schema !== undefined && ours?.has(key) !== true) return userSchema(route, { arg, paramtype, metatype });
  return outcomeOf(route, { arg, paramtype, metatype });
}

/**
 * The user's own schema. A DTO's own request schema (`{ schema: schemaOf(Dto) }`) is kept as it is,
 * and documented and built as that DTO: a copy would lose the DTO's field `error` codes and its
 * `maxDepth`. Another zod schema is documented as the request checks it.
 */
function userSchema(route: Route, { arg, paramtype, metatype }: TypedArg): ArgOutcome {
  const given = originalArgSchema(arg.schema);
  const dto = dtoOfRequestSchema(given);
  if (isDto(dto)) return { kind: 'validated', schema: documentedDtoSchema(dto) as unknown as StandardSchema, dto };
  if (!isClassicZodSchema(given)) return { kind: 'validated', schema: arg.schema as StandardSchema };
  const data = typeof arg.data === 'string' ? arg.data : undefined;
  const description = describeArg({ type: paramtype, data, metatype, index: arg.index });
  return { kind: 'validated', schema: documentedArgSchema(given, `${description} of ${route.name}`) };
}

function outcomeOf(route: Route, { arg, paramtype, metatype }: TypedArg): ArgOutcome {
  const data = typeof arg.data === 'string' ? arg.data : undefined;
  if (isDto(metatype)) {
    // A whole body is documented by reference (`Nest_CreateJob`); a whole query or params
    // object inline, so swagger lists one parameter per field.
    const usedBy = `${route.endpoint} (${route.name})`;
    // Built first, so a DTO that cannot be built names the route (`… (used by POST /jobs (C.create)) …`).
    buildAtStartup(metatype, 'request', usedBy);
    if (paramtype === 'body' || data !== undefined) {
      return { kind: 'bound', dto: metatype, schema: documentedDtoSchema(metatype) as unknown as StandardSchema };
    }
    assertFlatFields(metatype, paramtype, usedBy);
    if (paramtype === 'param') assertPathFields(metatype, pathsOf(route), usedBy);
    return { kind: 'bound', dto: metatype, schema: flatSchemaOf(metatype, paramtype) };
  }
  if (paramtype === 'param' && data !== undefined) return { kind: 'ignored' };
  const description = describeArg({ type: paramtype, data, metatype, index: arg.index });
  return {
    kind: 'missing',
    schema: markerFor(route.name, description),
    violation: {
      kind: 'missing-schema',
      handler: route.name,
      route: route.endpoint,
      arg: description,
      message: `${route.endpoint} (${route.name}): ${description} has no schema. Type it with a @Dto class or pass { schema }.`,
    },
  };
}

/** Every path a route answers on: its endpoint (with the module path), and all controller and method paths. */
function pathsOf(route: Route): string[] {
  return [route.endpoint, ...pathList(routePathOf(route.controller)), ...pathList(routePathOf(route.handler))];
}

function pathList(path: string | readonly string[] | undefined): readonly string[] {
  if (path === undefined) return [];
  return typeof path === 'string' ? [path] : path;
}

function markerFor(handler: string, arg: string): StandardSchema {
  const key = `${handler}\u0000${arg}`;
  let marker = markers.get(key);
  if (!marker) {
    marker = missingSchemaMarker(arg, handler);
    markers.set(key, marker);
  }
  return marker;
}

/** The argument with the schema the binder worked out; the same object when nothing changes. */
function withSchema(arg: RouteArg, outcome: ArgOutcome): RouteArg {
  if (outcome.kind === 'untouched') return arg;
  const schema = outcome.kind === 'ignored' ? undefined : outcome.schema;
  if (arg.schema === schema) return arg;
  const { schema: _previous, ...rest } = arg;
  return schema === undefined ? rest : { ...rest, schema };
}

/**
 * Writes the new arguments where Nest reads them when one changed. Inherited arguments
 * are copied, not shared: `@nestjs/swagger` leaves out of a subclass's parameters every entry
 * that is the very object its base class holds.
 */
function write(route: Route, args: RouteArgs, binding: { next: RouteArgs; keys: ReadonlySet<string> }): void {
  const changed = Object.keys(args).some((key) => args[key] !== binding.next[key]);
  if (!changed) return;
  const own = ownsRouteArgs(route.controller, route.method);
  const next = own ? binding.next : copyEach(binding.next);
  setRouteArgs(route.controller, route.method, next);
  written.set(next, binding.keys);
}

function copyEach(args: RouteArgs): RouteArgs {
  return Object.fromEntries(Object.entries(args).map(([key, arg]) => [key, { ...arg }]));
}
