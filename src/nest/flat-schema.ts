import type { z } from 'zod';
import { collectMeta, type DtoClass } from '../core/metadata.js';
import { schemaOf } from '../core/schema.js';
import { documentedJsonSchema, standardSchema, standardValidate } from '../core/standard-schema-internals.js';
import { defsOf, type JsonSchema } from './openapi-json.js';
import { convertersOf, type DocSource, dtoSource, registerDocSource } from './openapi-schema.js';
import type { StandardSchema } from './validate.js';

type Defs = Readonly<Record<string, JsonSchema>>;

/** Where a whole DTO argument comes from: `@Query()` or `@Param()`. */
export type FlatPlace = 'query' | 'param';

const flatSchemas: Readonly<Record<FlatPlace, WeakMap<DtoClass, StandardSchema>>> = {
  query: new WeakMap(),
  param: new WeakMap(),
};
const owners = new WeakMap<object, DtoClass>();

/**
 * The DTO's request schema as a Standard Schema whose JSON Schema has the DTO's properties
 * at the root instead of a `$ref`. `@nestjs/swagger` expands a `@Query()` / `@Param()` object
 * into one parameter per property only for such an inline object; with a `$ref` it documents
 * no parameter at all. Validation is the DTO's own (see `flatSchemaOwner`). For `@Param()`, every
 * field is documented as required: OpenAPI requires path parameters (a route without one does not match).
 */
export function flatSchemaOf(dto: DtoClass, place: FlatPlace = 'query'): StandardSchema {
  const cached = flatSchemas[place].get(dto);
  if (cached) return cached;
  const zodSchema = schemaOf(dto);
  const root = (json: JsonSchema): JsonSchema => {
    const inlined = inlineRootRef(json);
    return place === 'param' ? allRequired(inlined) : inlined;
  };
  const source: DocSource = { ...dtoSource(dto), root };
  const schema: StandardSchema = standardSchema({
    validate: (value: unknown) => standardValidate(zodSchema, value),
    jsonSchema: convertersOf(source),
  });
  flatSchemas[place].set(dto, registerDocSource(schema, source));
  owners.set(schema, dto);
  return schema;
}

/** The DTO a schema from `flatSchemaOf` stands for. */
export function flatSchemaOwner(schema: object): DtoClass | undefined {
  return owners.get(schema);
}

/** How a whole `@Query()` / `@Param()` DTO is named in errors, and what carries it. */
const PLACES: Readonly<Record<FlatPlace, { readonly decorator: string; readonly carrier: string }>> = {
  query: { decorator: '@Query()', carrier: 'a query string' },
  param: { decorator: '@Param()', carrier: 'a path' },
};

/**
 * A whole `@Query()` / `@Param()` DTO is sent as `name=value` pairs of strings: a field holding an
 * object or an array (other than `@QueryArray`) cannot be sent that way (Express and Fastify parse
 * `a[b]=1` as the key `a[b]`, and one `?tags=a` as a string), and a field that takes no string at
 * all (`@Int`, `@Num`, `@Bool`, `z.number()`) always fails. Both are refused at startup.
 *
 * @throws Error naming the fields, the DTO and the route
 */
export function assertFlatFields(dto: DtoClass, place: FlatPlace, usedBy: string): void {
  const { decorator, carrier } = PLACES[place];
  const structured = structuredFields(dto);
  if (structured.length > 0) {
    throw new Error(
      `nest-zod-kit: ${usedBy}: ${decorator} ${structured.join(', ')}: an object or an array cannot travel in ${carrier}. Use @QueryArray for a list in a query, or move the field into the body.`,
    );
  }
  const stringless = stringlessFields(dto);
  if (stringless.length === 0) return;
  throw new Error(
    `nest-zod-kit: ${usedBy}: ${decorator} ${stringless.join(', ')}: every value in ${carrier} is a string, which this field never accepts. Use @QueryInt or @QueryBool (or z.coerce) for a number or a boolean.`,
  );
}

/** The fields (as `Dto.field`) whose schema is an object or an array (other than `@QueryArray`). */
function structuredFields(dto: DtoClass): string[] {
  const json = inlineRootRef(documentedJsonSchema(schemaOf(dto), 'input', { target: 'openapi-3.0' }));
  const defs = defsOf(json, 'definitions');
  // A DTO is always an object with `properties` (empty for a DTO without fields).
  const properties = json.properties as Readonly<Record<string, JsonSchema>>;
  const fields = collectMeta(dto).fields;
  return Object.entries(properties)
    .filter(([key, property]) => fields.get(key)?.buildBy !== 'QueryArray' && carriesStructure(property, defs))
    .map(([key]) => `${dto.name}.${key}`);
}

/**
 * Strings a number or a boolean that reads strings (`@QueryInt`, `@QueryBool`, `z.coerce`) accepts,
 * and the numbers of a numeric enum or literal behind a coercion (`0`).
 */
const STRING_SAMPLES = ['1', '0', 'true'];

/** The fields (as `Dto.field`) that fail with a wrong type for every string sample: they take no string. */
function stringlessFields(dto: DtoClass): string[] {
  const keys = [...collectMeta(dto).fields.keys()];
  return keys
    .filter((key) => STRING_SAMPLES.every((sample) => isWrongType(dto, key, sample)))
    .map((key) => `${dto.name}.${key}`);
}

function isWrongType(dto: DtoClass, key: string, sample: string): boolean {
  let issues: readonly z.core.$ZodIssue[];
  try {
    issues = schemaOf(dto).safeParse({ [key]: sample }).error?.issues ?? [];
  } catch {
    // A schema that cannot parse the sample (a throwing transform, a recursion zod cannot finish) is not refused.
    return false;
  }
  return issues.some((issue) => isOfField(issue.path, key) && takesNoString(issue));
}

/** The field itself, or one item of it (`@QueryArray` reads a single value as a list of one). */
function isOfField(path: readonly PropertyKey[], key: string): boolean {
  return path[0] === key && (path.length === 1 || (path.length === 2 && typeof path[1] === 'number'));
}

/**
 * The issue says no string is accepted: a wrong type, a value that is none of the allowed ones when
 * none is a string (a numeric enum, `@Literal(1)`, `@Literal(true)`), or a union every option of
 * which says so (`z.int().or(z.boolean())`).
 */
function takesNoString(issue: z.core.$ZodIssue): boolean {
  if (issue.code === 'invalid_type') return true;
  if (issue.code === 'invalid_value') return !issue.values.some((value) => typeof value === 'string');
  if (issue.code !== 'invalid_union') return false;
  return issue.errors.length > 0 && issue.errors.every((option) => option.some(takesNoString));
}

/**
 * A parameter in a route path (path-to-regexp): `:id`, `:id(\\d+)`, `*splat`, `{/:id}`, a Unicode
 * name (`:ид`), or a quoted one (`:"foo-bar"`, with `\\` escapes).
 */
const PATH_PARAMETER = /[:*](?:"((?:[^"\\]|\\.)*)"|([$_\p{ID_Start}][$\u200C\u200D\p{ID_Continue}]*))/gu;

/** The parameter names in a route path. */
function pathParameters(path: string): string[] {
  return [...path.matchAll(PATH_PARAMETER)].map(
    ([, quoted, name]) => quoted?.replace(/\\(.)/gsu, '$1') ?? String(name),
  );
}

/**
 * A whole `@Param()` DTO holds the route's path parameters: a field that no path of the route
 * names would always be missing (and OpenAPI would list a path parameter the path does not have),
 * so it is refused at startup. `paths` are every path the route answers on (module, controller and
 * method paths); the app's global prefix is not known when routes are bound, so it does not count.
 *
 * @throws Error naming the fields, the DTO and the route
 */
export function assertPathFields(dto: DtoClass, paths: readonly string[], usedBy: string): void {
  const names = new Set(paths.flatMap(pathParameters));
  const missing = [...collectMeta(dto).fields.keys()].filter((key) => !names.has(key));
  if (missing.length === 0) return;
  throw new Error(
    `nest-zod-kit: ${usedBy}: @Param() ${missing.map((key) => `${dto.name}.${key}`).join(', ')}: not a parameter of the route's path. A whole @Param() DTO holds path parameters only: add :${String(missing[0])} to the path, or leave the field out (OmitDto/PickDto).`,
  );
}

/**
 * True for a schema of an object or an array only: through `$ref` and `allOf`, and for `anyOf` /
 * `oneOf` when every alternative is one (a union with a string can still be sent as a string).
 */
function carriesStructure(schema: JsonSchema, defs: Defs, seen = new Set<string>()): boolean {
  if (schema.type === 'object' || schema.type === 'array' || 'properties' in schema || 'items' in schema) return true;
  const branches = (key: string): readonly JsonSchema[] => (schema[key] ?? []) as readonly JsonSchema[];
  if (branches('allOf').some((branch) => carriesStructure(branch, defs, seen))) return true;
  const alternatives = [...branches('anyOf'), ...branches('oneOf')];
  if (alternatives.length > 0 && alternatives.every((branch) => carriesStructure(branch, defs, seen))) return true;
  return typeof schema.$ref === 'string' && refCarriesStructure(schema.$ref, defs, seen);
}

/** The definition a `$ref` points at carries structure; each definition is walked once. */
function refCarriesStructure(ref: string, defs: Defs, seen: Set<string>): boolean {
  const name = ref.slice(ref.lastIndexOf('/') + 1);
  const def = defs[name];
  if (seen.has(name) || !def) return false;
  seen.add(name);
  return carriesStructure(def, defs, seen);
}

/** A path parameter is always required. A DTO's flat schema always has `properties`. */
function allRequired(json: JsonSchema): JsonSchema {
  const keys = Object.keys(json.properties as Readonly<Record<string, JsonSchema>>);
  return keys.length > 0 ? { ...json, required: keys } : json;
}

/**
 * `{ $ref: '#/definitions/X', definitions: { X, … } }` → `{ …X, definitions: { … } }`
 * (or `$defs`, by JSON Schema target). Anything else is returned as it is.
 */
export function inlineRootRef(json: JsonSchema): JsonSchema {
  const ref = json.$ref;
  const key = json.definitions ? 'definitions' : '$defs';
  const defs = json[key] as Readonly<Record<string, JsonSchema>> | undefined;
  if (typeof ref !== 'string' || !defs) return json;
  const name = ref.slice(ref.lastIndexOf('/') + 1);
  const root = defs[name];
  if (!root) return json;
  const { [name]: _root, ...rest } = defs;
  // A DTO that refers to itself keeps its definition for the inner `$ref`s.
  const others = JSON.stringify([rest, root]).includes(`"${ref}"`) ? defs : rest;
  const { $ref: _ref, [key]: _defs, ...top } = json;
  return { ...top, ...root, ...(Object.keys(others).length > 0 ? { [key]: others } : {}) };
}
