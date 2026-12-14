/**
 * Invariants the hostile-input suites check on every result:
 * - error details are well-formed (`{ field, code, params? }`), bounded, safe to print, and never
 *   echo client input;
 * - an accepted output holds only plain objects and arrays with declared keys, at most 32 levels
 *   of objects deep;
 * - no prototype changed.
 */
import { DECLARED } from './hostile-dtos.js';
import { MARK } from './hostile-json.js';

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
// Control, line-separator and bidi characters: a field path is printed in logs and UIs.
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const UNSAFE_IN_FIELD = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const MAX_DETAILS = 102;
const MAX_FIELD_LENGTH = 300;
const MAX_PARAMS_LENGTH = 2000;
/** The default depth limit, in levels of objects. */
export const DEPTH_LIMIT = 32;

function hasLoneSurrogate(value: unknown): boolean {
  if (typeof value === 'string') return LONE_SURROGATE.test(value);
  if (Array.isArray(value)) return value.some(hasLoneSurrogate);
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).some(([key, item]) => LONE_SURROGATE.test(key) || hasLoneSurrogate(item));
  }
  return false;
}

function fieldProblems(field: unknown): string[] {
  if (field === null) return [];
  if (typeof field !== 'string') return [`field is a ${typeof field}`];
  const problems: string[] = [];
  if (field.length > MAX_FIELD_LENGTH) problems.push(`field of ${String(field.length)} characters`);
  if (LONE_SURROGATE.test(field)) problems.push(`lone surrogate in field ${JSON.stringify(field)}`);
  if (UNSAFE_IN_FIELD.test(field)) problems.push(`unsafe character in field ${JSON.stringify(field)}`);
  return problems;
}

function paramsProblems(params: unknown): string[] {
  if (params === undefined) return [];
  const text = JSON.stringify(params);
  const problems: string[] = [];
  if (text.includes(MARK)) problems.push(`input echoed in params ${text.slice(0, 200)}`);
  if (text.length > MAX_PARAMS_LENGTH) problems.push(`params of ${String(text.length)} characters`);
  if (hasLoneSurrogate(params)) problems.push(`lone surrogate in params ${text.slice(0, 200)}`);
  return problems;
}

function detailProblems(detail: unknown): string[] {
  if (typeof detail !== 'object' || detail === null) return ['a detail is not an object'];
  const { field, code, params } = detail as Record<string, unknown>;
  const keys = Object.keys(detail).sort().join(',');
  const problems = ['code,field', 'code,field,params'].includes(keys) ? [] : [`detail keys ${keys}`];
  if (typeof code !== 'string' || !/^[A-Z][A-Z0-9_]*$/.test(code)) problems.push(`code ${JSON.stringify(code)}`);
  return [...problems, ...fieldProblems(field), ...paramsProblems(params)];
}

/** Problems of the `details` of a failed parse (without `message`), or `[]`. */
export function detailsProblems(details: unknown): string[] {
  if (!Array.isArray(details)) return ['details is not an array'];
  const problems = details.length > MAX_DETAILS ? [`${String(details.length)} details`] : [];
  for (const detail of details) problems.push(...detailProblems(detail));
  try {
    JSON.parse(JSON.stringify(details));
  } catch {
    problems.push('details are not JSON');
  }
  return problems;
}

// A Date reaches an open-ended field from in-process input only (JSON has none); it is a value, not a planted prototype.
const PLAIN_PROTOTYPES = new Set<unknown>([Object.prototype, Array.prototype, Date.prototype, null]);

const BODY_CHILDREN = new Map([
  ['address', 'address'],
  ['node', 'node'],
  ['raw', 'raw'],
  ['tree', 'tree'],
  ['items', 'items[]'],
]);

/** Which object kind a child is, by its parent's kind and key (see `DECLARED`). */
const CHILD_KINDS: Readonly<Record<string, (key: string, child: unknown) => string | undefined>> = {
  body: (key, child) => (key === 'section' ? variantOf(child) : BODY_CHILDREN.get(key)),
  'items[]': () => 'item',
  node: (key) => (key === 'child' ? 'node' : undefined),
  tree: (key) => (key === 'kids' ? 'trees[]' : undefined),
  'trees[]': () => 'tree',
  group: (key) => (key === 'children' ? 'sections[]' : undefined),
  'sections[]': (_key, child) => variantOf(child),
};

function variantOf(child: unknown): string | undefined {
  const type = (child as { type?: unknown } | null)?.type;
  return typeof type === 'string' && ['text', 'list', 'group'].includes(type) ? type : undefined;
}

interface Visit {
  readonly value: object;
  readonly kind: string | undefined;
  readonly path: string;
  readonly objects: number;
}

/** Problems of one object of an accepted output: its prototype and its keys. */
function objectProblems({ value, kind, path }: Visit): string[] {
  const problems = PLAIN_PROTOTYPES.has(Object.getPrototypeOf(value)) ? [] : [`not a plain object at ${path}`];
  const allowed = kind === undefined ? undefined : DECLARED.get(kind);
  if (!allowed) return problems;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowed.includes(key))
      problems.push(`undeclared key ${String(key)} at ${path} (${kind ?? ''})`);
  }
  return problems;
}

/** Problems of an accepted output whose root is of `kind` (see `DECLARED`), or `[]`. */
export function outputProblems(output: unknown, kind: string): string[] {
  if (typeof output !== 'object' || output === null) return [];
  const problems: string[] = [];
  const pending: Visit[] = [{ value: output, kind, path: '$', objects: 1 }];
  for (let visit = pending.pop(); visit; visit = pending.pop()) {
    problems.push(...objectProblems(visit));
    if (visit.objects > DEPTH_LIMIT) problems.push(`${String(visit.objects)} levels of objects at ${visit.path}`);
    for (const [key, child] of Object.entries(visit.value)) {
      if (typeof child !== 'object' || child === null) continue;
      const childKind = visit.kind === undefined ? undefined : CHILD_KINDS[visit.kind]?.(key, child);
      const objects = Array.isArray(child) ? visit.objects : visit.objects + 1;
      pending.push({ value: child, kind: childKind, path: `${visit.path}.${key}`, objects });
    }
  }
  return problems;
}

/** The own properties of the built-in prototypes, to compare before and after a parse. */
export function prototypeSnapshot(): string {
  const describe = (target: object): string =>
    Reflect.ownKeys(target)
      .map((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(target, key);
        return `${String(key)}:${typeof descriptor?.value}:${typeof descriptor?.get}`;
      })
      .sort()
      .join('|');
  const prototypes = [Object.prototype, Array.prototype, Function.prototype, String.prototype, Number.prototype];
  return prototypes.map(describe).join('#');
}

/** True when a fresh object inherits a key a hostile body tried to plant. */
export function polluted(): boolean {
  const probe: Record<string, unknown> = {};
  return ['polluted', 'admin', 'isAdmin', 'k', 'u', 'a'].some((key) => key in probe);
}
