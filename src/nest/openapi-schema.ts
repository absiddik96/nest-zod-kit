import type { z } from 'zod';
import { dtoClassNamed, isComponentName, VALIDATION_FAILED_COMPONENT, wasRedeclared } from '../core/dto-names.js';
import { collectMeta, type DtoClass, dtoName } from '../core/metadata.js';
import { schemaOf } from '../core/schema.js';
import { isRecord } from '../core/values.js';
import { regexesOf } from '../core/zod-internals.js';
import { documentedJsonSchema, replaceJsonSchema, schemaIdOf } from '../core/standard-schema-internals.js';
import { failingField } from './startup-build.js';
import {
  defsKeyOf,
  defsOf,
  extractSelfRefRoot,
  forOpenApi30,
  type JsonSchema,
  mapSchemas,
  nameUnnamedDefs,
  withDefs,
} from './openapi-json.js';

/** `input`: what a request sends. `output`: what a response holds. */
export type Io = 'input' | 'output';

/** A schema the package documents, and how errors name it. */
export interface DocSource {
  /** The zod schema of each side (worked out on first use): a DTO's response side is its response schema. */
  readonly schema: (io: Io) => z.ZodType;
  /** What it is, for errors: `@Dto('CreateJobRequest')`, `@Body() (index 0, typed Object) of JobsController.create`. */
  readonly origin: string;
  /** The DTO, when the schema is one: its root is its component, and an error names the failing field. */
  readonly dto?: DtoClass;
  /** Rewrites the finished JSON Schema (a whole `@Query()` DTO is inlined, see `flat-schema.ts`). */
  readonly root?: (json: JsonSchema) => JsonSchema;
}

const SIDE: Readonly<Record<Io, string>> = { input: 'request', output: 'response' };

/**
 * The JSON Schema of one side of a documented schema, the same in every call (no state is kept
 * between calls): zod's, with what JSON cannot represent as `{}` (dates and bigints as strings and
 * int64), a DTO's `required` as the runtime has it, OpenAPI 3.0 forms for that target, and zod's
 * made-up definition names replaced by names from their content. Each DTO is a definition named
 * after it. `createOpenApiDocument` puts these together into one document (see `openapi-document.ts`).
 *
 * @throws Error naming the schema (and the field) when it cannot be documented, or a `meta({ id })` that
 *   is no valid component name or names a `@Dto` it is not
 */
export function documentedJson(source: DocSource, io: Io, target: string): JsonSchema {
  const key = defsKeyOf(target);
  const ids = new Map<string, z.core.$ZodType>();
  const visit = (schema: z.core.$ZodType, json: JsonSchema): void => {
    const id = schemaIdOf(schema);
    if (id !== undefined) ids.set(id, schema);
    withoutFlaggedPatterns(schema, json);
  };
  const where = `the ${SIDE[io]} schema of ${source.origin}`;
  const converted = extractSelfRefRoot(convert(source, io, { target, visit }), key);
  const dtos = dtoDefinitions(ids, where);
  const defs = Object.entries(defsOf(converted, key)).map(([name, def]) => {
    assertComponentName(name, where);
    const dto = dtos.get(name);
    return [name, dto && io === 'input' ? withRequired(def, dto) : def] as const;
  });
  let json = withDefs(converted, key, Object.fromEntries(defs));
  if (target === 'openapi-3.0') json = mapSchemas(json, forOpenApi30) as JsonSchema;
  json = nameUnnamedDefs(json, key);
  return source.root ? source.root(json) : json;
}

function convert(source: DocSource, io: Io, options: Parameters<typeof documentedJsonSchema>[2]): JsonSchema {
  try {
    return documentedJsonSchema(source.schema(io), io, options);
  } catch (error) {
    const mode = io === 'input' ? 'request' : 'response';
    const field = source.dto ? failingField(source.dto, { mode, io, target: options.target }) : undefined;
    const where = field === undefined ? '' : ` (field '${field}')`;
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `nest-zod-kit: the ${SIDE[io]} schema of ${source.origin} cannot be documented: ${reason}${where}`,
      {
        cause: error,
      },
    );
  }
}

/** Regex flags a JSON Schema `pattern` cannot carry: `i` (case), `m` (lines) and `s` (dot matches newlines). */
const UNWRITABLE_FLAGS = /[ims]/;

/**
 * Leaves out the `pattern` of a regex with a flag JSON Schema has no way to write: without it, the
 * document would reject values the server accepts (`/^ab$/i` and `'AB'`). zod writes one regex as
 * `pattern` and several as `allOf` members.
 */
function withoutFlaggedPatterns(schema: z.core.$ZodType, json: JsonSchema): void {
  const flagged = new Set(
    regexesOf(schema)
      .filter((regex) => UNWRITABLE_FLAGS.test(regex.flags))
      .map((regex) => regex.source),
  );
  if (flagged.size === 0) return;
  if (typeof json.pattern === 'string' && flagged.has(json.pattern)) delete json.pattern;
  if (!Array.isArray(json.allOf)) return;
  const kept = (json.allOf as unknown[]).filter((member) => !(isRecord(member) && flagged.has(String(member.pattern))));
  if (kept.length > 0) json.allOf = kept;
  else delete json.allOf;
}

/** @throws Error when a definition name cannot be an OpenAPI component name */
function assertComponentName(name: string, where: string): void {
  if (isComponentName(name)) return;
  throw new Error(
    `nest-zod-kit: ${where}: '${name}' is no valid OpenAPI component name (letters, digits, '.', '_' and '-' only). Rename its meta({ id }).`,
  );
}

/**
 * The definitions that are DTOs, by name. A schema with `meta({ id })` named like a `@Dto` that
 * it is not would silently replace the DTO's component (or the other way round): an error. So is
 * `meta({ id: 'ValidationFailedResponse' })` on any schema but the package's own.
 */
function dtoDefinitions(ids: ReadonlyMap<string, z.core.$ZodType>, where: string): Map<string, DtoClass> {
  const dtos = new Map<string, DtoClass>();
  for (const [id, schema] of ids) {
    if (id === VALIDATION_FAILED_COMPONENT && !sources.has(schema)) {
      throw new Error(
        `nest-zod-kit: ${where}: meta({ id: '${id}' }) is the name of the package's own component (the validation error body). Choose another id.`,
      );
    }
    const owner = dtoClassNamed(id) as DtoClass | undefined;
    if (owner === undefined) continue;
    const { matches, failure } = sideOf(owner, schema);
    if (!matches) {
      if (wasRedeclared(id)) {
        throw new Error(
          `nest-zod-kit: ${where}: two classes use @Dto('${id}') (a hot reload, or two DTOs with one name). Restart the app, or rename one.`,
        );
      }
      throw new Error(
        `nest-zod-kit: ${where}: meta({ id: '${id}' }) is also the name of @Dto('${id}') (class ${owner.name}). Two schemas cannot share one OpenAPI component name: rename one.`,
        { cause: failure },
      );
    }
    dtos.set(id, owner);
  }
  return dtos;
}

/**
 * Whether `schema` is the request or the response schema of `dto`. Each side is built on its own:
 * a DTO used in responses only may have a request side that cannot be built. `failure`: the build
 * error of a side, given as the cause of the clash it then is.
 */
function sideOf(dto: DtoClass, schema: z.core.$ZodType): { readonly matches: boolean; readonly failure?: unknown } {
  let failure: unknown;
  for (const mode of ['request', 'response'] as const) {
    try {
      if (schemaOf(dto, mode) === schema) return { matches: true };
    } catch (error) {
      failure ??= error;
    }
  }
  return { matches: false, failure };
}

/**
 * A DTO's request definition with `required` as the runtime has it: the fields a request without
 * them fails on. zod's own list misses some (`@Nullable()` with a field that preprocesses) and
 * cannot know `@RequiredIf` (never required). When the DTO cannot be parsed without input (a
 * transform or check that throws), zod's own list stays.
 */
function withRequired(def: JsonSchema, dto: DtoClass): JsonSchema {
  const required = requiredKeys(dto);
  if (required === undefined) return def;
  const { required: _zod, ...rest } = def;
  return required.length > 0 ? { ...rest, required } : rest;
}

function requiredKeys(dto: DtoClass): string[] | undefined {
  let missing: Set<string>;
  try {
    const result = schemaOf(dto).safeParse({});
    // A missing field fails with zod's own issue; `custom` ones come from `@RequiredIf` and `@Check`.
    const issues = result.error?.issues.filter((issue) => issue.code !== 'custom' && issue.path.length === 1) ?? [];
    missing = new Set(issues.map((issue) => String(issue.path[0])));
  } catch {
    return undefined;
  }
  return [...collectMeta(dto).fields.values()]
    .filter((field) => field.requiredIf === undefined && missing.has(field.key))
    .map((field) => field.key);
}

/** The documented source of a DTO's schemas: the request schema, and the response schema for a response. */
export function dtoSource(dto: DtoClass): DocSource {
  return {
    schema: (io) => schemaOf(dto, io === 'input' ? 'request' : 'response'),
    origin: `@Dto('${dtoName(dto)}')`,
    dto,
  };
}

/** Standard JSON Schema converters that document `source`. */
export function convertersOf(source: DocSource) {
  return {
    input: (options: { readonly target: string }) => documentedJson(source, 'input', options.target),
    output: (options: { readonly target: string }) => documentedJson(source, 'output', options.target),
  };
}

/**
 * The source each schema the package documents stands for, so `createOpenApiDocument` documents
 * it as its converters do. Written once per schema, when the package makes or binds it; never changed.
 */
const sources = new WeakMap<object, DocSource>();

/** Records the source a schema the package made (a whole `@Query()` DTO, an argument's schema) stands for. */
export function registerDocSource<T extends object>(schema: T, source: DocSource): T {
  sources.set(schema, source);
  return schema;
}

/** The source of a schema the package documents (`documentOwnSchema`, `registerDocSource`). */
export function docSourceOf(schema: unknown): DocSource | undefined {
  return schema !== null && typeof schema === 'object' ? sources.get(schema) : undefined;
}

/**
 * A schema the package built, given the converters that document `source` (once; it validates as
 * before). Swagger's own conversion (`SwaggerModule.createDocument`) then documents it as the package does.
 */
export function documentOwnSchema(schema: z.ZodType, source: DocSource): z.ZodType {
  if (!sources.has(schema)) {
    replaceJsonSchema(schema, convertersOf(source));
    sources.set(schema, source);
  }
  return schema;
}

/** `schemaOf(dto)`, documented: what the binder writes for a body. */
export function documentedDtoSchema(dto: DtoClass): z.ZodType {
  return documentOwnSchema(schemaOf(dto), dtoSource(dto));
}

/** `schemaOf(dto, 'response')`, documented: what `@Returns(dto)` documents. */
export function documentedResponseSchema(dto: DtoClass): z.ZodType {
  return documentOwnSchema(schemaOf(dto, 'response'), dtoSource(dto));
}
