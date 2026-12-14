import { z } from 'zod';
import { ErrorCode } from './error-codes.js';
import { kindOf } from './values.js';

/**
 * How deeply input may be nested, and how a parse entry point (`safeParseDto`, `parseDto`, the Nest
 * pipe) enforces it: one walk of the input before zod parses it. Internal: not exported from the
 * package entries.
 */

/** How many levels of objects a parse accepts (the root included), unless the module or the root DTO says otherwise. */
export const DEFAULT_MAX_DEPTH = 32;

/** The largest `maxDepth` accepted: deeper JSON is not a shape a DTO describes. */
export const MAX_MAX_DEPTH = 256;

/**
 * Throws for a `maxDepth` that is neither `undefined` nor a whole number from 1 to `MAX_MAX_DEPTH`.
 *
 * @param where who was given it, for the message: `@Dto('Tree')`, `NestZodModule.forRoot`, …
 */
export function assertMaxDepth(where: string, maxDepth: unknown): void {
  if (
    maxDepth === undefined ||
    (Number.isInteger(maxDepth) && Number(maxDepth) >= 1 && Number(maxDepth) <= MAX_MAX_DEPTH)
  )
    return;
  throw new Error(
    `nest-zod-kit: ${where}: maxDepth must be a whole number from 1 to ${String(MAX_MAX_DEPTH)}, got ${shown(maxDepth)}.`,
  );
}

/** A given value as an error message shows it: a primitive as written, an object or a function by its kind. */
function shown(value: unknown): string {
  if (typeof value === 'function' || (typeof value === 'object' && value !== null)) return `a ${typeof value}`;
  return String(value);
}

/** What V8 and JavaScriptCore (`RangeError`) and SpiderMonkey (`InternalError`) say when the stack overflows. */
const STACK_OVERFLOW = /maximum call stack|too much recursion/i;

/**
 * `schema.safeParse(input, { reportInput: true })`, after checking how deep `input` is nested:
 * more than `maxDepth` levels of plain objects (the root included), or more than twice that of
 * plain objects and arrays, is one `TOO_DEEP` (`{ max: maxDepth }`) at the first value past the
 * limit, and zod never sees the input. Plain objects and arrays are walked (what JSON, urlencoded
 * and query parsers build), through their own data properties: a getter is never called, and a
 * class instance, a `Date` or a `Buffer` is a leaf.
 *
 * A stack overflow while parsing is one `TOO_DEEP` at the root when the input is deep after all
 * (a chain of class instances, `Map`s or `Set`s from a custom transport, or getters the walk does
 * not call); on shallow input it is a bug in a transform or a check, and is thrown again.
 *
 * @example
 * const result = parseWithDepth(schemaOf(dto), input, 32);
 */
export function parseWithDepth<T>(schema: z.ZodType<T>, input: unknown, maxDepth: number): z.ZodSafeParseResult<T> {
  const path = pathPastDepth(input, maxDepth, { enters: isWalked });
  if (path) return tooDeep(path, maxDepth);
  try {
    return schema.safeParse(input, { reportInput: true, error: typeMessage });
  } catch (error) {
    if (isStackOverflow(error) && deepAfterAll(input, maxDepth)) return tooDeep([], maxDepth);
    throw error;
  }
}

/**
 * The message of an `invalid_type` issue (a schema's or a check's own `error` wins over it): zod's
 * English one names what it received by its `constructor.name`, and throws when that name is no
 * string (a null-prototype object from a hardened query parser). Other issues keep zod's messages.
 */
function typeMessage(issue: z.core.$ZodRawIssue): string | undefined {
  if (issue.code !== 'invalid_type') return undefined;
  return `Invalid input: expected ${issue.expected}, received ${kindOf(issue.input)}`;
}

/** After a stack overflow: true when the input is deep through any objects, or hides levels behind getters. */
function deepAfterAll(input: unknown, maxDepth: number): boolean {
  let hidden = false;
  const path = pathPastDepth(input, maxDepth, {
    enters: isObject,
    onAccessor: () => {
      hidden = true;
    },
  });
  return path !== undefined || hidden;
}

/** Plain objects (`{}`, `Object.create(null)`) and arrays: what the depth check walks. */
function isWalked(value: unknown): value is object {
  if (!isObject(value)) return false;
  if (Array.isArray(value)) return true;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Any object: what the check after a stack overflow walks, class instances included. */
function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}

/** A stack overflow, not some other error a user transform threw (`RangeError: Invalid time value`). */
function isStackOverflow(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'RangeError' || error.name === 'InternalError') &&
    STACK_OVERFLOW.test(error.message)
  );
}

/** One `TOO_DEEP` issue at `path`. */
function tooDeep<T>(path: PropertyKey[], max: number): z.ZodSafeParseResult<T> {
  const issue: z.core.$ZodIssueCustom = {
    code: 'custom',
    message: ErrorCode.TOO_DEEP,
    params: { max },
    path,
    input: undefined,
  };
  return { success: false, error: new z.ZodError([issue]) as z.ZodError<T> };
}

/** How deep a value sits: levels of objects (itself included), and levels of objects and arrays (edges from the root). */
interface Depth {
  readonly objects: number;
  readonly nesting: number;
}

/** A value met on the walk, with the way back to the root for its path. */
interface Step {
  readonly value: object;
  readonly depth: Depth;
  readonly key: PropertyKey | undefined;
  readonly parent: Step | undefined;
}

/** What a walk enters, and who it tells about a getter it does not call. */
interface Walk {
  readonly enters: (value: unknown) => value is object;
  readonly onAccessor?: () => void;
}

/**
 * The path to the first value past `max` levels of objects, or more than `2 * max` levels of
 * objects and arrays, or `undefined`; only the values `walk.enters` accepts are entered. Iterative, so
 * a deep value cannot overflow the stack here. A value met again is walked again only when it sits
 * deeper than every time before, so a shared or cyclic value costs at most `3 * max` walks: linear.
 */
function pathPastDepth(root: unknown, max: number, walk: Walk): PropertyKey[] | undefined {
  const { enters, onAccessor } = walk;
  if (!enters(root)) return undefined;
  const pending: Step[] = [
    { value: root, depth: depthBelow({ objects: 0, nesting: -1 }, root), key: undefined, parent: undefined },
  ];
  const checked = new Map<object, Depth>();
  for (let step = pending.pop(); step; step = pending.pop()) {
    const { value, depth } = step;
    if (depth.objects > max || depth.nesting > 2 * max) return pathTo(step);
    if (!deeperThanBefore(checked, value, depth)) continue;
    for (const [key, child] of entriesOf(value, onAccessor)) {
      if (enters(child)) pending.push({ value: child, depth: depthBelow(depth, child), key, parent: step });
    }
  }
  return undefined;
}

function depthBelow(above: Depth, value: object): Depth {
  return { objects: Array.isArray(value) ? above.objects : above.objects + 1, nesting: above.nesting + 1 };
}

/**
 * Array items by index (holes of a sparse array left out), the keys and values of a `Map` and the
 * values of a `Set` (only the walk after a stack overflow enters them), and an object's own
 * enumerable keys with their data values (a getter's is `undefined`; `onAccessor` is told).
 */
function entriesOf(value: object, onAccessor?: () => void): [PropertyKey, unknown][] {
  if (Array.isArray(value)) return value.flatMap((child: unknown, index): [PropertyKey, unknown][] => [[index, child]]);
  if (value instanceof Map)
    return [...value].flatMap(([key, child]: [unknown, unknown], index) => [
      [index, key],
      [index, child],
    ]);
  if (value instanceof Set) return [...value].map((child: unknown, index) => [index, child]);
  return Object.keys(value).map((key) => [key, dataAt(value, key, onAccessor)]);
}

/** The value of an own data property; `undefined` for an accessor, which is not called. */
function dataAt(value: object, key: string, onAccessor?: () => void): unknown {
  const descriptor: { readonly value?: unknown; readonly get?: unknown } | undefined = Object.getOwnPropertyDescriptor(
    value,
    key,
  );
  if (descriptor?.get) onAccessor?.();
  return descriptor?.value;
}

/**
 * Records that `value` is walked at `depth`; false when an earlier walk already covered it. The
 * limits on objects and on nesting are separate, so the deepest of each, from any walk, covers it.
 */
function deeperThanBefore(checked: Map<object, Depth>, value: object, depth: Depth): boolean {
  const known = checked.get(value);
  if (known && known.objects >= depth.objects && known.nesting >= depth.nesting) return false;
  checked.set(value, {
    objects: Math.max(known?.objects ?? 0, depth.objects),
    nesting: Math.max(known?.nesting ?? 0, depth.nesting),
  });
  return true;
}

function pathTo(step: Step): PropertyKey[] {
  const path: PropertyKey[] = [];
  for (let current: Step | undefined = step; current?.key !== undefined; current = current.parent) {
    path.unshift(current.key);
  }
  return path;
}
