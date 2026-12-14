import type { INestApplication } from '@nestjs/common';
import type { SwaggerHolder } from './openapi.js';
import { type Conversion, DocumentConversions, errorName } from './openapi-conversions.js';
import { type JsonSchema, mapSchemas, refName } from './openapi-json.js';
import { COMPONENT_REF, finalNames } from './openapi-names.js';
import { assertCanonical, routesReferring, type SwaggerDocument } from './openapi-report.js';
import type { Io } from './openapi-schema.js';
import { documentRoutesOf, type Swagger } from './openapi.js';
import { NEST_ZOD_BINDER, SWAGGER_MODULE } from './tokens.js';

/** A document `@nestjs/swagger` built: it always writes `components.schemas`. */
interface Built extends SwaggerDocument {
  readonly components: { readonly schemas: Readonly<Record<string, unknown>> };
}

/** A `standardSchemaConverter` of `@nestjs/swagger`. */
type Converter = (schema: unknown, options: { readonly schemaType: Io }) => Conversion | undefined;

/** What `createOpenApiDocument` returns: the document `config` describes, with its paths. */
export type OpenApiDocument<Config extends object> = Config & { readonly paths: Readonly<Record<string, object>> };

/** The document `createOpenApiDocument` starts from: what `new DocumentBuilder()…build()` gives. */
export interface OpenApiConfig {
  /** The OpenAPI version, `'3.0.x'` or `'3.1.x'`. */
  readonly openapi: string;
  readonly info: object;
}

/**
 * The options of `SwaggerModule.createDocument` (`SwaggerDocumentOptions` of `@nestjs/swagger`),
 * written out here so the package's types do not need `@nestjs/swagger`, an optional peer.
 */
export interface OpenApiDocumentOptions {
  // `Function`, as `@nestjs/swagger` types them: a module or model class.
  /* eslint-disable @typescript-eslint/no-unsafe-function-type */
  readonly include?: Function[];
  readonly extraModels?: Function[];
  /* eslint-enable @typescript-eslint/no-unsafe-function-type */
  readonly ignoreGlobalPrefix?: boolean;
  readonly deepScanRoutes?: boolean;
  readonly operationIdFactory?: (controllerKey: string, methodKey: string, version?: string) => string;
  readonly linkNameFactory?: (controllerKey: string, methodKey: string, fieldKey: string) => string;
  readonly autoTagControllers?: boolean;
  readonly onlyIncludeDecoratedEndpoints?: boolean;
  readonly excludeDynamicDefaults?: boolean;
  readonly exampleMaxDepth?: number;
  /** Converts the schemas of other Standard Schema libraries; the package converts zod schemas itself. */
  readonly standardSchemaConverter?: (
    schema: unknown,
    options: { schemaType: 'input' | 'output' },
  ) => { schema: unknown; components?: Record<string, unknown> } | undefined;
}

/**
 * `SwaggerModule.createDocument(app, config, options)`, finished for this package's schemas:
 * - every zod schema (the package's, and those you give `@ApiResponse({ standardSchema })` and
 *   the like, envelopes included) is documented the same way, and each DTO by its own definitions;
 * - a DTO documented in a request and in a response whose two sides differ is `UserInput` (request)
 *   and `User` (response); one documented on one side only keeps its name (`UserInput_2` when
 *   `UserInput` is taken);
 * - schemas are written for the document's OpenAPI version (`config.openapi`: 3.0 or 3.1);
 * - it throws, naming the routes, when a component is not the package's: `@nestjs/swagger`'s own
 *   (empty) model of a `@Dto` class (`@ApiResponse({ type: Dto })`, `@ApiExtraModels`, `@ApiQuery({ type })`,
 *   a lazy `type: () => Dto`, `extraModels`), or another schema under a name the package uses.
 *
 * All of it works on this one document, from this app's own options (`status`, `exceptionFactory`):
 * other apps and earlier documents change nothing. The app must import `NestZodModule` (it loads
 * `@nestjs/swagger`). Plain `SwaggerModule.createDocument` works too, without the split, the 3.1
 * forms and the checks, and with two apps alive that share a controller it documents the
 * validation responses of the app created last.
 *
 * @example
 * const document = createOpenApiDocument(app, new DocumentBuilder().setTitle('Jobs').build());
 * SwaggerModule.setup('docs', app, document);
 * @throws Error when the app has no `NestZodModule` or `@nestjs/swagger` is not installed, or as above
 */
export function createOpenApiDocument<Config extends OpenApiConfig>(
  app: INestApplication,
  config: Config,
  options: OpenApiDocumentOptions = {},
): OpenApiDocument<Config> {
  const swagger = swaggerOf(app);
  const conversions = new DocumentConversions(targetOf(config));
  const own = options.standardSchemaConverter;
  const converter: Converter = (schema, settings) =>
    conversions.convert(schema, settings.schemaType) ?? own?.(schema, settings);
  const document = swagger.SwaggerModule.createDocument(app, config as never, {
    ...options,
    standardSchemaConverter: converter,
  }) as unknown as Built;
  return finish(document, conversions) as unknown as OpenApiDocument<Config>;
}

/**
 * `@nestjs/swagger`, as `NestZodModule` loaded it, once the app's routes carry this app's own
 * responses again (another app sharing a controller may have documented its own since).
 */
function swaggerOf(app: INestApplication): Swagger {
  let holder: SwaggerHolder;
  let binder: object;
  try {
    holder = app.get<symbol, SwaggerHolder>(SWAGGER_MODULE, { strict: false });
    binder = app.get<symbol, object>(NEST_ZOD_BINDER, { strict: false });
  } catch (error) {
    throw new Error('nest-zod-kit: createOpenApiDocument(app, …) needs an app that imports NestZodModule.forRoot().', {
      cause: error,
    });
  }
  const { swagger } = holder;
  if (!swagger) throw new Error('nest-zod-kit: createOpenApiDocument needs @nestjs/swagger: install it.');
  documentRoutesOf(binder);
  return swagger;
}

/**
 * The JSON Schema target of a document's OpenAPI version: 3.1 reads JSON Schema 2020-12. A config
 * without `openapi` (from JavaScript) is a 3.0 document, as `@nestjs/swagger` makes it.
 */
function targetOf(config: OpenApiConfig): string {
  const version: unknown = config.openapi;
  return typeof version === 'string' && version.startsWith('3.1') ? 'draft-2020-12' : 'openapi-3.0';
}

/** The document with final component names, checked; the first conversion error, with its routes. */
function finish(document: Built, conversions: DocumentConversions): SwaggerDocument {
  const [error] = conversions.errors;
  if (error) {
    const reason = error.message.replace(/^nest-zod-kit: /, '');
    throw new Error(`nest-zod-kit: ${routesReferring(document, errorName(0))}: ${reason}`, { cause: error });
  }
  const schemas = Object.entries(document.components.schemas);
  const ours = Object.fromEntries(schemas.filter(([key]) => conversions.owns(key))) as Record<string, JsonSchema>;
  const foreign = Object.fromEntries(schemas.filter(([key]) => !conversions.owns(key)));
  const names = finalNames(ours, (name) => name in foreign);
  assertCanonical(document, { foreign, ours: conversions.originsBy(names), dtos: conversions.documentedDtos });
  return renamed(document, { names, foreign });
}

/** The document with every placeholder replaced by its final name; the package's components sorted by name. */
function renamed(
  document: Built,
  parts: { readonly names: ReadonlyMap<string, string>; readonly foreign: Readonly<Record<string, unknown>> },
): SwaggerDocument {
  const rename = (value: unknown): unknown =>
    mapSchemas(value, (node) => {
      const name = parts.names.get(refName(node, COMPONENT_REF) ?? '');
      return name === undefined ? node : { ...node, $ref: COMPONENT_REF + name };
    });
  const schemas = document.components.schemas;
  // Sorted by name, then by placeholder: when both sides of a DTO are one component, the response
  // side (`__nzk_output__…`) sorts last and is the one kept, whatever order the routes were converted in.
  const ours = [...parts.names].map(([key, name]) => [`${name}\u0000${key}`, name, rename(schemas[key])] as const);
  ours.sort(([a], [b]) => (a < b ? -1 : 1));
  const components = {
    ...document.components,
    schemas: {
      ...(rename(parts.foreign) as object),
      ...Object.fromEntries(ours.map(([, name, schema]) => [name, schema])),
    },
  };
  return { ...document, paths: rename(document.paths) as SwaggerDocument['paths'], components };
}
