import type { z } from 'zod';
import { ErrorCode, isErrorCode } from './error-codes.js';
import { fieldPath } from './field-path.js';
import type { IssueDetail } from './types.js';
import { isBlank, isObject } from './values.js';
import { messageSaysNothingReceived, unionIssueDiscriminator, unionIssueOptions } from './zod-internals.js';

type Issue = z.core.$ZodIssue;
type IssueOf<C extends Issue['code']> = Extract<Issue, { code: C }>;

/** Where an issue is, the code its zod message spells (if it is one), and the value that was parsed (if known). */
interface IssueContext {
  readonly field: string | null;
  readonly custom: string | undefined;
  readonly parsed: ParsedInput | undefined;
}

type IssueHandler<I extends Issue> = (issue: I, context: IssueContext) => IssueDetail[];

/** One detail with the issue's own code (a code written as the zod message wins). */
function one(context: IssueContext, code: string, params?: Record<string, unknown>): IssueDetail[] {
  return [{ field: context.field, code: context.custom ?? code, ...(params ? { params } : {}) }];
}

/** `REQUIRED` is never replaced: a missing value says nothing about the rule its message describes. */
function requiredDetail(context: IssueContext): IssueDetail[] {
  return [{ field: context.field, code: ErrorCode.REQUIRED }];
}

/**
 * True when nothing (`undefined` or `null`) was sent where a type was expected. Without
 * `reportInput` the issue has no `input`; zod's default English message still says what it received.
 */
function receivedNothing(issue: IssueOf<'invalid_type'>): boolean {
  if ('input' in issue) return issue.input == null;
  return messageSaysNothingReceived(issue.message);
}

/** A blank value (missing, `null`, `""`, whitespace) where only some values are allowed; unknown without `reportInput`. */
function receivedBlank(issue: Issue): boolean {
  return 'input' in issue && isBlank(issue.input);
}

/** A numeric bound; an exclusive one (`gt`, `lt`, `positive()`) says so with `inclusive: false`. */
function bound(side: 'min' | 'max', value: unknown, inclusive: boolean | undefined): Record<string, unknown> {
  return inclusive === false ? { [side]: toNumber(value), inclusive: false } : { [side]: toNumber(value) };
}

/** Allowed values as JSON carries them: numbers (numeric enums) stay numbers, the rest become strings. */
function optionList(values: readonly unknown[]): (string | number)[] {
  return values.map((value) => (typeof value === 'number' ? value : String(value)));
}

/** How each zod issue code becomes details. Codes zod adds later fall back to `INVALID`. */
const issueHandlers: { readonly [C in Issue['code']]: IssueHandler<IssueOf<C>> } = {
  invalid_type: (issue, context) =>
    receivedNothing(issue)
      ? requiredDetail(context)
      : one(context, ErrorCode.INVALID_TYPE, { expected: issue.expected }),
  too_small: (issue, context) =>
    issue.origin === 'date'
      ? one(context, ErrorCode.TOO_EARLY, { min: toIsoDate(issue.minimum) })
      : one(context, sizeCode(issue.origin, 'small'), bound('min', issue.minimum, issue.inclusive)),
  too_big: (issue, context) =>
    issue.origin === 'date'
      ? one(context, ErrorCode.TOO_LATE, { max: toIsoDate(issue.maximum) })
      : one(context, sizeCode(issue.origin, 'big'), bound('max', issue.maximum, issue.inclusive)),
  // A regex failure has no useful param: the pattern is an implementation detail.
  invalid_format: (issue, context) =>
    one(context, formatCode(issue.format), issue.format === 'regex' ? undefined : { format: issue.format }),
  not_multiple_of: (issue, context) => one(context, ErrorCode.NOT_MULTIPLE_OF, { multipleOf: toNumber(issue.divisor) }),
  // The keys come from the client: `fieldPath` echoes them escaped and cut short.
  unrecognized_keys: (issue) =>
    issue.keys.map((key) => ({ field: fieldPath([...issue.path, key]), code: ErrorCode.UNKNOWN_FIELD })),
  // A required literal or enum is not blank-normalized, so its blank value arrives here.
  invalid_value: (issue, context) =>
    receivedBlank(issue)
      ? requiredDetail(context)
      : one(context, ErrorCode.INVALID_OPTION, { options: optionList(issue.values) }),
  invalid_union: unionDetails,
  invalid_key: (_issue, context) => one(context, ErrorCode.INVALID_FORMAT),
  invalid_element: (_issue, context) => one(context, ErrorCode.INVALID_FORMAT),
  custom: (issue, context) => [
    {
      field: context.field,
      code: context.custom ?? ErrorCode.INVALID,
      ...(issue.params ? { params: { ...issue.params } } : {}),
    },
  ],
};

/** The value that was parsed, for issues that do not carry their own `input` (no `reportInput`). */
export interface ParsedInput {
  readonly input: unknown;
}

/**
 * The details of one zod issue: its path as a field (see `fieldPath`), a stable code and its params.
 * A code written as the zod message (`{ error: 'INVALID_PHONE' }`) wins over the issue's own.
 * `parsed` (the value that was parsed) tells a blank value apart for issues that say nothing of
 * what they received: a required literal, enum or union of them that got nothing is `REQUIRED`.
 */
export function mapIssue(issue: Issue, parsed?: ParsedInput): IssueDetail[] {
  const context: IssueContext = {
    field: fieldPath(issue.path),
    custom: isErrorCode(issue.message) ? issue.message : undefined,
    parsed,
  };
  const handlers = issueHandlers as Partial<Record<string, IssueHandler<Issue>>>;
  const handler = Object.hasOwn(handlers, issue.code) ? handlers[issue.code] : undefined;
  return handler ? handler(withParsedInput(issue, parsed), context) : one(context, ErrorCode.INVALID);
}

/** Issues whose code depends on whether the value was blank, and that say nothing of it without `input`. */
const BLANK_SENSITIVE = new Set<string>(['invalid_value', 'invalid_union']);

/**
 * `issue` with the value at its path in `parsed` as its `input`, when it has none and its code
 * depends on it: a literal or enum, a union of literals, a discriminated union (whose issue is at
 * its discriminator: the value it checks is the object holding it). Only plain objects and arrays
 * are walked, by their own keys; anywhere else (a `Map`, a class instance) the issue stays as it is.
 * `parsed` must be what zod parsed: a preprocess that reshapes a value makes the path point elsewhere.
 */
function withParsedInput(issue: Issue, parsed: ParsedInput | undefined): Issue {
  if (!parsed || 'input' in issue || !BLANK_SENSITIVE.has(issue.code)) return issue;
  let path: readonly PropertyKey[] = issue.path;
  if (issue.code === 'invalid_union') {
    if (unionIssueDiscriminator(issue) !== undefined) path = path.slice(0, -1);
    else if (!allOptionsMissedValue(issue)) return issue;
  }
  const found = valueAt(parsed.input, path);
  if (!found) return issue;
  // A blank string from the client is `null` once parsed (presence, array items), as `reportInput` would show.
  return { ...issue, input: isBlank(found.value) ? null : found.value } as Issue;
}

/** True for a union of literals: every option failed with an `invalid_value` of its own. */
function allOptionsMissedValue(issue: IssueOf<'invalid_union'>): boolean {
  return (
    issue.errors.length > 0 &&
    issue.errors.every((option) => option.length > 0 && option.every((inner) => isRootIssue(inner, 'invalid_value')))
  );
}

/** The value at `path` in `root`, through plain objects and arrays only; `undefined` when it cannot be followed. */
function valueAt(root: unknown, path: readonly PropertyKey[]): { readonly value: unknown } | undefined {
  let value = root;
  for (const segment of path) {
    if (!isPlainContainer(value)) return undefined;
    // Own keys only: a missing `constructor` is missing, not `Object`.
    value = Object.hasOwn(value, segment) ? (value as Record<PropertyKey, unknown>)[segment] : undefined;
  }
  return { value };
}

function isPlainContainer(value: unknown): value is object {
  if (!isObject(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return Array.isArray(value) || prototype === Object.prototype || prototype === null;
}

/** True for an issue of `code` raised by the option itself (not inside it). */
function isRootIssue(issue: Issue, code: Issue['code']): boolean {
  return issue.code === code && issue.path.length === 0;
}

/**
 * A discriminated union (`oneOf`) reports its discriminator: `REQUIRED` when it is missing,
 * `null`, `""` or whitespace (like any other required field), else `INVALID_OPTION` with the
 * options. Any other union (`z.union`, `z.xor`, an extend callback's `.or(…)`) is `REQUIRED` when
 * nothing was sent (a blank string became `null` before it); when the value had the type of
 * exactly one option and broke its rules, the details of that option (`TOO_SMALL` for
 * `@Int({ min: 0 }, (n) => n.or(z.literal('many')))`); else `INVALID_TYPE` (`expected: 'union'`).
 */
function unionDetails(issue: IssueOf<'invalid_union'>, context: IssueContext): IssueDetail[] {
  const discriminator = unionIssueDiscriminator(issue);
  if (!discriminator) {
    if (unionReceivedNothing(issue)) return requiredDetail(context);
    const own = context.custom === undefined ? typedOption(issue) : undefined;
    if (!own) return one(context, ErrorCode.INVALID_TYPE, { expected: 'union' });
    return own.flatMap((inner) => mapIssue({ ...inner, path: [...issue.path, ...inner.path] }, context.parsed));
  }
  if (isMissing(issue.input, discriminator)) return requiredDetail(context);
  const options = unionIssueOptions(issue);
  return one(context, ErrorCode.INVALID_OPTION, options ? { options: optionList(options) } : undefined);
}

/**
 * The issues of the one option the value had the type of (it failed on a rule, not on its type or
 * value), when there is exactly one such option.
 */
function typedOption(issue: IssueOf<'invalid_union'>): readonly Issue[] | undefined {
  const typed = issue.errors.filter(
    (option) => !option.every((inner) => isRootIssue(inner, 'invalid_type') || isRootIssue(inner, 'invalid_value')),
  );
  return typed.length === 1 ? typed[0] : undefined;
}

/**
 * True when a plain union received nothing (`undefined` or `null`), or a blank string that no
 * option of a union of literals takes (one inside raw zod is not blank-normalized). Without
 * `reportInput` the issue has no `input`: then every option failed with an `invalid_type` that received nothing.
 */
function unionReceivedNothing(issue: IssueOf<'invalid_union'>): boolean {
  if ('input' in issue) return issue.input == null || (isBlank(issue.input) && allOptionsMissedValue(issue));
  return (
    issue.errors.length > 0 &&
    issue.errors.every(
      (option) =>
        option.length > 0 &&
        option.every((inner) => inner.code === 'invalid_type' && inner.path.length === 0 && receivedNothing(inner)),
    )
  );
}

const SIZE_CODES: Partial<Record<string, Readonly<Record<'small' | 'big', string>>>> = {
  string: { small: ErrorCode.TOO_SHORT, big: ErrorCode.TOO_LONG },
  array: { small: ErrorCode.TOO_FEW, big: ErrorCode.TOO_MANY },
  set: { small: ErrorCode.TOO_FEW, big: ErrorCode.TOO_MANY },
  file: { small: ErrorCode.TOO_FEW, big: ErrorCode.TOO_MANY },
};

/** Numbers (and anything else, e.g. `bigint`) are `TOO_SMALL` / `TOO_BIG`. */
const NUMBER_SIZE_CODES = { small: ErrorCode.TOO_SMALL, big: ErrorCode.TOO_BIG } as const;

function sizeCode(origin: string, side: 'small' | 'big'): string {
  return (SIZE_CODES[origin] ?? NUMBER_SIZE_CODES)[side];
}

const FORMAT_CODES: Partial<Record<string, string>> = {
  email: ErrorCode.INVALID_EMAIL,
  url: ErrorCode.INVALID_URL,
  date: ErrorCode.INVALID_DATE,
  datetime: ErrorCode.INVALID_DATE,
  time: ErrorCode.INVALID_DATE,
  duration: ErrorCode.INVALID_DATE,
};

function formatCode(format: string): string {
  return FORMAT_CODES[format] ?? ErrorCode.INVALID_FORMAT;
}

/** A bound as JSON can carry it: `bigint` becomes a number. */
function toNumber(value: unknown): unknown {
  if (typeof value === 'bigint') return Number(value);
  if (value instanceof Date) return value.toISOString();
  return value;
}

/** zod reports date bounds in milliseconds; details carry ISO strings, like the date decorators. */
function toIsoDate(value: unknown): unknown {
  const time = value instanceof Date ? value.getTime() : Number(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : value;
}

/** True when the discriminator of the object being parsed is missing, `null` or a blank string. */
function isMissing(input: unknown, key: string): boolean {
  return isObject(input) && isBlank(input[key]);
}
