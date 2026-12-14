import { z } from 'zod';

/**
 * The module that reads the Standard Schema property (`~standard`) of zod schemas and builds this
 * package's own Standard Schemas (with Standard JSON Schema converters, as `@nestjs/swagger` reads
 * them). zod's other internals are read in `zod-internals.ts`. Written against zod 4.6.6+;
 * test/core/standard-schema-internals.test.ts pins what is relied on. Not exported from the package entries.
 */

type JsonSchema = Record<string, unknown>;

/** What a Standard JSON Schema converter is called with: zod (4.6.6+) passes `libraryOptions` on to `toJSONSchema`. */
interface ConverterOptions {
  readonly target: string;
  readonly libraryOptions?: Readonly<Record<string, unknown>>;
}

/** The Standard JSON Schema converters zod (4.6.6+) puts on every schema, under `~standard.jsonSchema`. */
interface JsonSchemaConverter {
  readonly input: (options: ConverterOptions) => JsonSchema;
  readonly output: (options: ConverterOptions) => JsonSchema;
}

/** A Standard Schema (zod, valibot, arktype, …), as far as `standardValidate` reads it. */
interface ValidatingSchema<R> {
  readonly '~standard': { readonly validate: (value: unknown) => R };
}

/** A Standard Schema built by this package, with Standard JSON Schema converters. */
interface OwnStandardSchema<R> {
  readonly '~standard': {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (value: unknown) => R;
    readonly jsonSchema: JsonSchemaConverter;
  };
}

/**
 * Validates `value` with any Standard Schema's `~standard.validate`.
 *
 * @example
 * standardValidate(z.string(), 'a'); // { value: 'a' }
 */
export function standardValidate<R>(schema: ValidatingSchema<R>, value: unknown): R {
  return schema['~standard'].validate(value);
}

/**
 * The JSON Schema of a zod schema's input or output side, through its Standard JSON Schema
 * converter (`~standard.jsonSchema`, zod 4.6.6+), as `@nestjs/swagger` reads it.
 *
 * @example
 * standardJsonSchema(z.string(), 'input', { target: 'draft-2020-12' }); // { type: 'string', … }
 */
export function standardJsonSchema(schema: z.ZodType, io: 'input' | 'output', options: ConverterOptions): JsonSchema {
  const converter: JsonSchemaConverter = schema['~standard'].jsonSchema;
  return converter[io](options);
}

/**
 * A Standard Schema (version 1, vendor `nest-zod-kit`) made of `validate` and JSON Schema converters.
 *
 * @example
 * standardSchema({ validate: (value) => ({ value }), jsonSchema: { input: () => ({}), output: () => ({}) } });
 */
export function standardSchema<R>(parts: {
  readonly validate: (value: unknown) => R;
  readonly jsonSchema: JsonSchemaConverter;
}): OwnStandardSchema<R> {
  return {
    '~standard': { version: 1, vendor: 'nest-zod-kit', validate: parts.validate, jsonSchema: parts.jsonSchema },
  };
}

/**
 * Gives a zod schema the package's own Standard JSON Schema converters, through zod's own
 * `~standard` setter; validation stays zod's. Only for a schema the package built: it changes the object.
 *
 * @example
 * replaceJsonSchema(schemaOf(Dto), { input: (options) => …, output: (options) => … });
 */
export function replaceJsonSchema(schema: z.ZodType, jsonSchema: JsonSchemaConverter): void {
  const own: Record<'~standard', unknown> = schema;
  own['~standard'] = { ...schema['~standard'], jsonSchema };
}

/**
 * A copy of a zod schema (zod's `clone()`: same definition, the original as its parent) with the
 * package's own Standard JSON Schema converters. It validates exactly like the original.
 *
 * @example
 * const copy = withJsonSchema(userSchema, { input: …, output: … });
 */
export function withJsonSchema<T extends z.ZodType>(schema: T, jsonSchema: JsonSchemaConverter): T {
  const copy = schema.clone();
  replaceJsonSchema(copy, jsonSchema);
  return copy;
}

/** The `meta({ id })` of a schema in zod's global registry, if any. */
export function schemaIdOf(schema: z.core.$ZodType): string | undefined {
  const id: unknown = z.globalRegistry.get(schema)?.id;
  return typeof id === 'string' ? id : undefined;
}

/** Called for every schema zod converts, with the JSON Schema written for it (zod's `override` hook). */
type Visit = (schema: z.core.$ZodType, json: JsonSchema) => void;

/** Options of `documentedJsonSchema`. */
interface DocumentedJsonSchemaOptions {
  /** `draft-2020-12`, `draft-07`, `openapi-3.0`, … */
  readonly target: string;
  readonly visit?: Visit;
}

const DATE_TIME = { type: 'string', format: 'date-time' } as const;
const INT64 = { type: 'integer', format: 'int64' } as const;

/**
 * The JSON Schema of a zod schema's input or output side for documentation (`z.toJSONSchema`,
 * not the schema's `~standard` converter, which the package may have replaced). What JSON Schema
 * cannot represent becomes `{}` instead of throwing, except dates (`string`, `date-time`) and
 * bigints (`integer`, `int64`) on the output side, or coerced from what a request sends.
 *
 * @example
 * documentedJsonSchema(z.date(), 'output', { target: 'openapi-3.0' }); // { type: 'string', format: 'date-time' }
 */
export function documentedJsonSchema(
  schema: z.ZodType,
  io: 'input' | 'output',
  options: DocumentedJsonSchemaOptions,
): JsonSchema {
  const override = (context: { readonly zodSchema: z.core.$ZodType; readonly jsonSchema: JsonSchema }): void => {
    const { zodSchema, jsonSchema } = context;
    if (Object.keys(jsonSchema).length === 0) Object.assign(jsonSchema, representation(zodSchema, io));
    options.visit?.(zodSchema, jsonSchema);
  };
  const target = options.target as NonNullable<Parameters<typeof z.toJSONSchema>[1]>['target'];
  return z.toJSONSchema(schema, { target, io, unrepresentable: 'any', override });
}

/** How a date or a bigint travels as JSON; nothing for any other type, or for a request that cannot send it. */
function representation(schema: z.core.$ZodType, io: 'input' | 'output'): JsonSchema {
  const { type, coerce } = schema._zod.def as { readonly type: string; readonly coerce?: boolean };
  if (io === 'input' && coerce !== true) return {};
  if (type === 'date') return { ...DATE_TIME };
  if (type === 'bigint') return { ...INT64 };
  return {};
}
