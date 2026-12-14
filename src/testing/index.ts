/**
 * nest-zod-kit/testing: helpers for unit tests of DTOs, for any test runner.
 * Framework-free: only `collectRouteViolations` touches a Nest app, and only through `app.get`.
 */
import { describeIssue } from '../core/errors.js';
import type { ClassTarget } from '../core/metadata.js';
import { type SafeParseResult, safeParseDto } from '../core/parse.js';
import type { ErrorsMode, IssueDetail } from '../core/types.js';
import { isObject } from '../core/values.js';
import { type BinderReport, NEST_ZOD_BINDER, type RouteViolation } from '../nest/tokens.js';

export type { RouteViolation } from '../nest/tokens.js';

/** Options of `expectValid` and `expectInvalid`. */
export interface ExpectOptions {
  /** `'all'` (default): every issue is reported, so each can be asserted. `'first'`: one per field. */
  readonly errors?: ErrorsMode;
}

/**
 * Parses `input` with the DTO and returns the parsed value.
 *
 * @throws Error listing every issue when the input is invalid
 *
 * @example
 * expect(expectValid(CreateJobRequest, { company: ' Acme ' }).company).toBe('Acme');
 */
export function expectValid<T>(dto: ClassTarget<T>, input: unknown, options: ExpectOptions = {}): T {
  const result = parse(dto, input, options);
  if (result.success) return result.data;
  throw new Error(`Expected ${dto.name} to accept the input, but it reported:\n${format(result.details)}`);
}

/**
 * Asserts that `input` is invalid and that every `expected` entry is among the reported
 * details (each entry matches on the keys it gives, a key set to `undefined` counts as not
 * given; `params` is compared as a whole, `Date`s by time). Returns all the details.
 *
 * @throws Error when the input is valid (even with `expected = []`), when an expected entry is
 * missing, or when an entry gives `message`: the details are not translated, so it never matches
 *
 * @example
 * expectInvalid(CreateJobRequest, { company: '' }, [{ field: 'company', code: 'REQUIRED' }]);
 */
// eslint-disable-next-line max-params -- public API: `expectInvalid(Dto, input, expected, options?)` reads like an assertion, and changing it would break users
export function expectInvalid(
  dto: ClassTarget,
  input: unknown,
  expected: readonly Partial<IssueDetail>[],
  options: ExpectOptions = {},
): readonly IssueDetail[] {
  assertNoMessages(expected);
  const result = parse(dto, input, options);
  if (result.success) {
    throw new Error(`Expected ${dto.name} to reject the input, but it was accepted as:\n${show(result.data, 2)}`);
  }
  const missing = expected.filter((e) => !result.details.some((d) => matches(d, e)));
  if (missing.length) {
    throw new Error(`${dto.name} did not report:\n${format(missing)}\nIt reported:\n${format(result.details)}`);
  }
  return result.details;
}

/**
 * What `NestZodModule` found while the app was created: body/query/param arguments without a
 * schema (`missing-schema`) and routes without `@Returns` (`missing-returns`), those its options
 * report; and arguments of Nest's pass-through decorators (`@Cookies()`, `@Headers()`, …) typed
 * with a `@Dto` class that is never applied to them (`unvalidated-dto`, always a warning). Pass a
 * Nest app or a `TestingModule`.
 *
 * A route without `@Returns` that declares a body that is not JSON (`@Header('Content-Type',
 * 'text/csv')`) is not listed: it is checked per request instead, when it returns an object.
 *
 * @throws Error when the app does not import `NestZodModule`
 *
 * @example
 * expect(collectRouteViolations(app)).toEqual([]);
 */
export function collectRouteViolations(app: {
  get(token: symbol, options?: { strict?: boolean }): unknown;
}): RouteViolation[] {
  const binder = binderOf(app);
  if (!binder) throw new Error('nest-zod-kit: NestZodModule is not imported in this app.');
  return [...binder.violations];
}

/** Parses with every issue reported, unless `options.errors` says otherwise. */
function parse<T>(dto: ClassTarget<T>, input: unknown, options: ExpectOptions): SafeParseResult<T> {
  return safeParseDto(dto, input, { errors: options.errors ?? 'all' });
}

/** Nest's `get()` throws for an unknown token, even with `strict: false`. */
function binderOf(app: { get(token: symbol, options?: { strict?: boolean }): unknown }): BinderReport | undefined {
  try {
    return app.get(NEST_ZOD_BINDER, { strict: false }) as BinderReport | undefined;
  } catch {
    return undefined;
  }
}

/** The details are codes only (nothing translates them), so an expected `message` could never match. */
function assertNoMessages(expected: readonly Partial<IssueDetail>[]): void {
  if (expected.some((entry) => entry.message !== undefined)) {
    throw new Error(
      "nest-zod-kit: expectInvalid does not translate, so an expected 'message' never matches. Match on field, code and params; check messages with translateDetails().",
    );
  }
}

/** Each key `expected` gives (a key set to `undefined` is not given) must equal the detail's. */
function matches(detail: IssueDetail, expected: Partial<IssueDetail>): boolean {
  return (Object.keys(expected) as (keyof IssueDetail)[]).every(
    (key) => expected[key] === undefined || deepEqual(detail[key], expected[key]),
  );
}

/** Structural equality: same prototype; `Date` by time, `Map`/`Set` by entries, objects and arrays by own keys. */
function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!isObject(left) || !isObject(right) || Object.getPrototypeOf(left) !== Object.getPrototypeOf(right)) return false;
  return sameContent(left, right);
}

/** Two objects of one prototype, so `right` is a `Date`, `Map`, `Set` or array whenever `left` is one. */
function sameContent(left: object, right: object): boolean {
  if (left instanceof Date) return Object.is(left.getTime(), (right as Date).getTime());
  if (isCollection(left)) return deepEqual([...left], [...(right as typeof left)]);
  const [a, b] = [left as Record<string, unknown>, right as Record<string, unknown>];
  return sameKeys(a, b) && Object.keys(a).every((key) => deepEqual(a[key], b[key]));
}

function isCollection(value: object): value is Map<unknown, unknown> | Set<unknown> {
  return value instanceof Map || value instanceof Set;
}

/** The same own keys (and, for arrays, the same length: holes have no key). */
function sameKeys(left: object, right: object): boolean {
  const keys = Object.keys(left);
  if (Array.isArray(left) && left.length !== (right as unknown[]).length) return false;
  return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key));
}

function format(details: readonly Partial<IssueDetail>[]): string {
  return details.map((detail) => `  - ${formatDetail(detail)}`).join('\n');
}

/** `company TOO_LONG {"max":50}`; `(root)` for a `null` field, nothing for a key an expected entry leaves out. */
function formatDetail(detail: Partial<IssueDetail>): string {
  const params = detail.params ? ` ${show(detail.params)}` : '';
  return `${describeIssue(detail.field === undefined ? '' : detail.field, detail.code ?? '')}${params}`;
}

/** What `show` has entered: the value it was given and the value it wrote in its place. */
interface Visit {
  readonly original: object;
  readonly shown: object;
}

/**
 * A value as JSON for a failure message. Never throws: a bigint is written `5n`, a `Map` as its
 * entries, a `Set` as its values, a cycle as `"[Circular]"`, and a value JSON cannot hold
 * (a throwing getter) as `[unprintable]`.
 */
function show(value: unknown, indent?: number): string {
  const path: Visit[] = [];
  function replace(this: unknown, _key: string, item: unknown): unknown {
    if (typeof item === 'bigint') return `${item.toString()}n`;
    if (!isObject(item)) return item;
    // `this` is the object holding `item`: drop the entered objects that are not its ancestors.
    for (let top = path.at(-1); top !== undefined && top.shown !== this; top = path.at(-1)) path.pop();
    if (path.some((visit) => visit.original === item)) return '[Circular]';
    const shown = item instanceof Map || item instanceof Set ? [...item] : item;
    path.push({ original: item, shown });
    return shown;
  }
  try {
    return JSON.stringify(value, replace, indent);
  } catch {
    return '[unprintable]';
  }
}
