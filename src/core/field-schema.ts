import { z } from 'zod';
import { toIssueDetails } from './errors.js';
import { blankAsNull } from './field.js';
import type { ClassTarget, FieldMeta, SchemaBuilder, SchemaMode } from './metadata.js';
import { FieldSchemaError } from './raw-schema.js';
import { dtoOfSchema } from './schema-builds.js';
import type { DocOptions } from './types.js';
import { blankToUndefined, isRecord, kindOf } from './values.js';
import { childChanges, isCodec, isPipe, isTransform, rebuildWith, schemaKind } from './zod-internals.js';

type PresenceKind = 'required' | 'optional' | 'nullable' | 'default';

type PresenceBuilder = (base: z.ZodType, defaultValue: unknown) => z.ZodType;

/** The schema of one DTO field: its type decorator's schema, documented, with its presence applied. */
export function buildField(cls: ClassTarget, field: FieldMeta, mode: SchemaMode): z.ZodType {
  const build = typeBuilder(cls, field);
  const kind = presenceKind(cls, field);
  let base = buildBase(cls, field, () => build(mode));
  if (field.doc) base = documented(base, mode, docMeta(field.doc));
  const defaultValue = mode === 'request' ? checkedDefault(cls, field, base) : undefined;
  return presenceBuilders[mode][kind](base, defaultValue);
}

/**
 * `base` with the field's `@Doc` keywords. A DTO's own schema (`@Field(schemaOf(Dto))`) is wrapped,
 * not copied: a copy is not that DTO's schema, and loses its field `error` codes and `@RequiredIf`.
 */
function documented(base: z.ZodType, mode: SchemaMode, meta: Record<string, unknown>): z.ZodType {
  return (dtoOfSchema(base, mode) ? z.lazy(() => base) : base).meta(meta);
}

/** Runs a field's type builder; a mistake it finds in the field's declaration is reported with the field. */
function buildBase(cls: ClassTarget, field: FieldMeta, build: () => z.ZodType): z.ZodType {
  try {
    return build();
  } catch (error) {
    if (!(error instanceof FieldSchemaError)) throw error;
    throw new Error(`nest-zod-kit: '${cls.name}.${field.key}': ${error.message}`, { cause: error });
  }
}

/**
 * What the field makes of its `@Default` value (so normalization applies: `' A@B.COM '` →
 * `'a@b.com'`); a value the field rejects is a mistake in the DTO, so it throws.
 */
function checkedDefault(cls: ClassTarget, field: FieldMeta, base: z.ZodType): unknown {
  if (!field.default) return undefined;
  const at = `${cls.name}.${field.key}`;
  const { value } = field.default;
  const schema = defaultSchema(base);
  const result = parseDefault(at, schema ?? base, value);
  if (!schema) return transformedDefault(at, { value, response: field.response }, result);
  if (result.success) return result.data;
  throw rejectedDefault(at, value, result.error.issues);
}

/**
 * `value` parsed by `schema`; a transform that throws on it is reported with the field `at`
 * (`Class.key`). The package's own errors (a nested DTO that cannot be built) name their field already.
 */
function parseDefault(at: string, schema: z.core.$ZodType, value: unknown): z.ZodSafeParseResult<unknown> {
  try {
    return z.safeParse(schema, value, { reportInput: true });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (reason.startsWith('nest-zod-kit:')) throw error;
    throw new Error(
      `nest-zod-kit: '${at}' has @Default(${formatDefault(value)}), which the field's transform throws on: ${reason}`,
      { cause: error },
    );
  }
}

/** The error for a `@Default` value with `issues`, on the field `at` (`Class.key`). */
function rejectedDefault(at: string, value: unknown, issues: readonly z.core.$ZodIssue[]): Error {
  const codes = toIssueDetails(issues, { errors: 'all' }).map((detail) => detail.code);
  return new Error(
    `nest-zod-kit: '${at}' has @Default(${formatDefault(value)}), which the field rejects (${codes.join(', ')}).`,
  );
}

/**
 * The default of a field that ends in a bare `.transform()`: one of the type it takes runs through
 * it, like a value sent, and must keep its type; one of another type is what the transform gives,
 * which only the field's `{ response }` (when it has one) can check.
 *
 * @param at the field (`Class.key`)
 * @param given the default value, and the field's `{ response }`
 * @param result the default run through the field
 */
function transformedDefault(
  at: string,
  given: { readonly value: unknown; readonly response: z.ZodType | undefined },
  result: z.ZodSafeParseResult<unknown>,
): unknown {
  const { value, response } = given;
  if (result.success) {
    if (kindOf(result.data) === kindOf(value)) return result.data;
    throw new Error(
      `nest-zod-kit: '${at}' has @Default(${formatDefault(value)}), a value the field turns into ${kindOf(result.data)}: give the default as the field's value, not as what a client sends.`,
    );
  }
  if (!result.error.issues.every(isTypeMismatch)) throw rejectedDefault(at, value, result.error.issues);
  const output = response ? parseDefault(at, response, value) : undefined;
  if (output?.success === false) throw rejectedDefault(at, value, output.error.issues);
  return value;
}

/**
 * Issues about what a value is, not about one of its rules: a default with only these, at any
 * depth, may be of the type the transform gives. An enum's or a literal's `invalid_value` is one:
 * `'USER'` is not an option of `z.enum(['admin', 'user'])`, but its uppercase transform gives it.
 */
const TYPE_ISSUES: ReadonlySet<string> = new Set([
  'invalid_type',
  'invalid_union',
  'invalid_value',
  'unrecognized_keys',
]);

/** True for an issue about what the value is (see `TYPE_ISSUES`). */
function isTypeMismatch(issue: z.core.$ZodIssue): boolean {
  return TYPE_ISSUES.has(issue.code);
}

/**
 * The schema a default is checked against. A default is a value of the property type, so every
 * conversion from what a client sends is left out, at any depth (array items, union options, …):
 * a preprocess (`@QueryInt`'s string → number, blank → `null`), a codec (`@QueryBool`'s string →
 * boolean) and the input side of `.transform(…).pipe(…)` give way to the schema after them.
 * `undefined` when the field ends in a bare `.transform()`, whose result no schema describes (see `checkedDefault`).
 */
function defaultSchema(schema: z.core.$ZodType): z.core.$ZodType | undefined {
  if (isPipe(schema)) {
    if (isTransform(schema.out)) return undefined;
    if (isCodec(schema) || converts(schema.in)) return defaultSchema(schema.out);
  }
  return rebuildWith(schema, { children: childChanges(schema, (child) => defaultSchema(child) ?? z.unknown()) });
}

/** True for a schema whose output is not what it was given: a transform, a codec, or a pipe ending in one. */
function converts(schema: z.core.$ZodType): boolean {
  return isTransform(schema) || isCodec(schema) || (isPipe(schema) && converts(schema.out));
}

/** A default value as it reads in source code, for the error message. */
function formatDefault(value: unknown): string {
  if (typeof value === 'bigint') return `${String(value)}n`;
  // `JSON.stringify` gives `undefined` (not a string) for `undefined`, functions and symbols.
  const json = JSON.stringify(value) as string | undefined;
  return json ?? String(value);
}

function typeBuilder(cls: ClassTarget, field: FieldMeta): SchemaBuilder {
  if (field.build) return field.build;
  throw new Error(`nest-zod-kit: '${cls.name}.${field.key}' has no type decorator (@Str, @Int, @Nested, @Field, …).`);
}

/** Which presence decorator the field has; two of them on one field is a mistake. */
function presenceKind(cls: ClassTarget, field: FieldMeta): PresenceKind {
  const found: [name: string, kind: PresenceKind][] = [];
  if (field.optional) found.push(['Optional', 'optional']);
  if (field.nullable) found.push(['Nullable', 'nullable']);
  if (field.default) found.push(['Default', 'default']);
  // The field itself is optional; the object-level refinement reports REQUIRED when the condition holds.
  if (field.requiredIf) found.push(['RequiredIf', 'optional']);
  const [first, ...rest] = found;
  if (!first) return 'required';
  if (rest.length > 0) {
    const names = found.map(([name]) => name).join(' and @');
    throw new Error(`nest-zod-kit: '${cls.name}.${field.key}' combines @${names}. Use one.`);
  }
  return first[1];
}

const presenceBuilders: Record<SchemaMode, Record<PresenceKind, PresenceBuilder>> = {
  // Request: blank strings become `null`, so a required field reports them as REQUIRED.
  request: {
    // A required literal or enum stays unwrapped, so it can be the key of a discriminated union.
    required: (base) => (isLiteralLike(base) ? base : blankAsNull(base)),
    optional: (base) => blankAsNull(base.nullable()).optional(),
    nullable: (base) => blankAsNull(base.nullable()),
    // A fresh copy per parse: a parsed default object or array the caller changes must not leak into the next one.
    default: (base, value) =>
      z.preprocess(
        blankToUndefined,
        base.default(() => copyOf(value) as never),
      ),
  },
  // Response: the shape only. Values are not normalized, defaults are not filled in (`default` is
  // required), and `@Check`/`@RequiredIf` do not apply (see `buildSchema`).
  response: {
    required: (base) => base,
    optional: (base) => base.nullable().optional(),
    nullable: (base) => base.nullable(),
    default: (base) => base,
  },
};

/** A deep copy of a default: plain objects, arrays and dates are copied; anything else is returned as is. */
function copyOf(value: unknown): unknown {
  if (Array.isArray(value) || value instanceof Date) return structuredClone(value);
  if (!isRecord(value)) return value;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null ? structuredClone(value) : value;
}

function isLiteralLike(schema: z.ZodType): boolean {
  const type = schemaKind(schema);
  return type === 'literal' || type === 'enum';
}

/** The OpenAPI keywords of `@Doc` / `@Dto(name, doc)`. */
export function docMeta(doc: DocOptions | undefined): Record<string, unknown> {
  if (!doc) return {};
  const meta: Record<string, unknown> = {};
  if (doc.description !== undefined) meta.description = doc.description;
  // `example` (OpenAPI 3.0), not `examples`: zod drops `examples` from schemas that transform.
  if (doc.example !== undefined) meta.example = doc.example;
  if (doc.deprecated) meta.deprecated = true;
  return meta;
}
