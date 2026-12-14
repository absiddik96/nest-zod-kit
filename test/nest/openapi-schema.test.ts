import 'reflect-metadata';
import { Body, Controller, Get, type INestApplication, Param, Post, type Type } from '@nestjs/common';
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { describe, expect, it, vi } from 'vitest';
import {
  Check,
  customField,
  Default,
  Dto,
  type DtoClass,
  Field,
  Int,
  Matches,
  Nested,
  Nullable,
  Optional,
  PaginationQuery,
  QueryInt,
  RequiredIf,
  schemaOf,
  Str,
  z,
} from '../../src/core/index.js';
import { Returns } from '../../src/nest/index.js';
import {
  convertersOf,
  type DocSource,
  docSourceOf,
  documentedDtoSchema,
  documentedJson,
  documentedResponseSchema,
  documentOwnSchema,
  dtoSource,
  registerDocSource,
} from '../../src/nest/openapi-schema.js';
import { uniqueName } from '../core/helpers.js';
import { appModule, compile, http } from './fixtures.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- walking an OpenAPI document
type Json = Record<string, any>;

async function appWith(controllers: Type[], options = {}): Promise<INestApplication> {
  const moduleRef = await compile(appModule(options, controllers));
  return moduleRef.createNestApplication();
}

/** The plain `SwaggerModule.createDocument` document of an app with `controllers`. */
async function documentOf(controllers: Type[]): Promise<OpenAPIObject> {
  const app = await appWith(controllers);
  try {
    return SwaggerModule.createDocument(app, new DocumentBuilder().build());
  } finally {
    await app.close();
  }
}

async function documentError(controllers: Type[]): Promise<string> {
  try {
    await documentOf(controllers);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('expected createDocument to throw');
}

const schemas = (doc: OpenAPIObject): Json => doc.components?.schemas as Json;
const nameOf = (dto: DtoClass): string => String(schemaOf(dto).meta()?.id);
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const NULL_ONLY = { type: 'object', nullable: true, enum: [null] };

/** The Standard JSON Schema converters a schema carries. */
function convertersOn(schema: unknown): Record<'input' | 'output', (options: { target: string }) => Json> {
  return (schema as { '~standard': { jsonSchema: Record<'input' | 'output', (options: { target: string }) => Json> } })[
    '~standard'
  ].jsonSchema;
}

/** The OpenAPI 3.0 definition of a DTO on one side. */
const definitionOf = (dto: DtoClass, io: 'input' | 'output'): Json =>
  (documentedJson(dtoSource(dto), io, 'openapi-3.0').definitions as Json)[nameOf(dto)] as Json;

/** A controller with `POST /` taking `body` and, when given, returning `returns`. */
function bodyController(body: DtoClass, returns: DtoClass | null = null): Type {
  @Controller(uniqueName('schema'))
  class OaSchema_BodyController {
    @Post()
    @Returns(returns)
    create(@Body() value: unknown) {
      return value;
    }
  }
  Reflect.defineMetadata('design:paramtypes', [body], OaSchema_BodyController.prototype, 'create');
  return OaSchema_BodyController;
}

/** A controller with `GET /` returning `returns`. */
function responseController(returns: DtoClass): Type {
  @Controller(uniqueName('schema'))
  class OaSchema_ResponseController {
    @Get()
    @Returns(returns)
    one() {
      return {};
    }
  }
  return OaSchema_ResponseController;
}

/** A DTO with one raw field. */
function rawDto(schema: z.ZodType, prefix = 'OaSchema_Raw'): DtoClass {
  @Dto(uniqueName(prefix))
  class OaSchema_Raw {
    @Field(schema) value!: unknown;
  }
  return OaSchema_Raw;
}

/** The docs' own BdPhone (docs/raw-zod.md). */
const BdPhone = () =>
  customField<string>(
    z
      .string()
      .trim()
      .max(20)
      .transform((s) => s.replace(/[\s-]/g, ''))
      .pipe(z.string().regex(/^(?:\+?88)?01[3-9]\d{8}$/, { error: 'INVALID_PHONE' }))
      .transform((s) => `+880${s.slice(-10)}`),
    { error: 'INVALID_PHONE' },
  );

describe('OpenAPI of zod types JSON Schema cannot represent (regression: createDocument threw)', () => {
  describe('accepts', () => {
    it.each<[string, z.ZodType, Json]>([
      ['z.bigint()', z.bigint(), {}],
      ['z.int64()', z.int64(), {}],
      ['z.coerce.bigint()', z.coerce.bigint(), { type: 'integer', format: 'int64' }],
      ['z.date()', z.date(), {}],
      ['z.coerce.date()', z.coerce.date(), { type: 'string', format: 'date-time' }],
      ['z.map()', z.map(z.string(), z.number()), {}],
      ['z.set()', z.set(z.string()), {}],
      ['z.nan()', z.nan(), {}],
      ['z.symbol()', z.symbol(), {}],
      ['z.string().or(z.undefined())', z.string().or(z.undefined()), { anyOf: [{ type: 'string' }, {}] }],
      ['z.custom()', z.custom<string>(() => true), {}],
      ['z.instanceof()', z.instanceof(Date), {}],
      ['.transform()', z.string().transform((s) => s.length), { type: 'string' }],
      ['z.literal(null) (regression: type null)', z.literal(null), NULL_ONLY],
      ['z.file() (regression: contentEncoding)', z.file().mime('image/png'), { type: 'string', format: 'binary' }],
    ])('a @Body() field %s → documented', async (_label, schema, expected) => {
      const dto = rawDto(schema);
      const doc = await documentOf([bodyController(dto)]);
      expect(schemas(doc)[nameOf(dto)].properties.value).toStrictEqual(expected);
    });

    it("the docs' BdPhone in a body", async () => {
      @Dto(uniqueName('OaSchema_Contact'))
      class OaSchema_Contact {
        @Optional() @BdPhone() phone?: string | null;
      }
      const doc = await documentOf([bodyController(OaSchema_Contact)]);
      expect(schemas(doc)[nameOf(OaSchema_Contact)].properties.phone).toStrictEqual({
        nullable: true,
        type: 'string',
        maxLength: 20,
      });
    });

    it('a @Returns DTO with a bigint, a date and a transform given as { response } → documented as JSON sends them', async () => {
      @Dto(uniqueName('OaSchema_Out'))
      class OaSchema_Out {
        @Field(z.coerce.bigint(), { response: z.bigint() }) big!: bigint;
        @Field(z.coerce.date(), { response: z.date() }) at!: Date;
        @Field(
          z
            .string()
            .transform((s) => s.length)
            .pipe(z.number()),
          { response: z.number() },
        )
        length!: number;
      }
      const doc = await documentOf([responseController(OaSchema_Out)]);
      expect(schemas(doc)[nameOf(OaSchema_Out)].properties).toStrictEqual({
        big: { type: 'integer', format: 'int64' },
        at: { type: 'string', format: 'date-time' },
        length: { type: 'number' },
      });
    });
  });

  describe('rejects', () => {
    it('what still cannot be documented names the DTO and the field', () => {
      const first = z.object({ x: z.string() }).meta({ id: uniqueName('OaSchema_Twice') });
      const id = String(first.meta()?.id);
      @Dto(uniqueName('OaSchema_Broken'))
      class OaSchema_Broken {
        @Str({ max: 3 }) fine!: string;
        @Field(z.object({ a: first, b: z.object({ y: z.number() }).meta({ id }) })) both!: unknown;
      }
      expect(() => documentedJson(dtoSource(OaSchema_Broken), 'input', 'openapi-3.0')).toThrow(
        new Error(
          `nest-zod-kit: the request schema of @Dto('${nameOf(OaSchema_Broken)}') cannot be documented: Duplicate schema id "${id}" detected during JSON Schema conversion. Two different schemas cannot share the same id when converted together. (field 'OaSchema_Broken.both')`,
        ),
      );
    });

    it('a failure no field causes alone names the DTO only', () => {
      const id = uniqueName('OaSchema_Split');
      @Dto(uniqueName('OaSchema_Split'))
      class OaSchema_Split {
        @Field(z.object({ x: z.string() }).meta({ id })) a!: unknown;
        @Field(z.object({ y: z.number() }).meta({ id })) b!: unknown;
      }
      expect(() => documentedJson(dtoSource(OaSchema_Split), 'input', 'openapi-3.0')).toThrow(
        /^nest-zod-kit: the request schema of @Dto\('OaSchema_Split_\d+'\) cannot be documented: Duplicate schema id [^(]*$/,
      );
    });

    it('a source without a DTO, whose schema throws something that is no Error, names the origin only', () => {
      const source: DocSource = {
        schema: () => {
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- what a broken schema getter may throw
          throw 'no schema';
        },
        origin: '@Body() (index 0, typed Object) of OaSchema_Controller.create',
      };
      expect(() => documentedJson(source, 'output', 'openapi-3.0')).toThrow(
        new Error(
          'nest-zod-kit: the response schema of @Body() (index 0, typed Object) of OaSchema_Controller.create cannot be documented: no schema',
        ),
      );
    });
  });
});

describe('OpenAPI component names', () => {
  const recursive = <T extends z.ZodType>(make: (self: () => z.ZodType) => T): T => {
    const schema: T = make(() => schema);
    return schema;
  };
  const Cat = recursive((self) =>
    z.object({
      name: z.string(),
      get subs() {
        return z.array(self());
      },
    }),
  );
  const Folder = recursive((self) =>
    z.object({
      title: z.number(),
      get children() {
        return z.array(self());
      },
    }),
  );

  describe('accepts', () => {
    it('unnamed recursive schemas of different DTOs get their own components (regression: all were __schema0)', async () => {
      const [cats, folders, json] = [rawDto(Cat), rawDto(Folder), rawDto(z.json())];
      const doc = await documentOf([bodyController(cats), bodyController(folders), bodyController(json)]);
      const refOf = (dto: DtoClass): string => {
        const property = schemas(doc)[nameOf(dto)].properties.value as Json;
        return (
          String(property.$ref ?? property.allOf?.[0].$ref ?? property.anyOf?.[0].$ref)
            .split('/')
            .pop() ?? ''
        );
      };
      const names = [refOf(cats), refOf(folders), refOf(json)];
      expect(new Set(names).size).toBe(3);
      expect(names.every((name) => name.startsWith('Recursive_'))).toBe(true);
      expect(schemas(doc)[names[0] ?? ''].properties.name).toStrictEqual({ type: 'string' });
      expect(schemas(doc)[names[1] ?? ''].properties.title).toStrictEqual({ type: 'number' });
      expect(Object.keys(schemas(doc)).some((name) => name.startsWith('__schema'))).toBe(false);
    });

    it('the same unnamed recursive schema gets the same name in every conversion', () => {
      const names = [rawDto(Cat), rawDto(Cat)].map((dto) => {
        const json = documentedJson(dtoSource(dto), 'input', 'openapi-3.0');
        return Object.keys(json.definitions as Json).filter((name) => name.startsWith('Recursive_'));
      });
      expect(names[0]).toHaveLength(1);
      expect(names[1]).toStrictEqual(names[0]);
    });

    it('unnamed recursive schemas that differ only in a schema they refer to get two names (regression: one Recursive_<hash>)', async () => {
      const A1 = z.object({
        get self() {
          return A1.optional();
        },
        get other() {
          return B1.optional();
        },
      });
      const B1 = z.object({
        x: z.string(),
        get back() {
          return A1.optional();
        },
        get me() {
          return B1.optional();
        },
      });
      const A2 = z.object({
        get self() {
          return A2.optional();
        },
        get other() {
          return B2.optional();
        },
      });
      const B2 = z.object({
        y: z.number(),
        get back() {
          return A2.optional();
        },
        get me() {
          return B2.optional();
        },
      });
      const [one, two] = [rawDto(z.object({ a: A1, b: B1 })), rawDto(z.object({ a: A2, b: B2 }))];
      const doc = await documentOf([bodyController(one), bodyController(two)]);
      const recursive = Object.keys(schemas(doc)).filter((name) => name.startsWith('Recursive_'));
      expect(recursive).toHaveLength(4);
    });

    it('the same raw schema in two DTOs is one component', async () => {
      const shared = z.object({ x: z.number() }).meta({ id: uniqueName('OaSchema_Shared') });
      const doc = await documentOf([bodyController(rawDto(shared)), bodyController(rawDto(shared))]);
      expect(schemas(doc)[String(shared.meta()?.id)]).toStrictEqual({
        type: 'object',
        properties: { x: { type: 'number' } },
        required: ['x'],
        additionalProperties: false,
      });
    });

    it('a DTO inside raw zod (z.lazy(() => schemaOf(X))), self and mutual recursion too, is named after the DTO, no Recursive_ name', async () => {
      @Dto(uniqueName('OaSchema_LazyX'))
      class OaSchema_LazyX {
        @Str({ max: 3 }) a!: string;
      }
      @Dto(uniqueName('OaSchema_LazyHolder'))
      class OaSchema_LazyHolder {
        @Field(z.lazy(() => schemaOf(OaSchema_LazyX))) x!: OaSchema_LazyX;
        @Field(z.array(schemaOf(OaSchema_LazyX))) xs!: OaSchema_LazyX[];
      }
      @Dto(uniqueName('OaSchema_LazyTree'))
      class OaSchema_LazyTree {
        @Optional() @Field(z.array(z.lazy(() => schemaOf(OaSchema_LazyTree)))) kids?: unknown;
      }
      @Dto(uniqueName('OaSchema_LazyA'))
      class OaSchema_LazyA {
        @Optional() @Field(z.lazy(() => schemaOf(OaSchema_LazyB))) b?: unknown;
      }
      @Dto(uniqueName('OaSchema_LazyB'))
      class OaSchema_LazyB {
        @Optional() @Field(z.lazy(() => schemaOf(OaSchema_LazyA))) a?: unknown;
      }
      const all: DtoClass[] = [OaSchema_LazyHolder, OaSchema_LazyTree, OaSchema_LazyA, OaSchema_LazyB, OaSchema_LazyX];
      const doc = await documentOf([
        bodyController(OaSchema_LazyHolder),
        bodyController(OaSchema_LazyTree),
        bodyController(OaSchema_LazyA),
      ]);
      expect(Object.keys(schemas(doc)).sort()).toStrictEqual([...all.map(nameOf), 'ValidationFailedResponse'].sort());
      const [holder, tree, a, b, x] = all.map((dto) => schemas(doc)[nameOf(dto)] as Json);
      expect(holder?.properties.x).toStrictEqual(ref(nameOf(OaSchema_LazyX)));
      expect(tree?.properties.kids.items).toStrictEqual(ref(nameOf(OaSchema_LazyTree)));
      expect(a?.properties.b.anyOf[0]).toStrictEqual(ref(nameOf(OaSchema_LazyB)));
      expect(b?.properties.a.anyOf[0]).toStrictEqual(ref(nameOf(OaSchema_LazyA)));
      expect(x?.required).toStrictEqual(['a']);
    });
  });

  describe('rejects', () => {
    it('a raw meta({ id }) named like a @Dto (regression: one silently replaced the other)', async () => {
      @Dto(uniqueName('OaSchema_Address'))
      class OaSchema_Address {
        @Str({ max: 9 }) street!: string;
      }
      const name = nameOf(OaSchema_Address);
      const user = rawDto(z.object({ zip: z.number() }).meta({ id: name }), 'OaSchema_UsesRaw');
      const message = await documentError([bodyController(OaSchema_Address), bodyController(user)]);
      expect(message).toBe(
        `nest-zod-kit: the request schema of @Dto('${nameOf(user)}'): meta({ id: '${name}' }) is also the name of @Dto('${name}') (class OaSchema_Address). Two schemas cannot share one OpenAPI component name: rename one.`,
      );
    });

    it("a raw meta({ id: 'PaginationQuery' }), the name of the package's own DTO (regression: built-in names were let through)", () => {
      expect(nameOf(PaginationQuery)).toBe('PaginationQuery');
      @Dto(uniqueName('OaSchema_UsesBuiltin'))
      class OaSchema_UsesBuiltin {
        @Field(z.object({ x: z.string() }).meta({ id: 'PaginationQuery' })) page!: unknown;
      }
      expect(() => documentedJson(dtoSource(OaSchema_UsesBuiltin), 'input', 'openapi-3.0')).toThrow(
        new Error(
          `nest-zod-kit: the request schema of @Dto('${nameOf(OaSchema_UsesBuiltin)}'): meta({ id: 'PaginationQuery' }) is also the name of @Dto('PaginationQuery') (class PaginationQuery). Two schemas cannot share one OpenAPI component name: rename one.`,
        ),
      );
    });

    it('a raw id named like a @Dto whose own schema cannot be built', () => {
      const name = uniqueName('OaSchema_Unbuildable');
      @Dto(name)
      class OaSchema_Unbuildable {
        // A default the field rejects: the schema cannot be built.
        @Default('too long') @Str({ max: 1 }) short!: string;
      }
      const user = rawDto(z.object({ a: z.string() }).meta({ id: name }), 'OaSchema_UsesUnbuildable');
      expect(OaSchema_Unbuildable.name).toBe('OaSchema_Unbuildable');
      expect(() => documentedJson(dtoSource(user), 'input', 'openapi-3.0')).toThrow(
        `meta({ id: '${name}' }) is also the name of @Dto('${name}') (class OaSchema_Unbuildable)`,
      );
      // The DTO's own build error is the cause (VERIFY6-fuzz N1).
      expect(() => documentedJson(dtoSource(user), 'input', 'openapi-3.0')).toThrow(
        expect.objectContaining({
          cause: expect.objectContaining({ message: expect.stringContaining('has @Default') }),
        }),
      );
    });

    it('a raw id OpenAPI cannot use as a component name', () => {
      const dto = rawDto(z.object({ a: z.string() }).meta({ id: 'Odd Name' }));
      expect(() => documentedJson(dtoSource(dto), 'input', 'openapi-3.0')).toThrow(
        new Error(
          `nest-zod-kit: the request schema of @Dto('${nameOf(dto)}'): 'Odd Name' is no valid OpenAPI component name (letters, digits, '.', '_' and '-' only). Rename its meta({ id }).`,
        ),
      );
    });

    it('two classes with one @Dto name outside production (hot reload) name the cause (regression: a meta({ id }) message)', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const name = uniqueName('OaSchema_Twice');
      const declare = (field: string): DtoClass => {
        @Dto(name)
        class OaSchema_Twice {
          @Field(z.string()) declare [field]: string;
        }
        return OaSchema_Twice;
      };
      const first = declare('a');
      const second = declare('b');
      try {
        const message = await documentError([bodyController(first), bodyController(second)]);
        expect(message).toBe(
          `nest-zod-kit: the request schema of @Dto('${name}'): two classes use @Dto('${name}') (a hot reload, or two DTOs with one name). Restart the app, or rename one.`,
        );
      } finally {
        warn.mockRestore();
      }
    });
  });
});

describe('documentedJson: the output side is the response schema', () => {
  @Dto(uniqueName('OaSchema_Item'))
  class OaSchema_Item {
    @Default('x') @Str({ max: 3 }) label!: string;
  }
  @Dto(uniqueName('OaSchema_Order'))
  class OaSchema_Order {
    @Default(5) @Field(z.number()) n!: number;
    @Nested(() => OaSchema_Item) item!: OaSchema_Item;
  }
  const order = (): string => nameOf(OaSchema_Order);
  const item = (): string => nameOf(OaSchema_Item);

  describe('accepts', () => {
    it('dtoSource(dto): the request schema in, the response schema out, named after the DTO', () => {
      const source = dtoSource(OaSchema_Order);
      expect(source.schema('input')).toBe(schemaOf(OaSchema_Order));
      expect(source.schema('output')).toBe(schemaOf(OaSchema_Order, 'response'));
      expect(source.origin).toBe(`@Dto('${order()}')`);
      expect(source.dto).toBe(OaSchema_Order);
    });

    it.each<['input' | 'output', () => Json]>([
      [
        'input',
        () => ({
          [order()]: {
            type: 'object',
            properties: { n: { type: 'number', default: 5 }, item: { $ref: `#/definitions/${item()}` } },
            required: ['item'],
            additionalProperties: false,
          },
          [item()]: {
            type: 'object',
            properties: { label: { type: 'string', minLength: 1, maxLength: 3, default: 'x' } },
            additionalProperties: false,
          },
        }),
      ],
      [
        'output',
        () => ({
          [order()]: {
            type: 'object',
            properties: { n: { type: 'number' }, item: { $ref: `#/definitions/${item()}` } },
            required: ['n', 'item'],
            additionalProperties: false,
          },
          [item()]: {
            type: 'object',
            properties: { label: { type: 'string' } },
            required: ['label'],
            additionalProperties: false,
          },
        }),
      ],
    ])('%s side: the DTO and its nested DTO by reference', (io, expected) => {
      const json = documentedJson(dtoSource(OaSchema_Order), io, 'openapi-3.0');
      expect(json).toStrictEqual({ $ref: `#/definitions/${order()}`, definitions: expected() });
    });

    it('convertersOf(source) are documentedJson of each side', () => {
      const converters = convertersOf(dtoSource(OaSchema_Order));
      expect(converters.input({ target: 'openapi-3.0' })).toStrictEqual(
        documentedJson(dtoSource(OaSchema_Order), 'input', 'openapi-3.0'),
      );
      expect(converters.output({ target: 'draft-2020-12' })).toStrictEqual(
        documentedJson(dtoSource(OaSchema_Order), 'output', 'draft-2020-12'),
      );
    });

    it("a source's root rewrites the finished JSON Schema", () => {
      const source: DocSource = { ...dtoSource(OaSchema_Order), root: (json) => ({ keys: Object.keys(json) }) };
      expect(documentedJson(source, 'input', 'openapi-3.0')).toStrictEqual({ keys: ['$ref', 'definitions'] });
    });
  });
});

describe('OpenAPI required fields follow the runtime (regression: @Nullable preprocessed fields were optional)', () => {
  @Dto(uniqueName('OaSchema_Sub'))
  class OaSchema_Sub {
    @Str({ max: 3 }) a!: string;
  }
  @Dto(uniqueName('OaSchema_Presence'))
  class OaSchema_Presence {
    @Nullable() @Nested(() => OaSchema_Sub) sub!: OaSchema_Sub | null;
    @Nullable() @QueryInt({ max: 5 }) count!: number | null;
    @Nullable() @Field(z.preprocess((value) => value, z.string()), { response: z.string() }) pre!: string | null;
    @Optional() @Str({ max: 3 }) optional?: string | null;
    @Default(1) @Field(z.number()) defaulted!: number;
    @Str({ max: 3 }) plain!: string;
  }

  describe('accepts', () => {
    it.each<['input' | 'output', string[]]>([
      ['input', ['sub', 'count', 'pre', 'plain']],
      ['output', ['sub', 'count', 'pre', 'defaulted', 'plain']],
    ])('%s side', (io, required) => {
      expect(definitionOf(OaSchema_Presence, io).required).toStrictEqual(required);
    });

    it('the runtime agrees: a missing @Nullable() field is REQUIRED', async () => {
      const controller = bodyController(OaSchema_Presence);
      const app = await appWith([controller]);
      await app.init();
      const res = await http(app)
        .post(`/${String(Reflect.getMetadata('path', controller))}`)
        .send({ plain: 'a' })
        .expect(422);
      expect((res.body.error.details as Json[]).map((detail) => detail.field)).toStrictEqual(['sub', 'count', 'pre']);
      await app.close();
    });

    it('a nullable nested DTO allows null in OpenAPI 3.0 form', () => {
      expect(definitionOf(OaSchema_Presence, 'input').properties.sub).toStrictEqual({
        anyOf: [{ $ref: `#/definitions/${nameOf(OaSchema_Sub)}` }, NULL_ONLY],
      });
    });

    it('a request DTO of optional fields only has no required list', () => {
      @Dto(uniqueName('OaSchema_AllOptional'))
      class OaSchema_AllOptional {
        @Optional() @Str({ max: 3 }) a?: string | null;
      }
      expect(definitionOf(OaSchema_AllOptional, 'input')).not.toHaveProperty('required');
    });
  });

  describe('rejects (none of these is required in a request)', () => {
    it('a raw default, an extend callback that makes the field optional, @RequiredIf and a field a @Check names (regression: D3)', () => {
      @Check((value: { plain?: string; checked?: string | null }) => value.plain === 'never', {
        error: 'OA_SCHEMA_CHECK',
        path: ['checked'],
      })
      @Dto(uniqueName('OaSchema_NotRequired'))
      class OaSchema_NotRequired {
        @Field(z.int().default(3)) defaulted!: number;
        @Int({}, (schema) => schema.optional()) loose?: number;
        @RequiredIf((value: OaSchema_NotRequired) => value.plain === 'x') @Str({ max: 3 }) when?: string | null;
        @Optional() @Str({ max: 3 }) checked?: string | null;
        @Str({ max: 3 }) plain!: string;
      }
      expect(definitionOf(OaSchema_NotRequired, 'input').required).toStrictEqual(['plain']);
    });
  });

  describe('edge cases', () => {
    it("a DTO whose request schema throws on {} keeps zod's own list", () => {
      @Dto(uniqueName('OaSchema_Throws'))
      class OaSchema_Throws {
        @Nullable() @Field(z.preprocess((value) => value, z.string())) pre!: string | null;
        @Field(
          z.unknown().transform(() => {
            throw new Error('boom');
          }),
        )
        boom!: unknown;
        @Str({ max: 3 }) plain!: string;
      }
      expect(() => schemaOf(OaSchema_Throws).safeParse({})).toThrow('boom');
      // The runtime would also name 'pre' (see above): zod's own list does not.
      expect(definitionOf(OaSchema_Throws, 'input').required).toStrictEqual(['boom', 'plain']);
    });

    it('draft 2020-12 is not rewritten for OpenAPI 3.0', () => {
      const json = documentedJson(dtoSource(OaSchema_Presence), 'input', 'draft-2020-12');
      expect((json.$defs as Json)[nameOf(OaSchema_Presence)].properties.sub).toStrictEqual({
        anyOf: [{ $ref: `#/$defs/${nameOf(OaSchema_Sub)}` }, { type: 'null' }],
      });
    });
  });
});

describe('OpenAPI of a regex with a flag JSON Schema cannot write (regression: F-G, the document rejected what the server accepts)', () => {
  describe('accepts', () => {
    it.each<[string, () => DtoClass, Json]>([
      [
        '@Matches(/…/i): no pattern',
        () => {
          @Dto(uniqueName('OaSchema_Matches'))
          class OaSchema_Matches {
            @Matches(/^(?:ab|cd)+$/i, { max: 9 }) value!: string;
          }
          return OaSchema_Matches;
        },
        { type: 'string', minLength: 1, maxLength: 9 },
      ],
      [
        'two regexes, one flagged: only the unflagged allOf member stays',
        () => rawDto(z.string().regex(/^x/).regex(/y$/s)),
        { type: 'string', allOf: [{ type: 'string', pattern: '^x' }] },
      ],
      ['two flagged regexes: no allOf', () => rawDto(z.string().regex(/^x/m).regex(/y$/i)), { type: 'string' }],
      ['no flag: the pattern stays', () => rawDto(z.string().regex(/^x$/)), { type: 'string', pattern: '^x$' }],
      ['the g flag: the pattern stays', () => rawDto(z.string().regex(/^x$/g)), { type: 'string', pattern: '^x$' }],
      [
        'a pattern written by meta() is not the flagged regex: it stays',
        () => rawDto(z.string().regex(/^x$/i).meta({ pattern: '^y$' })),
        { type: 'string', pattern: '^y$' },
      ],
      [
        'an allOf member that is no object stays',
        () =>
          rawDto(
            z
              .string()
              .regex(/^x$/i)
              .regex(/^z/)
              .meta({ allOf: [true] }),
          ),
        { type: 'string', allOf: [true] },
      ],
    ])('%s', (_label, make, expected) => {
      const properties = definitionOf(make(), 'input').properties as Json;
      expect(Object.values(properties)[0]).toStrictEqual(expected);
    });
  });
});

describe('documentOwnSchema / registerDocSource / docSourceOf / documentedDtoSchema / documentedResponseSchema', () => {
  @Dto(uniqueName('OaSchema_Own'))
  class OaSchema_Own {
    @Field(z.coerce.date(), { response: z.date() }) at!: Date;
  }

  describe('accepts', () => {
    it("documentOwnSchema: the source's converters, once; it validates as before", () => {
      const schema = z.object({ a: z.string() });
      const source = dtoSource(OaSchema_Own);
      const other: DocSource = { schema: () => z.number(), origin: 'other' };
      expect(documentOwnSchema(schema, source)).toBe(schema);
      expect(documentOwnSchema(schema, other)).toBe(schema);
      expect(docSourceOf(schema)).toBe(source);
      expect(convertersOn(schema).output({ target: 'openapi-3.0' })).toStrictEqual(
        documentedJson(source, 'output', 'openapi-3.0'),
      );
      expect(schema.safeParse({ a: 'x' })).toStrictEqual({ success: true, data: { a: 'x' } });
      expect(schema.safeParse({ a: 1 }).success).toBe(false);
    });

    it("registerDocSource: records the source, leaves the schema's converters alone", () => {
      const schema = z.object({ a: z.string() });
      const before = convertersOn(schema);
      const source: DocSource = { schema: () => schema, origin: 'mine' };
      expect(registerDocSource(schema, source)).toBe(schema);
      expect(docSourceOf(schema)).toBe(source);
      expect(convertersOn(schema)).toBe(before);
    });

    it('documentedDtoSchema is schemaOf(dto) documented; documentedResponseSchema is its response schema', () => {
      const request = documentedDtoSchema(OaSchema_Own);
      const response = documentedResponseSchema(OaSchema_Own);
      expect(request).toBe(schemaOf(OaSchema_Own));
      expect(response).toBe(schemaOf(OaSchema_Own, 'response'));
      expect(documentedDtoSchema(OaSchema_Own)).toBe(request);
      expect(docSourceOf(request)?.dto).toBe(OaSchema_Own);
      expect(docSourceOf(response)?.dto).toBe(OaSchema_Own);
      const definitions = convertersOn(response).output({ target: 'openapi-3.0' }).definitions as Json;
      expect(definitions[nameOf(OaSchema_Own)].properties.at).toStrictEqual({ type: 'string', format: 'date-time' });
      expect(request.safeParse({ at: '2020-01-01' }).success).toBe(true);
    });
  });

  describe('edge cases', () => {
    it.each<[string, unknown]>([
      ['null', null],
      ['undefined', undefined],
      ['a string', 'schema'],
      ['a function', () => undefined],
      ['an object no one registered', {}],
    ])('docSourceOf(%s) → undefined', (_label, value) => {
      expect(docSourceOf(value)).toBeUndefined();
    });
  });
});

describe('plain SwaggerModule.createDocument', () => {
  describe('accepts', () => {
    it('a DTO used on both sides whose sides differ: one component under its plain name, no error', async () => {
      @Dto(uniqueName('OaSchema_Both'))
      class OaSchema_Both {
        @Default(5) @Field(z.number()) n!: number;
      }
      const name = nameOf(OaSchema_Both);
      const doc = await documentOf([bodyController(OaSchema_Both, OaSchema_Both)]);
      const operation = (Object.values(doc.paths)[0] as Json).post as Json;
      expect(operation.requestBody.content['application/json'].schema).toStrictEqual(ref(name));
      expect(operation.responses['201'].content['application/json'].schema).toStrictEqual(ref(name));
      expect(Object.keys(schemas(doc)).filter((key) => key.startsWith(name))).toStrictEqual([name]);
    });
  });
});

describe('OpenAPI of route arguments', () => {
  describe('accepts', () => {
    it("an argument's { schema } with meta({ id }) is documented strict, like the runtime (regression: as written)", async () => {
      const id = uniqueName('OaSchema_ArgId');
      const schema = z.object({ x: z.string() }).meta({ id });
      @Controller(uniqueName('schema'))
      class OaSchema_ArgController {
        @Post()
        @Returns(null)
        create(@Body({ schema }) _body: unknown) {
          return undefined;
        }
      }
      const doc = await documentOf([OaSchema_ArgController]);
      expect(schemas(doc)[id]).toStrictEqual({
        type: 'object',
        properties: { x: { type: 'string' } },
        required: ['x'],
        additionalProperties: false,
      });
    });

    it('a whole @Param() DTO documents every path parameter as required, an optional field too', async () => {
      @Dto(uniqueName('OaSchema_Params'))
      class OaSchema_Params {
        @Str({ max: 5 }) id!: string;
        @Optional() @Str({ max: 5 }) slug?: string | null;
      }
      @Controller(uniqueName('schema'))
      class OaSchema_ParamController {
        @Get(':id/:slug')
        @Returns(null)
        one(@Param() _params: OaSchema_Params) {
          return undefined;
        }
      }
      const doc = await documentOf([OaSchema_ParamController]);
      const operation = (Object.values(doc.paths)[0] as Json).get as Json;
      expect(
        (operation.parameters as Json[]).map((parameter) => [parameter.name, parameter.in, parameter.required]),
      ).toStrictEqual([
        ['id', 'path', true],
        ['slug', 'path', true],
      ]);
    });
  });
});
