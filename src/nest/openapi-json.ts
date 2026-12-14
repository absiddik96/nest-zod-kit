import { createHash } from 'node:crypto';

/**
 * JSON Schema rewrites for the documents `@nestjs/swagger` builds from zod's output (see
 * `openapi-schema.ts`). Pure functions over plain JSON: each returns a new document.
 */

/** A JSON Schema document or node. */
export type JsonSchema = Record<string, unknown>;

/** Where a document keeps its definitions, by JSON Schema target. */
export type DefsKey = '$defs' | 'definitions';

/** zod's key for definitions: `$defs` for draft 2020-12, `definitions` for the others. */
export function defsKeyOf(target: string): DefsKey {
  return target === 'draft-2020-12' ? '$defs' : 'definitions';
}

/** The definitions of a document (empty when it has none). */
export function defsOf(json: JsonSchema, key: DefsKey): Readonly<Record<string, JsonSchema>> {
  return (json[key] ?? {}) as Readonly<Record<string, JsonSchema>>;
}

/** `json` with `defs` as its definitions (left out when there are none). */
export function withDefs(json: JsonSchema, key: DefsKey, defs: Readonly<Record<string, JsonSchema>>): JsonSchema {
  const { [key]: _old, ...rest } = json;
  return Object.keys(defs).length > 0 ? { ...rest, [key]: defs } : rest;
}

/** Keys whose values are data, not schemas: never rewritten. */
const DATA_KEYS = new Set(['example', 'examples', 'default', 'enum', 'const']);

/** Keys whose values map names (field names, definition names) to schemas. */
const SCHEMA_MAPS = new Set(['properties', 'patternProperties', 'definitions', '$defs', 'dependentSchemas']);

/** A deep copy of `value` with `rewrite` applied to every schema node, children first. */
export function mapSchemas(value: unknown, rewrite: (node: JsonSchema) => JsonSchema): unknown {
  if (Array.isArray(value)) return (value as readonly unknown[]).map((item) => mapSchemas(item, rewrite));
  if (value === null || typeof value !== 'object') return value;
  const node: JsonSchema = {};
  for (const [key, child] of Object.entries(value as Readonly<Record<string, unknown>>)) {
    node[key] = mapChild(key, child, rewrite);
  }
  return rewrite(node);
}

function mapChild(key: string, child: unknown, rewrite: (node: JsonSchema) => JsonSchema): unknown {
  if (DATA_KEYS.has(key)) return child;
  if (!SCHEMA_MAPS.has(key) || child === null || typeof child !== 'object' || Array.isArray(child)) {
    return mapSchemas(child, rewrite);
  }
  // A field may be named like a keyword (`default`, `enum`): each entry is a schema, whatever its name.
  return Object.fromEntries(
    Object.entries(child as Readonly<Record<string, unknown>>).map(([name, schema]) => [
      name,
      mapSchemas(schema, rewrite),
    ]),
  );
}

/** The name a `$ref` with `prefix` points at (`#/definitions/X` → `X`); `undefined` for any other node. */
export function refName(node: JsonSchema, prefix: string): string | undefined {
  return typeof node.$ref === 'string' && node.$ref.startsWith(prefix) ? node.$ref.slice(prefix.length) : undefined;
}

/** `value` with every `$ref` (with `prefix`, `#/definitions/` by default) to a renamed name pointing at its new name. */
export function renameRefs(value: unknown, names: ReadonlyMap<string, string>, prefix = '#/definitions/'): unknown {
  return mapSchemas(value, (node) => {
    const name = names.get(refName(node, prefix) ?? '');
    return name === undefined ? node : { ...node, $ref: prefix + name };
  });
}

/** The document with some definitions renamed, and every `$ref` to them. */
export function renameDefs(json: JsonSchema, key: DefsKey, names: ReadonlyMap<string, string>): JsonSchema {
  if (names.size === 0) return json;
  const renamed = renameRefs(json, names, `#/${key}/`) as JsonSchema;
  const defs = Object.entries(defsOf(renamed, key)).map(([name, def]) => [names.get(name) ?? name, def] as const);
  return withDefs(renamed, key, Object.fromEntries(defs));
}

/** The names of the `$ref`s (with `prefix`) anywhere in `value`, in the order of its sorted text. */
export function refNamesIn(value: unknown, prefix: string): string[] {
  const names: string[] = [];
  mapSchemas(JSON.parse(stableJson(value)), (node) => {
    const name = refName(node, prefix);
    if (name !== undefined) names.push(name);
    return node;
  });
  return names;
}

/** JSON with object keys sorted: two equal schemas give the same text whatever their key order. */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, child: unknown) =>
    child !== null && typeof child === 'object' && !Array.isArray(child)
      ? Object.fromEntries(Object.entries(child).sort(([a], [b]) => (a < b ? -1 : 1)))
      : child,
  );
}

/** zod's names for definitions it made up (cycles without `meta({ id })`), and ours for an id-less root. */
const UNNAMED = /^__(schema\d+|root)$/;

/**
 * Names the definitions zod made up (`__schema0`, …) after their content: `Recursive_<hash>`.
 * zod restarts its numbering in every conversion, and `@nestjs/swagger` merges the definitions of
 * all of them into one `components.schemas`, so `__schema0` of two DTOs would overwrite each other.
 * The hash covers the made-up definitions a definition reaches too (see `canonicalText`), so two
 * made-up definitions with one content (two `z.json()` instances) get one name and are kept once.
 */
export function nameUnnamedDefs(json: JsonSchema, key: DefsKey): JsonSchema {
  const defs = defsOf(json, key);
  const unnamed = Object.keys(defs).filter((name) => UNNAMED.test(name));
  if (unnamed.length === 0) return json;
  const names = new Map<string, string>();
  for (const name of unnamed) {
    const hash = createHash('sha256')
      .update(canonicalText(name, defs, key))
      .digest('hex');
    names.set(name, `Recursive_${hash.slice(0, 12)}`);
  }
  return renameDefs(json, key, names);
}

/**
 * The made-up definition `start` and every made-up definition it reaches, as one text. Refs
 * between them are numbered in the order a walk from `start` first meets them (`~`, `~1`, …), so
 * the text follows their content, not zod's numbering, and two schemas that only differ in a
 * definition they refer to get two texts.
 */
function canonicalText(start: string, defs: Readonly<Record<string, JsonSchema>>, key: DefsKey): string {
  const order: string[] = [];
  const visit = (name: string): void => {
    if (order.includes(name)) return;
    order.push(name);
    for (const target of refNamesIn(defs[name], `#/${key}/`)) if (UNNAMED.test(target)) visit(target);
  };
  visit(start);
  const numbers = new Map(order.map((name, index) => [name, index === 0 ? '~' : `~${String(index)}`]));
  return order.map((name) => stableJson(renameRefs(defs[name], numbers, `#/${key}/`))).join('\n');
}

/**
 * An id-less root that refers to itself (zod writes `$ref: '#'`) is moved into a definition
 * (`__root`, named by `nameUnnamedDefs`): in an OpenAPI document `#` is the whole document.
 */
export function extractSelfRefRoot(json: JsonSchema, key: DefsKey): JsonSchema {
  if (!stableJson(json).includes('"$ref":"#"')) return json;
  const ref = { $ref: `#/${key}/__root` };
  const rewritten = mapSchemas(json, (node) => (node.$ref === '#' ? { ...node, ...ref } : node)) as JsonSchema;
  const { [key]: defs, $schema, ...root } = rewritten;
  const top = $schema === undefined ? ref : { $schema, ...ref };
  return { ...top, [key]: { ...(defs as Record<string, JsonSchema> | undefined), __root: root } };
}

function isSchemaObject(value: unknown): value is JsonSchema {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** A schema that matches `null` only, in OpenAPI 3.0 (`nullable` counts only next to `type`, which has no `null`). */
const NULL_ONLY: JsonSchema = { type: 'object', nullable: true, enum: [null] };

/** Annotations that stay on a nullable schema when its type moves into `anyOf`. */
const ANNOTATIONS = new Set(['description', 'example', 'default', 'deprecated', 'title', 'readOnly', 'writeOnly']);

/** Keywords that hold other schemas a value must (also) match: `nullable` does not reach into them. */
const COMBINATORS = ['$ref', 'allOf', 'anyOf', 'oneOf', 'not'];

/** JSON Schema keywords OpenAPI 3.0 does not have (zod writes them for `z.file()`). */
const NOT_IN_OPENAPI_30 = ['contentEncoding', 'contentMediaType', 'contentSchema'];

/**
 * One schema node rewritten for OpenAPI 3.0.3: `type: 'null'` (`z.literal(null)`) as a schema that
 * matches `null` only, without the keywords 3.0 does not have, and nullable as 3.0 reads it
 * (`nullableForOpenApi30`). A bare `{ allOf: [<schema>] }` is that schema: zod wraps a `$ref` so
 * on one side only, which would make the two sides of a DTO (and two recursive definitions) differ.
 */
export function forOpenApi30(node: JsonSchema): JsonSchema {
  const [only, ...others] = Object.keys(node);
  const members = node.allOf as readonly unknown[];
  if (only === 'allOf' && others.length === 0 && members.length === 1 && isSchemaObject(members[0])) return members[0];
  let next = node;
  if (NOT_IN_OPENAPI_30.some((keyword) => keyword in next)) {
    next = Object.fromEntries(Object.entries(next).filter(([keyword]) => !NOT_IN_OPENAPI_30.includes(keyword)));
  }
  if (next.type === 'null') {
    const { type: _type, enum: _enum, const: _const, ...rest } = next;
    next = { ...rest, ...NULL_ONLY };
  }
  return nullableForOpenApi30(next);
}

/**
 * OpenAPI 3.0.3 lets `nullable: true` add `null` only to the `type` next to it, and an `enum` must
 * list `null` itself. zod writes `{ nullable: true, allOf: [{ $ref }] }` (or with `oneOf`),
 * `{ nullable: true, type: 'string', allOf: [<pattern>, <pattern>] }` (two patterns) and
 * `{ nullable: true, enum: [...] }`, which strict tools read as "not null": `null` fails the
 * `allOf` branches. Rewritten as `{ anyOf: [<schema>, <null only>] }` and `enum: [..., null]`.
 */
export function nullableForOpenApi30(node: JsonSchema): JsonSchema {
  if (node.nullable !== true) return node;
  const values: unknown = node.enum;
  if (Array.isArray(values)) return values.includes(null) ? node : { ...node, enum: [...(values as unknown[]), null] };
  if (!COMBINATORS.some((key) => key in node)) return node;
  const annotations: JsonSchema = {};
  const inner: JsonSchema = {};
  for (const [key, value] of Object.entries(node)) {
    if (key !== 'nullable') (ANNOTATIONS.has(key) ? annotations : inner)[key] = value;
  }
  return { ...annotations, anyOf: [...branchesOf(inner), NULL_ONLY] };
}

/** The alternatives a schema stands for: its `anyOf` branches, the one schema of an `allOf`, or itself. */
function branchesOf(schema: JsonSchema): unknown[] {
  const keys = Object.keys(schema);
  const only = keys.length === 1 ? keys[0] : undefined;
  if (only === 'anyOf') return schema.anyOf as unknown[];
  if (only === 'allOf' && (schema.allOf as unknown[]).length === 1) return schema.allOf as unknown[];
  return [schema];
}
