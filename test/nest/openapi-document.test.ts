import 'reflect-metadata';
import {
  Body,
  Controller,
  Delete,
  Get,
  type INestApplication,
  Module,
  Post,
  Put,
  Query,
  type Type,
} from '@nestjs/common';
import {
  ApiExtraModels,
  ApiOkResponse,
  ApiProperty,
  ApiQuery,
  ApiResponse,
  DocumentBuilder,
  SwaggerModule,
} from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { describe, expect, it, vi } from 'vitest';
import { Default, Dto, Field, Int, Nested, Optional, Paginated, Str, schemaOf, z } from '../../src/core/index.js';
import { createOpenApiDocument, Returns } from '../../src/nest/index.js';
import type { OpenApiConfig } from '../../src/nest/openapi-document.js';
import { SWAGGER_MODULE } from '../../src/nest/tokens.js';
import { appModule, compile, startApp } from './fixtures.js';

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------

@Dto('OaDoc_Addr')
class Addr {
  @Str({ max: 5 }) city!: string;
  @Default(1) @Int() n!: number;
}

@Dto('OaDoc_User')
class User {
  @Str({ max: 5 }) name!: string;
  @Nested(() => Addr) addr!: Addr;
}

@Dto('OaDoc_Same')
class Same {
  @Field(z.string()) s!: string;
}

@Dto('OaDoc_Taken')
class Taken {
  @Default(1) @Int() n!: number;
}

@Dto('OaDoc_TakenInput')
class TakenInput {
  @Field(z.boolean()) b!: boolean;
}

@Dto('OaDoc_Kinds')
class Kinds {
  @Optional() @Field(z.enum(['a', 'b']).meta({ id: 'OaDoc_Kind' })) kind?: 'a' | 'b' | null;
}

@Dto('OaDoc_JsonP')
class JsonP {
  @Field(z.json()) p!: unknown;
}

@Dto('OaDoc_JsonQ')
class JsonQ {
  @Field(z.json()) q!: unknown;
}

@Dto('OaDoc_Nullable')
class Nullable {
  @Field(z.string().nullable()) s!: string | null;
}

const NUMBER_AS_TEXT = z.codec(z.string(), z.number(), { decode: Number, encode: String });

@Dto('OaDoc_Codec')
class Codec {
  @Field(NUMBER_AS_TEXT, { response: z.string() }) n!: number;
}

/** A class `@nestjs/swagger` models itself. */
class OaDoc_Kind {
  @ApiProperty() name!: string;
}

/** `createOpenApiDocument(app, config, options)` of an app with `controllers`; the app is closed after. */
async function documentOf(
  controllers: Type[],
  config: OpenApiConfig = new DocumentBuilder().build(),
  options?: Parameters<typeof createOpenApiDocument>[2],
) {
  const app = (await compile(appModule({}, controllers))).createNestApplication();
  try {
    return createOpenApiDocument(app, config, options) as unknown as Doc;
  } finally {
    await app.close();
  }
}

interface Doc {
  readonly paths: Record<string, Record<string, Operation>>;
  readonly components: { readonly schemas: Record<string, unknown> };
}

interface Operation {
  readonly parameters?: readonly unknown[];
  readonly requestBody?: { readonly content: Record<string, { readonly schema: unknown }> };
  readonly responses: Record<string, { readonly content?: Record<string, { readonly schema: unknown }> }>;
}

/** The JSON schema of the request body of `operation`. */
function bodyOf(operation: Operation | undefined): unknown {
  return operation?.requestBody?.content['application/json']?.schema;
}

/** The JSON schema of the `status` response of `operation`. */
function responseOf(operation: Operation | undefined, status: string): unknown {
  return operation?.responses[status]?.content?.['application/json']?.schema;
}

/** `{ $ref }` of the component `name`. */
function ref(name: string) {
  return { $ref: `#/components/schemas/${name}` };
}

/** The `#/components/schemas/` names `value` refers to. */
function refsIn(value: unknown): string[] {
  return [...JSON.stringify(value).matchAll(/"#\/components\/schemas\/([^"]+)"/g)].map(([, name]) => String(name));
}

const ADDR = {
  type: 'object',
  properties: { city: { type: 'string' }, n: { type: 'number' } },
  required: ['city', 'n'],
  additionalProperties: false,
};

const ADDR_INPUT = {
  type: 'object',
  properties: {
    city: { type: 'string', minLength: 1, maxLength: 5 },
    n: { default: 1, type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
  },
  additionalProperties: false,
  required: ['city'],
};

const CLASS_MODEL_ADVICE = (name: string) =>
  `the OpenAPI component '${name}' is @nestjs/swagger's own model of the class ${name} (@Dto('OaDoc_Addr')), which does not document its rules (it lists none of its fields, or only their names and types). A @Dto class given as a type (@ApiResponse({ type }), @ApiBody({ type }), @ApiQuery({ type }), @ApiParam({ type }), a lazy type: () => ${name}, @ApiExtraModels or extraModels) is read by @nestjs/swagger, not by nest-zod-kit: use @Returns(${name}) for a response, or standardSchema: schemaOf(${name}).`;

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe('createOpenApiDocument', () => {
  describe('accepts', () => {
    it('documents a DTO whose request and response differ as X (response) and XInput (request)', async () => {
      @Controller('users')
      class Users {
        @Post() @Returns(User) create(@Body() body: User) {
          return body;
        }
      }
      const document = await documentOf([Users]);
      const operation = document.paths['/users']?.post;
      expect([bodyOf(operation), responseOf(operation, '201')]).toEqual([ref('OaDoc_UserInput'), ref('OaDoc_User')]);
      expect(document.components.schemas).toEqual({
        OaDoc_Addr: ADDR,
        OaDoc_AddrInput: ADDR_INPUT,
        OaDoc_User: {
          type: 'object',
          properties: { name: { type: 'string' }, addr: ref('OaDoc_Addr') },
          required: ['name', 'addr'],
          additionalProperties: false,
        },
        OaDoc_UserInput: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 5 },
            addr: ref('OaDoc_AddrInput'),
          },
          additionalProperties: false,
          required: ['name', 'addr'],
        },
        ValidationFailedResponse: document.components.schemas.ValidationFailedResponse,
      });
    });

    it('keeps the plain name of a DTO documented on one side only', async () => {
      @Controller('addresses')
      class Addresses {
        @Post() @Returns(null) create(@Body() body: Addr) {
          return body;
        }
        @Get() @Returns(User) one() {
          return undefined;
        }
      }
      const document = await documentOf([Addresses]);
      expect(Object.keys(document.components.schemas)).toEqual([
        'OaDoc_Addr',
        'OaDoc_AddrInput',
        'OaDoc_User',
        'ValidationFailedResponse',
      ]);
      expect(bodyOf(document.paths['/addresses']?.post)).toEqual(ref('OaDoc_AddrInput'));
    });

    it('keeps the plain name of a request-only DTO', async () => {
      @Controller('only')
      class Only {
        @Post() @Returns(null) create(@Body() body: Addr) {
          return body;
        }
      }
      const document = await documentOf([Only]);
      expect(document.components.schemas.OaDoc_Addr).toEqual(ADDR_INPUT);
      expect(bodyOf(document.paths['/only']?.post)).toEqual(ref('OaDoc_Addr'));
    });

    it('documents a DTO whose sides are equal once', async () => {
      @Controller('same')
      class SameController {
        @Post() @Returns(Same) create(@Body() body: Same) {
          return body;
        }
      }
      const document = await documentOf([SameController]);
      const operation = document.paths['/same']?.post;
      expect([bodyOf(operation), responseOf(operation, '201')]).toEqual([ref('OaDoc_Same'), ref('OaDoc_Same')]);
      expect(Object.keys(document.components.schemas)).toEqual(['OaDoc_Same', 'ValidationFailedResponse']);
    });

    it('names the request side XInput_2 when a @Dto is named XInput', async () => {
      @Controller('taken')
      class TakenController {
        @Post() @Returns(Taken) create(@Body() body: Taken) {
          return body;
        }
        @Post('other') @Returns(TakenInput) other() {
          return undefined;
        }
      }
      const document = await documentOf([TakenController]);
      expect(bodyOf(document.paths['/taken']?.post)).toEqual(ref('OaDoc_TakenInput_2'));
      expect(Object.keys(document.components.schemas)).toEqual([
        'OaDoc_Taken',
        'OaDoc_TakenInput',
        'OaDoc_TakenInput_2',
        'ValidationFailedResponse',
      ]);
    });

    it('documents a DTO inside an envelope by its canonical response definition', async () => {
      @Controller('envelope')
      class Envelope {
        @Get()
        @Returns(null)
        @ApiOkResponse({ standardSchema: z.object({ data: schemaOf(Addr) }) as never })
        one() {
          return undefined;
        }
        @Get('plain') @Returns(Addr) plain() {
          return undefined;
        }
      }
      const document = await documentOf([Envelope]);
      expect(responseOf(document.paths['/envelope/plain']?.get, '200')).toEqual(ref('OaDoc_Addr'));
      expect(responseOf(document.paths['/envelope']?.get, '200')).toEqual({
        type: 'object',
        properties: { data: ref('OaDoc_Addr') },
        required: ['data'],
        additionalProperties: false,
      });
      expect(document.components.schemas.OaDoc_Addr).toEqual(ADDR);
    });

    it('documents a response by what is sent: a codec by its { response } schema (regression: AUDIT5-fuzz F-B)', async () => {
      @Controller('codec')
      class CodecController {
        @Get() @Returns(Codec) one() {
          return undefined;
        }
      }
      const document = await documentOf([CodecController]);
      expect(document.components.schemas.OaDoc_Codec).toEqual({
        type: 'object',
        properties: { n: { type: 'string' } },
        required: ['n'],
        additionalProperties: false,
      });
    });

    it('documents @Returns([Dto]) as an array of the response definition', async () => {
      @Controller('list')
      class List {
        @Get() @Returns([Addr]) all() {
          return [];
        }
      }
      const document = await documentOf([List]);
      expect(responseOf(document.paths['/list']?.get, '200')).toEqual({ type: 'array', items: ref('OaDoc_Addr') });
      expect(document.components.schemas.OaDoc_Addr).toEqual(ADDR);
    });

    it('renames the definitions flat @Query parameters refer to', async () => {
      @Controller('kinds')
      class KindsController {
        @Get() @Returns(null) list(@Query() query: Kinds) {
          return query;
        }
      }
      const document = await documentOf([KindsController]);
      expect(document.paths['/kinds']?.get?.parameters).toEqual([
        {
          name: 'kind',
          required: false,
          in: 'query',
          schema: { anyOf: [ref('OaDoc_Kind'), { type: 'object', nullable: true, enum: [null] }] },
        },
      ]);
      expect(document.components.schemas.OaDoc_Kind).toEqual({ type: 'string', enum: ['a', 'b'] });
    });

    it('documents z.json() of two DTOs by one component (diff #2)', async () => {
      @Controller('json')
      class Json {
        @Post('p') @Returns(null) p(@Body() body: JsonP) {
          return body;
        }
        @Post('q') @Returns(null) q(@Body() body: JsonQ) {
          return body;
        }
      }
      const document = await documentOf([Json]);
      const names = Object.keys(document.components.schemas);
      expect(names.filter((name) => !name.startsWith('OaDoc_') && name !== 'ValidationFailedResponse')).toHaveLength(1);
    });

    it('holds no component nothing refers to', async () => {
      @Controller('orphans')
      class Orphans {
        @Post() @Returns(User) create(@Body() body: User) {
          return body;
        }
        @Get() @Returns(null) list(@Query() query: Kinds) {
          return query;
        }
      }
      const document = await documentOf([Orphans]);
      const referred = new Set([...refsIn(document.paths), ...refsIn(document.components.schemas)]);
      expect(Object.keys(document.components.schemas).filter((name) => !referred.has(name))).toEqual([]);
    });

    it('writes OpenAPI 3.1 forms for a 3.1 document', async () => {
      @Controller('nullable')
      class NullableController {
        @Post() @Returns(null) create(@Body() body: Nullable) {
          return body;
        }
      }
      const config = { ...new DocumentBuilder().build(), openapi: '3.1.0' };
      const [v30, v31] = [await documentOf([NullableController]), await documentOf([NullableController], config)];
      expect([v30.components.schemas.OaDoc_Nullable, v31.components.schemas.OaDoc_Nullable]).toEqual([
        {
          type: 'object',
          properties: { s: { type: 'string', nullable: true } },
          additionalProperties: false,
          required: ['s'],
        },
        {
          type: 'object',
          properties: { s: { type: ['string', 'null'] } },
          additionalProperties: false,
          required: ['s'],
        },
      ]);
    });

    it('passes the schemas it does not document to the converter of the options', async () => {
      const other = {
        '~standard': { version: 1, vendor: 'other', validate: (value: unknown) => ({ value }) },
      };
      const converter = vi.fn(() => ({ schema: { type: 'string' } }));
      @Controller('other')
      class Other {
        @Get() @Returns(null) @ApiOkResponse({ standardSchema: other as never }) one() {
          return undefined;
        }
      }
      const document = await documentOf([Other], undefined, { standardSchemaConverter: converter });
      expect(responseOf(document.paths['/other']?.get, '200')).toEqual({ type: 'string' });
      expect(converter.mock.calls).toEqual([[other, { schemaType: 'output' }]]);
    });

    it('writes the same document whatever other apps were documented before', async () => {
      @Controller('first')
      class First {
        @Get()
        @Returns(null)
        @ApiOkResponse({ standardSchema: z.string().meta({ id: 'OaDoc_Shared' }) as never })
        one() {
          return undefined;
        }
      }
      @Controller('second')
      class Second {
        @Get()
        @Returns(null)
        @ApiOkResponse({ standardSchema: z.number().meta({ id: 'OaDoc_Shared' }) as never })
        one() {
          return undefined;
        }
      }
      const before = await documentOf([First]);
      const second = await documentOf([Second]);
      expect([before.components.schemas.OaDoc_Shared, second.components.schemas.OaDoc_Shared]).toEqual([
        { type: 'string' },
        { type: 'number' },
      ]);
      expect(await documentOf([First])).toEqual(before);
    });
  });

  describe('rejects', () => {
    it.each([
      [
        '@ApiOkResponse({ type: Dto })',
        () => {
          @Controller('typed')
          class Typed {
            @Get() @Returns(null) @ApiOkResponse({ type: Addr }) one() {
              return undefined;
            }
          }
          return Typed;
        },
        'GET /typed',
      ],
      [
        'a lazy type',
        () => {
          @Controller('lazy')
          class Lazy {
            @Get() @Returns(null) @ApiOkResponse({ type: () => Addr }) one() {
              return undefined;
            }
          }
          return Lazy;
        },
        'GET /lazy',
      ],
      [
        '@ApiQuery({ type: Dto })',
        () => {
          @Controller('query')
          class QueryController {
            @Get() @Returns(null) @ApiQuery({ name: 'filter', type: Addr }) one() {
              return undefined;
            }
          }
          return QueryController;
        },
        'GET /query',
      ],
      [
        '@ApiExtraModels(Dto)',
        () => {
          @Controller('extra')
          @ApiExtraModels(Addr)
          class Extra {
            @Get() @Returns(null) one() {
              return undefined;
            }
          }
          return Extra;
        },
        'no route (extraModels or @ApiExtraModels)',
      ],
    ])('a @Dto class documented by @nestjs/swagger: %s', async (_case, controller, where) => {
      await expect(documentOf([controller()])).rejects.toThrow(`nest-zod-kit: ${where}: ${CLASS_MODEL_ADVICE('Addr')}`);
    });

    it('a @Dto class in extraModels', async () => {
      await expect(documentOf([], undefined, { extraModels: [Addr] })).rejects.toThrow(
        `nest-zod-kit: no route (extraModels or @ApiExtraModels): ${CLASS_MODEL_ADVICE('Addr')}`,
      );
    });

    it('a class of @nestjs/swagger under a name the package uses', async () => {
      @Controller('collide')
      @ApiExtraModels(OaDoc_Kind)
      class Collide {
        @Get() @Returns(null) list(@Query() query: Kinds) {
          return query;
        }
      }
      await expect(documentOf([Collide])).rejects.toThrow(
        "nest-zod-kit: no route (extraModels or @ApiExtraModels): two different schemas are documented as the OpenAPI component 'OaDoc_Kind': one in the request schema of @Dto('OaDoc_Kinds'), one @nestjs/swagger wrote itself (a class with @ApiProperty, or another library's schema). Give one of them another name (@Dto(name) or meta({ id })).",
      );
    });

    it('two schemas of one document under one id, naming the route', async () => {
      @Controller('clash')
      class Clash {
        @Get('a')
        @Returns(null)
        @ApiOkResponse({ standardSchema: z.string().meta({ id: 'OaDoc_Clash' }) as never })
        a() {
          return undefined;
        }
        @Get('b')
        @Returns(null)
        @ApiOkResponse({ standardSchema: z.number().meta({ id: 'OaDoc_Clash' }) as never })
        b() {
          return undefined;
        }
      }
      await expect(documentOf([Clash])).rejects.toThrow(
        "nest-zod-kit: GET /clash/b: two different schemas are documented as the OpenAPI component 'OaDoc_Clash': one in the response schema of a zod schema given to @nestjs/swagger (standardSchema), one in the response schema of a zod schema given to @nestjs/swagger (standardSchema). Give one of them another name (@Dto(name) or meta({ id })).",
      );
    });

    it('an app without NestZodModule', async () => {
      @Module({})
      class Bare {}
      const app = (await Test.createTestingModule({ imports: [Bare] }).compile()).createNestApplication();
      expect(() => createOpenApiDocument(app, new DocumentBuilder().build())).toThrow(
        'nest-zod-kit: createOpenApiDocument(app, …) needs an app that imports NestZodModule.forRoot().',
      );
      await app.close();
    });

    it('an app without @nestjs/swagger', async () => {
      const moduleRef = await Test.createTestingModule({ imports: [appModule({}, [])] })
        .overrideProvider(SWAGGER_MODULE)
        .useValue({ swagger: undefined })
        .compile();
      const app = moduleRef.createNestApplication();
      expect(() => createOpenApiDocument(app, new DocumentBuilder().build())).toThrow(
        'nest-zod-kit: createOpenApiDocument needs @nestjs/swagger: install it.',
      );
      await app.close();
    });
  });

  describe('edge cases', () => {
    it('leaves plain SwaggerModule.createDocument working, without the split', async () => {
      @Controller('plain')
      class Plain {
        @Post() @Returns(User) create(@Body() body: User) {
          return body;
        }
      }
      const app = (await compile(appModule({}, [Plain]))).createNestApplication();
      const document = SwaggerModule.createDocument(app, new DocumentBuilder().build());
      await app.close();
      expect(Object.keys(document.components?.schemas ?? {}).sort()).toEqual([
        'OaDoc_Addr',
        'OaDoc_User',
        'ValidationFailedResponse',
      ]);
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Round 6 (VERIFY6) regressions
// ---------------------------------------------------------------------------------------------

@Dto('OaDoc_PlUser')
class PlUser {
  @Str({ max: 5 }) name!: string;
}

@Dto('OaDoc_V6Split')
class V6Split {
  @Default(1) @Int() n!: number;
}

/** A raw recursive schema without `meta({ id })`: zod defines it as `__schema0`. */
const TREE = z.object({
  name: z.string(),
  get kids(): z.ZodArray<typeof TREE> {
    return z.array(TREE);
  },
});

@Dto('OaDoc_V6Tree')
class V6Tree {
  @Field(TREE, { response: TREE }) tree!: z.infer<typeof TREE>;
}

/** Declared, never used by any route: its name takes nothing from a document. */
@Dto('OaDoc_V6SplitInput')
export class V6SplitInputUnused {
  @Field(z.boolean()) b!: boolean;
}

@Dto('OaDoc_V6Leaf')
class V6Leaf {
  @Str({ max: 2 }) y!: string;
}

@Dto('OaDoc_V6Outer')
class V6Outer {
  @Str({ max: 2 }) x!: string;
  @Optional() @Nested(() => V6Leaf) leaf?: V6Leaf | null;
}

@Dto('OaDoc_V6BadDefault')
class V6BadDefault {
  // A default the field rejects: only the request side cannot be built.
  @Default('too long') @Str({ max: 1 }) short!: string;
}

@Dto('OaDoc_V6Item')
class V6Item {
  @Str({ max: 5 }) title!: string;
}

const RESERVED = z.object({ a: z.string() }).meta({ id: 'ValidationFailedResponse' });

/** `createOpenApiDocument` of a running app, as JSON text. */
function textOf(app: INestApplication, version = '3.0.0'): string {
  return JSON.stringify(createOpenApiDocument(app, { ...new DocumentBuilder().build(), openapi: version }));
}

describe('createOpenApiDocument (round 6)', () => {
  describe('accepts', () => {
    it('documents @Returns over the entry the @nestjs/swagger CLI plugin writes from the return type (regression VERIFY6-diff M1)', async () => {
      // What the plugin adds to `find(): Promise<PlUser>` and the like, written by hand.
      @Controller('pl')
      class Pl {
        @Get() @Returns(PlUser) @ApiResponse({ status: 200, type: PlUser, description: 'The user' }) find() {
          return { name: 'a' };
        }
        @Get('list') @Returns([PlUser]) @ApiResponse({ status: 200, type: [PlUser] }) list() {
          return [];
        }
        @Post() @Returns(PlUser, 200) @ApiResponse({ status: 201, type: PlUser }) create() {
          return { name: 'a' };
        }
        // A return type the plugin cannot name: no type, no description.
        @Get('untyped') @Returns(PlUser) @ApiResponse({ status: 200 }) untyped() {
          return { name: 'a' };
        }
      }
      const document = await documentOf([Pl]);
      const responses = (path: string, verb: string) => document.paths[path]?.[verb]?.responses;
      expect(responses('/pl', 'get')).toEqual({
        200: { description: 'The user', content: { 'application/json': { schema: ref('OaDoc_PlUser') } } },
      });
      expect(responseOf(document.paths['/pl/list']?.get, '200')).toEqual({ type: 'array', items: ref('OaDoc_PlUser') });
      expect(Object.keys(responses('/pl', 'post') ?? {})).toEqual(['200']);
      expect(responses('/pl/untyped', 'get')).toEqual({
        200: { description: 'OK', content: { 'application/json': { schema: ref('OaDoc_PlUser') } } },
      });
      expect(document.components.schemas.OaDoc_PlUser).toMatchObject({ properties: { name: { type: 'string' } } });
    });

    it("documents each app's own validation responses while another app shares the controller (regression VERIFY6-design F1, lifecycle L1)", async () => {
      @Controller('shared')
      class Shared {
        @Post() @Returns(PlUser) @ApiResponse({ status: 201, type: PlUser, description: 'Made' }) create(
          @Body() body: PlUser,
        ) {
          return body;
        }
      }
      const first = await startApp(appModule({ status: 400 }, [Shared]));
      const second = await startApp(appModule({ status: 409, exceptionFactory: () => new Error('x') }, [Shared]));
      const responsesOf = (app: INestApplication) =>
        (createOpenApiDocument(app, new DocumentBuilder().build()) as unknown as Doc).paths['/shared']?.post?.responses;
      const created = { description: 'Made', content: { 'application/json': { schema: ref('OaDoc_PlUser') } } };
      try {
        for (let round = 0; round < 2; round += 1) {
          expect(responsesOf(first)).toEqual({
            201: created,
            400: {
              description: 'Validation failed',
              content: { 'application/json': { schema: ref('ValidationFailedResponse') } },
            },
          });
          expect(responsesOf(second)).toEqual({
            201: created,
            409: {
              description:
                "Validation failed. The body (and the status, when it sets one) comes from the app's exceptionFactory.",
            },
          });
        }
      } finally {
        await first.close();
        await second.close();
      }
    });

    it('takes component names from this document only: an unused @Dto does not take XInput (regression VERIFY6-design F4)', async () => {
      expect(V6SplitInputUnused.name).toBe('V6SplitInputUnused');
      @Controller('split')
      class SplitController {
        @Post() @Returns(V6Split) create(@Body() body: V6Split) {
          return body;
        }
      }
      const document = await documentOf([SplitController]);
      expect(bodyOf(document.paths['/split']?.post)).toEqual(ref('OaDoc_V6SplitInput'));
    });

    it('leaves alone a class with @ApiProperty fields named like a DTO the document does not use (regression VERIFY6-diff M2)', async () => {
      // A class migrated from class-validator, named like the built-in PaginationQuery.
      class PaginationQuery {
        @ApiProperty() page!: number;
        @ApiProperty() limit!: number;
      }
      @Controller('legacy')
      class Legacy {
        @Get() @Returns(null) @ApiOkResponse({ type: PaginationQuery }) list() {
          return undefined;
        }
      }
      const document = await documentOf([Legacy]);
      expect(document.components.schemas.PaginationQuery).toMatchObject({ properties: { page: {}, limit: {} } });
    });

    it('documents @Body({ schema: schemaOf(Dto) }) as the DTO itself, nested DTOs too (regression VERIFY6-diff M3, design F2)', async () => {
      @Controller('own-schema')
      class OwnSchema {
        @Post() @Returns(null) create(@Body({ schema: schemaOf(V6Outer) }) _body: unknown) {
          return undefined;
        }
      }
      const document = await documentOf([OwnSchema]);
      expect(bodyOf(document.paths['/own-schema']?.post)).toEqual(ref('OaDoc_V6Outer'));
      expect(Object.keys(document.components.schemas)).toEqual([
        'OaDoc_V6Leaf',
        'OaDoc_V6Outer',
        'ValidationFailedResponse',
      ]);
    });

    it('documents a response-only DTO whose request side cannot be built (regression VERIFY6-fuzz N1)', async () => {
      @Controller('bad-default')
      class BadDefault {
        @Get() @Returns(V6BadDefault) one() {
          return { short: 'a' };
        }
      }
      const document = await documentOf([BadDefault]);
      expect(responseOf(document.paths['/bad-default']?.get, '200')).toEqual(ref('OaDoc_V6BadDefault'));
    });

    it('writes the same bytes whatever the order of the controllers (regression VERIFY6-fuzz N3)', async () => {
      @Controller('reads')
      class Reads {
        @Get() @Returns(Same) one() {
          return { s: 'a' };
        }
      }
      @Controller('writes')
      class Writes {
        @Post() @Returns(null) create(@Body() _body: Same) {
          return undefined;
        }
      }
      const one = await startApp(appModule({}, [Reads, Writes]));
      const other = await startApp(appModule({}, [Writes, Reads]));
      try {
        const schemaText = (app: INestApplication) => JSON.stringify((JSON.parse(textOf(app)) as Doc).components);
        expect(schemaText(one)).toBe(schemaText(other));
      } finally {
        await one.close();
        await other.close();
      }
    });

    it('documents a raw recursive field on both sides as one component in OpenAPI 3.0 (regression VERIFY6-fuzz N4, diff L12)', async () => {
      @Controller('tree-both')
      class TreeBoth {
        @Post() @Returns(V6Tree) p(@Body() body: V6Tree) {
          return body;
        }
      }
      const app = await startApp(appModule({}, [TreeBoth]));
      try {
        for (const version of ['3.0.0', '3.1.0']) {
          const names = Object.keys((JSON.parse(textOf(app, version)) as Doc).components.schemas);
          expect(names.map((name) => name.slice(0, 10))).toEqual(['OaDoc_V6Tr', 'Recursive_', 'Validation']);
        }
      } finally {
        await app.close();
      }
    });

    it('documents Paginated(Item): the page and its items by reference, maxItems on the request side only (VERIFY6-diff L11)', async () => {
      const Page = Paginated(V6Item, { max: 5 });
      @Controller('pages')
      class Pages {
        @Get() @Returns(Page) list() {
          return { items: [], total: 0, page: 1, limit: 5 };
        }
        @Post() @Returns(null) save(@Body() _page: InstanceType<typeof Page>) {
          return undefined;
        }
      }
      Reflect.defineMetadata('design:paramtypes', [Page], Pages.prototype, 'save');
      const document = await documentOf([Pages]);
      const schemas = document.components.schemas as Record<string, { properties: { items: unknown } }>;
      expect(responseOf(document.paths['/pages']?.get, '200')).toEqual(ref('OaDoc_V6ItemPage'));
      expect(schemas.OaDoc_V6ItemPage?.properties.items).toEqual({ type: 'array', items: ref('OaDoc_V6Item') });
      expect(bodyOf(document.paths['/pages']?.post)).toEqual(ref('OaDoc_V6ItemPageInput'));
      expect(schemas.OaDoc_V6ItemPageInput?.properties.items).toMatchObject({
        type: 'array',
        maxItems: 5,
        items: ref('OaDoc_V6ItemInput'),
      });
    });

    it('types its options and config as SwaggerModule.createDocument does (regression VERIFY6-types N2)', async () => {
      const app = (await compile(appModule({}, []))).createNestApplication();
      try {
        const config = new DocumentBuilder().build();
        const document = createOpenApiDocument(app, config, {
          // Typed parameters: no implicit any.
          operationIdFactory: (controllerKey, methodKey) => `${String(controllerKey.length)}${methodKey}`,
        });
        expect(document.openapi).toBe('3.0.0');
        const typo = () =>
          // @ts-expect-error a typo of deepScanRoutes
          createOpenApiDocument(app, config, { deepScanRoute: true });
        const notAConfig = () =>
          // @ts-expect-error no OpenAPI document config
          createOpenApiDocument(app, { title: 'Jobs' });
        expect([typo, notAConfig]).toHaveLength(2);
      } finally {
        await app.close();
      }
    });
  });

  describe('rejects', () => {
    it.each([
      [
        'in a request',
        () => {
          @Controller('reserved')
          class Reserved {
            @Post() @Returns(null) create(@Body({ schema: RESERVED }) _body: unknown) {
              return undefined;
            }
          }
          return Reserved;
        },
      ],
      [
        'in a response',
        () => {
          @Controller('reserved')
          class Reserved {
            @Get() @Returns(null) @ApiOkResponse({ standardSchema: RESERVED as never }) one() {
              return undefined;
            }
          }
          return Reserved;
        },
      ],
    ])(
      "a raw meta({ id: 'ValidationFailedResponse' }) %s (regression VERIFY6-diff L11, docs L-f)",
      async (_case, make) => {
        await expect(documentOf([make()])).rejects.toThrow(
          "meta({ id: 'ValidationFailedResponse' }) is the name of the package's own component (the validation error body). Choose another id.",
        );
      },
    );
  });
});

describe('createOpenApiDocument (round 7)', () => {
  /** Each status of a route's responses, with its JSON schema or, without one, its description. */
  const responsesAt = (document: Doc, path: string, verb: string) =>
    Object.fromEntries(
      Object.entries(document.paths[path]?.[verb]?.responses ?? {}).map(([status, response]) => [
        status,
        response.content?.['application/json']?.schema ?? (response as { description?: string }).description,
      ]),
    );

  it("replaces the CLI plugin's type: Object entry and drops its untyped one on @Returns(null) (regression RECHECK7-A F1)", async () => {
    // The entries the real plugin writes (recheck7-A/probe/plugin/out/kinds.controller.js), by hand.
    @Controller('kinds')
    class Kinds {
      // `iface(): Promise<IUser>`, `: any`, `Promise<unknown>`, `Promise<Record<…>>`.
      @Get('iface') @Returns(PlUser) @ApiResponse({ status: 200, type: Object, description: 'From comment' }) iface() {
        return { name: 'a' };
      }
      // `Promise<IUser[]>`.
      @Get('iface-arr') @Returns([PlUser]) @ApiResponse({ status: 200, type: [Object] }) ifaceArr() {
        return [];
      }
      // `@Returns(Dto, 202)`: the plugin does not see the status, and writes the verb's 200.
      @Get('accepted') @Returns(PlUser, 202) @ApiResponse({ status: 200, type: Object }) accepted() {
        return { name: 'a' };
      }
      // `remove(): Promise<void>`.
      @Delete() @Returns(null) @ApiResponse({ status: 200 }) remove() {
        return undefined;
      }
      @Post() @Returns(null) @ApiResponse({ status: 201 }) create() {
        return undefined;
      }
      // `Promise<any>` under @Returns(null).
      @Put() @Returns(null) @ApiResponse({ status: 200, type: Object }) put() {
        return undefined;
      }
    }
    const document = await documentOf([Kinds]);
    expect(document.paths['/kinds/iface']?.get?.responses).toEqual({
      200: { description: 'From comment', content: { 'application/json': { schema: ref('OaDoc_PlUser') } } },
    });
    expect(responsesAt(document, '/kinds/iface-arr', 'get')).toEqual({
      200: { type: 'array', items: ref('OaDoc_PlUser') },
    });
    expect(responsesAt(document, '/kinds/accepted', 'get')).toEqual({ 202: ref('OaDoc_PlUser') });
    expect(responsesAt(document, '/kinds', 'delete')).toEqual({ 204: 'No content' });
    expect(responsesAt(document, '/kinds', 'post')).toEqual({ 204: 'No content' });
    expect(responsesAt(document, '/kinds', 'put')).toEqual({ 204: 'No content' });
  });

  it('keeps your own entries at a status the plugin does not give (regression RECHECK7-A F2)', async () => {
    @Controller('own')
    class Own {
      // Not the @Returns status (200) nor the verb's: yours, and a schema of yours is documented as written.
      @Get('partial') @Returns(PlUser) @ApiResponse({ status: 206, type: Object, description: 'Partial' }) partial() {
        return { name: 'a' };
      }
      // Untyped, with a description: yours, at the @Returns status too.
      @Get('described') @Returns(PlUser) @ApiResponse({ status: 200, description: 'Mine' }) described() {
        return { name: 'a' };
      }
    }
    const document = await documentOf([Own]);
    expect(responsesAt(document, '/own/partial', 'get')).toEqual({ 200: ref('OaDoc_PlUser'), 206: { type: 'object' } });
    expect(responsesAt(document, '/own/described', 'get')).toEqual({ 200: 'Mine' });
  });

  it.each([
    [
      'an upsert with 200 and 201',
      () => {
        @Controller('upsert')
        class Upsert {
          @Put()
          @Returns(PlUser)
          @ApiResponse({ status: 200, type: PlUser, description: 'Updated' })
          @ApiResponse({ status: 201, type: PlUser, description: 'Created' })
          upsert() {
            return { name: 'a' };
          }
        }
        return Upsert;
      },
      'PUT /upsert',
    ],
    [
      'a 206',
      () => {
        @Controller('partial')
        class Partial {
          @Get() @Returns(PlUser) @ApiResponse({ status: 206, type: PlUser }) partial() {
            return { name: 'a' };
          }
        }
        return Partial;
      },
      'GET /partial',
    ],
  ])(
    'reports your own @ApiResponse({ type: Dto }) at another success status, %s, instead of deleting it (regression RECHECK7-A F2)',
    async (_case, make, route) => {
      await expect(documentOf([make()])).rejects.toThrow(
        `nest-zod-kit: ${route}: the OpenAPI component 'PlUser' is @nestjs/swagger's own model of the class PlUser`,
      );
    },
  );

  it('builds a 3.0 document from a config without openapi (regression RECHECK7-A F3)', async () => {
    @Controller('cfg')
    class Cfg {
      @Get() @Returns(PlUser) one() {
        return { name: 'a' };
      }
    }
    const config = { info: { title: 't', version: '1' } } as unknown as OpenApiConfig;
    const document = (await documentOf([Cfg], config)) as Doc & { readonly openapi: string };
    expect(document.openapi).toBe('3.0.0');
    expect(responsesAt(document, '/cfg', 'get')).toEqual({ 200: ref('OaDoc_PlUser') });
  });
});
