import { dtoClassNamed } from '../core/dto-names.js';
import { type DtoClass, dtoName } from '../core/metadata.js';
import { isClassicZodSchema } from '../core/zod-internals.js';
import {
  type DefsKey,
  defsKeyOf,
  defsOf,
  type JsonSchema,
  mapSchemas,
  refName,
  refNamesIn,
  stableJson,
  withDefs,
} from './openapi-json.js';
import { placeholderOf } from './openapi-names.js';
import { type DocSource, docSourceOf, documentedJson, dtoSource, type Io } from './openapi-schema.js';

const SIDE: Readonly<Record<Io, string>> = { input: 'request', output: 'response' };

/** What a `standardSchemaConverter` of `@nestjs/swagger` returns. */
export interface Conversion {
  readonly schema: unknown;
  readonly components?: Readonly<Record<string, unknown>>;
}

/** A definition the document holds, and where it comes from. */
interface Claim {
  readonly json: JsonSchema;
  readonly text: string;
  readonly origin: string;
}

/**
 * Everything one `createOpenApiDocument` call collects while `@nestjs/swagger` converts the
 * document's schemas; one per call, nothing outlives it. Each conversion is written with
 * placeholders (`placeholderOf`) for its definitions: the final names are chosen once the whole
 * document is known (`finalNames`).
 */
export class DocumentConversions {
  /** The definitions of the document, by placeholder. */
  private readonly claims = new Map<string, Claim>();
  /** The DTO sides claimed, by placeholder. */
  private readonly dtos = new Set<string>();
  /** The DTOs the document documents (a whole `@Query()` DTO too, though it is inlined). */
  readonly documentedDtos = new Set<DtoClass>();
  /** The definitions claimed since the current conversion started, by placeholder. */
  private fresh: (readonly [string, Claim])[] = [];
  /** Errors of conversions; the document reports them with the routes they belong to. */
  readonly errors: Error[] = [];
  private readonly key: DefsKey;
  private readonly ref: string;

  /** `target`: the JSON Schema target the document's OpenAPI version reads (`openapi-3.0`, `draft-2020-12`). */
  constructor(private readonly target: string) {
    this.key = defsKeyOf(target);
    this.ref = `#/${this.key}/`;
  }

  /** The `standardSchemaConverter`: documents a zod schema; `undefined` leaves any other to swagger. */
  convert(schema: unknown, io: Io): Conversion | undefined {
    const source = sourceFor(schema);
    if (!source) return undefined;
    this.fresh = [];
    if (source.dto) this.documentedDtos.add(source.dto);
    try {
      const json = documentedJson(source, io, this.target);
      this.claimReachable(json, io, `the ${SIDE[io]} schema of ${source.origin}`);
      const components = this.fresh.map(([key, claim]) => [key, this.placeholders(claim.json, io)] as const);
      const { $schema: _schema, ...root } = withDefs(json, this.key, {});
      return { schema: this.placeholders(root, io), components: Object.fromEntries(components) };
    } catch (error) {
      // Every failure here is the package's own Error (conversion errors are wrapped with the schema's origin).
      this.errors.push(error as Error);
      return { schema: { $ref: this.ref + errorName(this.errors.length - 1) } };
    }
  }

  /** True for a component this document's conversions wrote. */
  owns(key: string): boolean {
    return this.claims.has(key);
  }

  /** Where each definition comes from, for errors, by its final name (`names`: placeholder → final name). */
  originsBy(names: ReadonlyMap<string, string>): Map<string, string> {
    return new Map([...this.claims].map(([key, claim]) => [String(names.get(key)), claim.origin]));
  }

  /** Claims every definition the root reaches; a DTO's own definitions come from the DTO itself. */
  private claimReachable(json: JsonSchema, io: Io, origin: string): void {
    const defs: Readonly<Record<string, unknown>> = defsOf(json, this.key);
    const pending = refNamesIn(withDefs(json, this.key, {}), this.ref);
    const seen = new Set<string>();
    for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
      if (seen.has(name)) continue;
      seen.add(name);
      const dto = dtoClassNamed(name) as DtoClass | undefined;
      if (dto) {
        this.claimDto(dto, io);
        continue;
      }
      const def = defs[name] as JsonSchema;
      this.claim(placeholderOf(io, name), { json: def, text: stableJson(def), origin });
      pending.push(...refNamesIn(def, this.ref));
    }
  }

  private claimDto(dto: DtoClass, io: Io): void {
    const name = dtoName(dto);
    const key = placeholderOf(io, name);
    if (this.dtos.has(key)) return;
    this.dtos.add(key);
    this.documentedDtos.add(dto);
    const origin = `the ${SIDE[io]} schema of @Dto('${name}')`;
    const defs: Readonly<Record<string, unknown>> = defsOf(documentedJson(dtoSource(dto), io, this.target), this.key);
    const own = defs[name] as JsonSchema;
    this.claim(key, { json: own, text: stableJson(own), origin });
    this.claimReachable({ ...own, [this.key]: defs }, io, origin);
  }

  /** @throws Error when another schema holds the name on the same side */
  private claim(key: string, claim: Claim): void {
    const earlier = this.claims.get(key);
    if (earlier === undefined) {
      this.claims.set(key, claim);
      this.fresh.push([key, claim]);
      return;
    }
    if (earlier.text === claim.text) return;
    const name = key.replace(/^__nzk_\w+?__/, '');
    throw new Error(
      `nest-zod-kit: two different schemas are documented as the OpenAPI component '${name}': one in ${earlier.origin}, one in ${claim.origin}. Give one of them another name (@Dto(name) or meta({ id })).`,
    );
  }

  /** `value` with each ref to a definition pointing at the placeholder of its side. */
  private placeholders(value: JsonSchema, io: Io): JsonSchema {
    return mapSchemas(value, (node) => {
      const name = refName(node, this.ref);
      return name === undefined ? node : { ...node, $ref: this.ref + placeholderOf(io, name) };
    }) as JsonSchema;
  }
}

/** The source of a schema the package documents; any other zod schema is documented as written. */
function sourceFor(schema: unknown): DocSource | undefined {
  const own = docSourceOf(schema);
  if (own) return own;
  if (!isClassicZodSchema(schema)) return undefined;
  return { schema: () => schema, origin: 'a zod schema given to @nestjs/swagger (standardSchema)' };
}

/** The name of the placeholder a failed conversion is documented with, until the document reports it. */
export function errorName(index: number): string {
  return `__nzk_error__${String(index)}`;
}
