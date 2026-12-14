import { z } from 'zod';
import { ErrorCode } from './error-codes.js';
import { buildField, docMeta } from './field-schema.js';
import { mapIssue } from './issue-mapping.js';
import {
  type CheckMeta,
  type ClassMeta,
  type ClassTarget,
  collectMeta,
  type FieldMeta,
  hasOwnMeta,
  type SchemaMode,
  type ValueInfo,
} from './metadata.js';
import { buildingOnce, dtoOfSchema, recordDtoSchema } from './schema-builds.js';
import { isRecord } from './values.js';
import { afterKeysParsed, keepCode, keepsCode, markCheckIssue, type RawIssue } from './zod-internals.js';

const caches: Record<SchemaMode, WeakMap<object, z.ZodType>> = {
  request: new WeakMap(),
  response: new WeakMap(),
};

/**
 * The zod schema of a DTO class.
 *
 * - `request` (default): every level is strict (unknown keys are rejected), blank strings
 *   become `null`, each field's `error` replaces the codes of its rules, and `@RequiredIf` and
 *   `@Check` apply. It has no depth limit of its own: `safeParseDto` checks the depth first.
 * - `response`: for `@Returns`: the shape only. Unknown keys are stripped; `@Check`, `@RequiredIf`
 *   and `@Default` do not apply.
 *
 * Both carry `meta({ id })` (the `@Dto` name), so OpenAPI names them. Schemas are built once per class and mode.
 *
 * @example
 * const result = schemaOf(CreateJobRequest).safeParse(body, { reportInput: true });
 */
export function schemaOf<T>(cls: ClassTarget<T>, mode: SchemaMode = 'request'): z.ZodType<T> {
  let schema = caches[mode].get(cls);
  if (!schema) {
    schema = buildingOnce(cls, mode, () => buildSchema(cls, mode));
    caches[mode].set(cls, schema);
    recordDtoSchema(schema, cls, mode);
  }
  return schema as z.ZodType<T>;
}

/**
 * The DTO class whose own request schema (`schemaOf(cls)`) is exactly `schema`, else `undefined`.
 * A copy (`.extend()`, `.optional()`, `.clone()`) is not recognized. Internal (nest binds
 * `@Body({ schema: schemaOf(Dto) })` as that DTO with it).
 */
export function dtoOfRequestSchema(schema: unknown): ClassTarget | undefined {
  return dtoOfSchema(schema, 'request') as ClassTarget | undefined;
}

/** True when a schema of `cls` has been built (and not forgotten since). */
export function hasSchemas(cls: object): boolean {
  return caches.request.has(cls) || caches.response.has(cls);
}

/** Drops the schemas built for a class, so the next `schemaOf` builds them again (a built-in DTO declared again). */
export function forgetSchemas(cls: object): void {
  caches.request.delete(cls);
  caches.response.delete(cls);
}

function buildSchema(cls: ClassTarget, mode: SchemaMode): z.ZodType {
  // Any own metadata will do: the classes `PartialDto` & co. return have fields but no `@Dto`.
  if (!hasOwnMeta(cls)) throw new Error(`nest-zod-kit: ${notDtoMessage(cls.name)}`);
  const meta = collectMeta(cls);
  const shape: Record<string, z.ZodType> = {};
  for (const field of meta.fields.values()) shape[field.key] = buildField(cls, field, mode);
  const object = mode === 'response' ? z.object(shape) : requestObject(z.strictObject(shape), meta);
  const typed = object.overwrite(withoutUndefined);
  const schema = meta.name === undefined ? typed : typed.meta({ id: meta.name, ...docMeta(meta.doc) });
  // On the final instance (a copy would parse without it), which has a check: `withoutUndefined`.
  if (mode === 'request') afterKeysParsed(schema, fieldIssuesHook(meta));
  return schema;
}

/** Why a class without metadata has no schema, and what to do; an anonymous class cannot take its own name. */
function notDtoMessage(name: string): string {
  if (name === '') return "an anonymous class is not a DTO. Give it a name and add @Dto('Name') to it.";
  return `${name} is not a DTO. Add @Dto('${name}') to it.`;
}

/**
 * A parsed object without the keys whose value is `undefined` (an optional field sent as
 * `undefined` in process): such a key is absent, as the property type says (`exactOptionalPropertyTypes`).
 */
function withoutUndefined<T extends object>(value: T): T {
  for (const key of Object.keys(value) as (keyof T)[]) if (value[key] === undefined) Reflect.deleteProperty(value, key);
  return value;
}

/** Adds the request-only checks of a DTO schema: `@RequiredIf` and `@Check`s. */
function requestObject(object: z.ZodObject, meta: ClassMeta): z.ZodObject {
  const requiredIf = [...meta.fields.values()].filter(hasRequiredIf);
  const schema = requiredIf.length > 0 ? withRequiredIf(object, requiredIf) : object;
  return meta.checks.length > 0 ? withChecks(schema, meta.checks) : schema;
}

/**
 * What a request DTO does with the issues of its fields, before its own checks run: each field's
 * `error` replaces the codes of the field's rules (see `stampFieldErrors`), and no field issue
 * stops the checks. zod raises some issues with `continue: false` (an array over its `max`, a
 * fraction for an integer, `abort: true` in a field's own rules), which would skip every check
 * after them, `@RequiredIf` included; within the field they have done their job. The issues of
 * its fields are then this DTO's: a DTO holding it in raw zod (`@Field(schemaOf(Dto), { error })`)
 * keeps their codes.
 */
function fieldIssuesHook(meta: ClassMeta): (issues: RawIssue[]) => void {
  const errors = new Map([...meta.fields.values()].filter(hasError).map((field) => [field.key, field] as const));
  return (issues) => {
    for (const issue of issues) if (issue.continue === false) delete issue.continue;
    if (errors.size > 0) stampFieldErrors(issues, errors);
    // Its fields' issues; one about the object itself (not an object) is the holding field's.
    for (const issue of issues) if (issue.path?.length) keepCode(issue);
  };
}

/** True when the value or its items, at any depth, carry an `error`. */
function hasError(info: ValueInfo | undefined): boolean {
  return info !== undefined && (info.error !== undefined || hasError(info.item));
}

/** Codes a field's own `error` never replaces. */
const UNOVERRIDABLE: ReadonlySet<string> = new Set([
  ErrorCode.REQUIRED,
  ErrorCode.UNKNOWN_FIELD,
  ErrorCode.TOO_DEEP,
  ErrorCode.TOO_MANY_UNKNOWN_FIELDS,
  ErrorCode.TOO_MANY_ISSUES,
]);

/**
 * Gives the issues of each field's own rules the field's `error` (an item's own `error` for its
 * items), as their message. Runs on the issues of this object's fields before zod fills in
 * messages, so it sees which field raised each one: not an issue of a nested DTO's fields (they
 * keep their own codes, `@Check`s included), nor `REQUIRED` and the like; this DTO's `@Check`s run
 * later and keep their codes.
 * `NOT_UNIQUE` is about the list, not the item it is reported on: the list's own `error` replaces it.
 */
function stampFieldErrors(issues: readonly RawIssue[], fields: ReadonlyMap<string, ValueInfo>): void {
  for (const issue of issues) {
    // A nested DTO's `@Check` (it may sit at this field's own path) and its finished issues keep their codes.
    if (keepsCode(issue)) continue;
    const path = issue.path ?? [];
    const codes = mapIssue({ ...issue, path } as z.core.$ZodIssue).map((detail) => detail.code);
    if (codes.some((code) => UNOVERRIDABLE.has(code))) continue;
    const error = errorAt(fields, codes.includes(ErrorCode.NOT_UNIQUE) ? listPath(path) : path);
    if (error !== undefined) issue.message = error;
  }
}

/**
 * The `error` that applies at `path`: the field's, or an item's own (by array index). A key inside
 * a value (a record, a raw zod object) keeps the `error` of the value. The issues of a nested DTO's
 * fields never get here: that DTO marked them as its own (see `fieldIssuesHook`).
 */
function errorAt(fields: ReadonlyMap<string, ValueInfo>, path: readonly PropertyKey[]): string | undefined {
  const [key, ...rest] = path;
  let info: ValueInfo = (typeof key === 'string' ? fields.get(key) : undefined) ?? {};
  let error = info.error;
  for (const segment of rest) {
    if (typeof segment === 'number') {
      error = info.item?.error ?? error;
      info = info.item ?? {};
    } else {
      info = {};
    }
  }
  return error;
}

/** The path of the list a `NOT_UNIQUE` item is in: the item's path without its index (and the `uniqueBy` key after it). */
function listPath(path: readonly PropertyKey[]): readonly PropertyKey[] {
  const index = path.findLastIndex((segment) => typeof segment === 'number');
  return index < 0 ? path : path.slice(0, index);
}

type RequiredIfField = FieldMeta & Required<Pick<FieldMeta, 'requiredIf'>>;

function hasRequiredIf(field: FieldMeta): field is RequiredIfField {
  return field.requiredIf !== undefined;
}

/** Reports `REQUIRED` for each `@RequiredIf` field whose condition holds and whose value is missing. */
function withRequiredIf(object: z.ZodObject, fields: readonly RequiredIfField[]): z.ZodObject {
  // `when` runs the refinement even when other fields have issues, so REQUIRED is reported together with them.
  return object.superRefine(
    (value, ctx) => {
      for (const field of fields) {
        if (value[field.key] == null && conditionHolds(field, value)) {
          ctx.addIssue({ code: 'custom', message: ErrorCode.REQUIRED, path: [field.key] });
        }
      }
    },
    { when: (payload) => isRecord(payload.value) },
  );
}

/**
 * The condition runs on input that may be invalid elsewhere (`o.tags.includes('x')` with no
 * `tags`): one that throws does not hold, and the issues of the other fields are reported.
 */
function conditionHolds(field: RequiredIfField, value: unknown): boolean {
  try {
    return field.requiredIf(value as never);
  } catch {
    return false;
  }
}

/**
 * Runs the `@Check`s only when nothing else failed (no field issue, no `@RequiredIf`, no unknown
 * key), so they see well-formed values. A check that throws on such values is a bug: it propagates.
 */
function withChecks(schema: z.ZodObject, checks: readonly CheckMeta[]): z.ZodObject {
  const valid = (payload: z.core.ParsePayload): boolean => payload.issues.length === 0;
  return schema.superRefine(
    (value, ctx) => {
      for (const check of checks) {
        if (check.fn(value as never)) continue;
        ctx.addIssue(
          markCheckIssue({
            code: 'custom' as const,
            message: check.error,
            path: [...(check.path ?? [])],
            ...(check.params ? { params: { ...check.params } } : {}),
          }),
        );
      }
    },
    { when: valid },
  );
}
