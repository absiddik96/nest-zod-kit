import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import {
  ArrayOf,
  Bool,
  Default,
  Dto,
  type DtoClass,
  Enum,
  Field,
  Int,
  Literal,
  Nested,
  Nullable,
  Num,
  Optional,
  QueryArray,
  QueryBool,
  QueryInt,
  schemaOf,
  Str,
  z,
} from '../../src/core/index.js';
import { uniqueName } from '../core/helpers.js';

enum Flat_Status {
  Active = 1,
  Closed = 2,
}

enum Flat_Letters {
  A = 'a',
  B = 'b',
}

/** Fields that take no string though their issue is no `invalid_type` (regression VERIFY6-fuzz N2, VERIFY6-diff L4). */
const STRINGLESS_V6: [string, () => DtoClass][] = [
  [
    'a numeric enum',
    () => {
      @Dto(uniqueName('Flat_NumEnum'))
      class Flat_NumEnum {
        @Enum(Flat_Status) value!: Flat_Status;
      }
      return Flat_NumEnum;
    },
  ],
  ['@Literal(1)', () => fieldDto(Literal(1))],
  ['@Literal(true)', () => fieldDto(Literal(true))],
  ['z.literal([1, 2])', () => fieldDto(Field(z.literal([1, 2])))],
  ['z.enum(a numeric enum)', () => fieldDto(Field(z.enum(Flat_Status)))],
  ['a union of a number and a boolean', () => fieldDto(Field(z.union([z.int(), z.boolean()])))],
  ['@QueryArray(Int())', () => fieldDto(QueryArray(Int(), { max: 3 }))],
];

/** A DTO with one field, `value`, declared by `decorator` (a field decorator of any value type). */
function fieldDto(field: unknown): DtoClass {
  const decorator = field as PropertyDecorator;
  @Dto(uniqueName('Flat_One'))
  class Flat_One {
    value!: unknown;
  }
  decorator(Flat_One.prototype, 'value');
  return Flat_One;
}
import {
  assertFlatFields,
  assertPathFields,
  flatSchemaOf,
  flatSchemaOwner,
  inlineRootRef,
} from '../../src/nest/flat-schema.js';
import { docSourceOf } from '../../src/nest/openapi-schema.js';

@Dto('Flat_Query')
class Flat_Query {
  @Default(1) @Field(z.coerce.number().int().min(1)) page!: number;
  @Optional() @Str({ max: 5 }) q?: string | null;
}

@Dto('Flat_Tree')
class Flat_Tree {
  @Str({ max: 3 }) name!: string;
  @Optional() @Nested(() => Flat_Tree) child?: Flat_Tree | null;
}

@Dto('Flat_Inner')
class Flat_Inner {
  @Str({ max: 3 }) v!: string;
}

@Dto('Flat_Outer')
class Flat_Outer {
  @Nested(() => Flat_Inner) inner!: Flat_Inner;
}

type Json = Record<string, unknown>;
type Converter = Record<'input' | 'output', (options: { target: string }) => Json>;

/** The Standard JSON Schema converters of a schema. */
function converters(schema: object): Converter {
  return (schema as { '~standard': { jsonSchema: Converter } })['~standard'].jsonSchema;
}

const page = { default: 1, type: 'integer', minimum: 1, maximum: 9007199254740991 };
const DRAFT_2020 = 'https://json-schema.org/draft/2020-12/schema';
const treeOpenApi = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 3 },
    child: { anyOf: [{ $ref: '#/definitions/Flat_Tree' }, { type: 'object', nullable: true, enum: [null] }] },
  },
  required: ['name'],
  additionalProperties: false,
};
const treeDraft = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 3 },
    child: { anyOf: [{ $ref: '#/$defs/Flat_Tree' }, { type: 'null' }] },
  },
  required: ['name'],
  additionalProperties: false,
};
const inner = {
  type: 'object',
  properties: { v: { type: 'string', minLength: 1, maxLength: 3 } },
  required: ['v'],
  additionalProperties: false,
};

describe('flatSchemaOf', () => {
  describe('accepts', () => {
    it('validates like the DTO (coercion, defaults), synchronously', () => {
      expect(flatSchemaOf(Flat_Query)['~standard'].validate({ page: '2' })).toEqual({ value: { page: 2 } });
      expect(flatSchemaOf(Flat_Query)['~standard'].validate({})).toEqual({ value: { page: 1 } });
    });

    it('is a Standard Schema of its own vendor', () => {
      const standard = flatSchemaOf(Flat_Query)['~standard'];
      expect([standard.version, standard.vendor]).toEqual([1, 'nest-zod-kit']);
    });

    it.each([
      ['openapi-3.0', 'input', { q: { nullable: true, type: 'string', minLength: 1, maxLength: 5 } }, {}],
      [
        'draft-2020-12',
        'input',
        { q: { anyOf: [{ type: 'string', minLength: 1, maxLength: 5 }, { type: 'null' }] } },
        { $schema: DRAFT_2020 },
      ],
    ] as const)('%s %s → the properties at the root, no $ref', (target, io, properties, extra) => {
      expect(converters(flatSchemaOf(Flat_Query))[io]({ target })).toEqual({
        ...extra,
        type: 'object',
        properties: { page, ...properties },
        additionalProperties: false,
      });
    });

    it('output: the response schema of the DTO, its properties at the root, no $ref', () => {
      const json = converters(flatSchemaOf(Flat_Query)).output({ target: 'openapi-3.0' });
      expect([json.$ref, json.definitions, json.type, Object.keys(json.properties as Json)]).toEqual([
        undefined,
        undefined,
        'object',
        ['page', 'q'],
      ]);
    });

    it('is documented by createOpenApiDocument as its converters document it (its source is recorded)', () => {
      const source = docSourceOf(flatSchemaOf(Flat_Query));
      expect(source?.dto).toBe(Flat_Query);
      expect(
        source?.root?.({ $ref: '#/definitions/A', definitions: { A: { type: 'object', properties: {} } } }),
      ).toEqual({ type: 'object', properties: {} });
      expect(docSourceOf(flatSchemaOf(Flat_Query, 'param'))?.root?.({ type: 'object', properties: { a: {} } })).toEqual(
        { type: 'object', properties: { a: {} }, required: ['a'] },
      );
    });
  });

  describe('rejects', () => {
    it('reports what the DTO reports (too small, unknown key)', () => {
      const result = flatSchemaOf(Flat_Query)['~standard'].validate({ page: '0', x: 1 });
      expect(result).not.toBeInstanceOf(Promise);
      const issues = (result as unknown as { issues: { code: string; path: unknown[] }[] }).issues;
      expect(issues.map(({ code, path }) => ({ code, path }))).toEqual([
        { code: 'too_small', path: ['page'] },
        { code: 'unrecognized_keys', path: [] },
      ]);
    });
  });

  describe('edge cases', () => {
    it('is built once per DTO', () => {
      expect(flatSchemaOf(Flat_Query)).toBe(flatSchemaOf(Flat_Query));
      expect(flatSchemaOf(Flat_Query)).not.toBe(flatSchemaOf(Flat_Tree));
    });

    it('is not the DTO schema itself', () => {
      expect(flatSchemaOf(Flat_Query)).not.toBe(schemaOf(Flat_Query));
    });

    it('a DTO that refers to itself keeps its definition for the inner $refs (openapi-3.0)', () => {
      expect(converters(flatSchemaOf(Flat_Tree)).input({ target: 'openapi-3.0' })).toEqual({
        ...treeOpenApi,
        definitions: { Flat_Tree: treeOpenApi },
      });
    });

    it('a DTO that refers to itself keeps its definition for the inner $refs (draft-2020-12, $defs)', () => {
      expect(converters(flatSchemaOf(Flat_Tree)).input({ target: 'draft-2020-12' })).toEqual({
        $schema: DRAFT_2020,
        ...treeDraft,
        $defs: { Flat_Tree: treeDraft },
      });
    });

    it.each([
      ['openapi-3.0', 'definitions', { $ref: '#/definitions/Flat_Inner' }, {}],
      ['draft-2020-12', '$defs', { $ref: '#/$defs/Flat_Inner' }, { $schema: DRAFT_2020 }],
    ] as const)('%s: a nested DTO stays in %s', (target, key, innerRef, extra) => {
      expect(converters(flatSchemaOf(Flat_Outer)).input({ target })).toEqual({
        ...extra,
        type: 'object',
        properties: { inner: innerRef },
        required: ['inner'],
        additionalProperties: false,
        [key]: { Flat_Inner: inner },
      });
    });
  });
});

describe('flatSchemaOwner', () => {
  describe('accepts', () => {
    it('the DTO a flat schema stands for', () => {
      expect(flatSchemaOwner(flatSchemaOf(Flat_Outer))).toBe(Flat_Outer);
    });
  });

  describe('rejects', () => {
    it.each([
      ['the DTO schema', () => schemaOf(Flat_Outer)],
      ['another zod schema', () => z.object({})],
      ['a plain object', () => ({})],
    ])('%s → undefined', (_title, schema) => {
      expect(flatSchemaOwner(schema())).toBeUndefined();
    });
  });
});

/** `inlineRootRef` of `json`. */
const inlined = (json: Json): Json => inlineRootRef(json);

describe('inlineRootRef', () => {
  describe('accepts', () => {
    it.each([
      ['definitions', '#/definitions/A'],
      ['$defs', '#/$defs/A'],
    ])('%s: moves the root definition up and drops the empty definitions', (key, ref) => {
      expect(inlined({ $schema: 's', $ref: ref, [key]: { A: { type: 'object' } } })).toEqual({
        $schema: 's',
        type: 'object',
      });
    });

    it('keeps the other definitions', () => {
      expect(
        inlined({
          $ref: '#/definitions/A',
          definitions: { A: { properties: { b: { $ref: '#/definitions/B' } } }, B: { type: 'string' } },
        }),
      ).toEqual({ properties: { b: { $ref: '#/definitions/B' } }, definitions: { B: { type: 'string' } } });
    });

    it('keeps the root definition when another definition refers to it', () => {
      const definitions = {
        A: { properties: { b: { $ref: '#/definitions/B' } } },
        B: { properties: { a: { $ref: '#/definitions/A' } } },
      };
      expect(inlined({ $ref: '#/definitions/A', definitions })).toEqual({ ...definitions.A, definitions });
    });
  });

  describe('edge cases', () => {
    it.each<[string, Json]>([
      ['no $ref', { type: 'object', definitions: { A: {} } }],
      ['a $ref that is not a string', { $ref: 1, definitions: { A: {} } }],
      ['no definitions', { $ref: '#/definitions/A' }],
      ['a $ref to a missing definition', { $ref: '#/definitions/Missing', definitions: { A: {} } }],
      ['an empty schema', {}],
    ])('%s → the same object', (_title, json) => {
      expect(inlined(json)).toBe(json);
    });
  });
});

describe('flatSchemaOf: @Param()', () => {
  describe('accepts', () => {
    it('every field of a whole @Param() DTO is required: OpenAPI requires path parameters (regression: required false)', () => {
      expect(converters(flatSchemaOf(Flat_Query, 'param')).input({ target: 'openapi-3.0' }).required).toStrictEqual([
        'page',
        'q',
      ]);
      expect(converters(flatSchemaOf(Flat_Query, 'query')).input({ target: 'openapi-3.0' }).required).toBeUndefined();
    });

    it('one schema per DTO and place, both owned by the DTO', () => {
      expect(flatSchemaOf(Flat_Query, 'param')).not.toBe(flatSchemaOf(Flat_Query, 'query'));
      expect(flatSchemaOf(Flat_Query, 'param')).toBe(flatSchemaOf(Flat_Query, 'param'));
      expect(flatSchemaOwner(flatSchemaOf(Flat_Query, 'param'))).toBe(Flat_Query);
    });
  });

  describe('edge cases', () => {
    it('a DTO without fields stays without required', () => {
      @Dto(uniqueName('Flat_Empty'))
      class Flat_Empty {}
      expect(converters(flatSchemaOf(Flat_Empty, 'param')).input({ target: 'openapi-3.0' }).required).toBeUndefined();
    });
  });
});

describe('assertFlatFields', () => {
  const usedBy = 'GET /x (X.list)';

  describe('accepts', () => {
    it('scalars, @QueryArray, z.json(), a union with a scalar and a nullable raw-id string', () => {
      @Dto(uniqueName('Flat_Scalars'))
      class Flat_Scalars {
        @Optional() @Str({ max: 3 }) q?: string | null;
        @QueryArray(z.string(), { max: 3 }) tags!: string[];
        @Field(z.json()) anything!: unknown;
        @Nullable() @Field(z.string().meta({ id: uniqueName('Flat_Code') })) code!: string | null;
        @Field(z.enum(['a', 'b'])) kind!: 'a' | 'b';
        @Field(z.union([z.string(), z.object({ a: z.string() })])) either!: unknown;
      }
      expect(() => {
        assertFlatFields(Flat_Scalars, 'query', usedBy);
      }).not.toThrow();
    });

    it('numbers and booleans that read strings: @QueryInt, @QueryBool, z.coerce, an enum', () => {
      @Dto(uniqueName('Flat_Strings'))
      class Flat_Strings {
        @QueryInt({ min: 5 }) page!: number;
        @Optional() @QueryBool() active?: boolean | null;
        @Field(z.coerce.number()) limit!: number;
        @Enum(['a', 'b']) kind!: 'a' | 'b';
        @Enum(Flat_Letters) letter!: Flat_Letters;
        @Literal('x') x!: 'x';
        @Field(z.coerce.number().pipe(z.literal(0))) zero!: 0;
        @Field(z.union([z.number(), z.string().max(4)])) either!: number | string;
        @QueryArray(QueryInt(), { max: 3 }) pages!: number[];
      }
      for (const place of ['query', 'param'] as const) {
        expect(() => {
          assertFlatFields(Flat_Strings, place, usedBy);
        }).not.toThrow();
      }
    });
  });

  describe('rejects', () => {
    it.each<[string, () => DtoClass]>([
      [
        '@Nested',
        () => {
          @Dto(uniqueName('Flat_HasNested'))
          class Flat_HasNested {
            @Nested(() => Flat_Inner) value!: Flat_Inner;
          }
          return Flat_HasNested;
        },
      ],
      [
        '@Optional() @Nested (nullable ref)',
        () => {
          @Dto(uniqueName('Flat_HasNested'))
          class Flat_HasNested {
            @Optional() @Nested(() => Flat_Inner) value?: Flat_Inner | null;
          }
          return Flat_HasNested;
        },
      ],
      [
        '@ArrayOf',
        () => {
          @Dto(uniqueName('Flat_HasArray'))
          class Flat_HasArray {
            @ArrayOf(z.string(), { max: 3 }) value!: string[];
          }
          return Flat_HasArray;
        },
      ],
      [
        'a raw object',
        () => {
          @Dto(uniqueName('Flat_HasObject'))
          class Flat_HasObject {
            @Field(z.object({ a: z.string() })) value!: { a: string };
          }
          return Flat_HasObject;
        },
      ],
      [
        'a raw union of objects only',
        () => {
          @Dto(uniqueName('Flat_HasUnion'))
          class Flat_HasUnion {
            @Field(z.union([z.array(z.string()), z.object({ a: z.string() })])) value!: unknown;
          }
          return Flat_HasUnion;
        },
      ],
    ])('a whole @Query() DTO with %s (regression: documented, but no client can send it)', (_label, make) => {
      const dto = make();
      expect(() => {
        assertFlatFields(dto, 'query', usedBy);
      }).toThrow(
        `nest-zod-kit: GET /x (X.list): @Query() ${dto.name}.value: an object or an array cannot travel in a query string. Use @QueryArray for a list in a query, or move the field into the body.`,
      );
    });

    it.each<[string, () => DtoClass]>([
      [
        '@Int',
        () => {
          @Dto(uniqueName('Flat_HasInt'))
          class Flat_HasInt {
            @Int({ max: 9 }) value!: number;
          }
          return Flat_HasInt;
        },
      ],
      [
        '@Num',
        () => {
          @Dto(uniqueName('Flat_HasNum'))
          class Flat_HasNum {
            @Optional() @Num({ max: 9 }) value?: number | null;
          }
          return Flat_HasNum;
        },
      ],
      [
        '@Bool',
        () => {
          @Dto(uniqueName('Flat_HasBool'))
          class Flat_HasBool {
            @Bool() value!: boolean;
          }
          return Flat_HasBool;
        },
      ],
      [
        'a raw z.number()',
        () => {
          @Dto(uniqueName('Flat_HasNumber'))
          class Flat_HasNumber {
            @Default(1) @Field(z.number()) value!: number;
          }
          return Flat_HasNumber;
        },
      ],
      ...STRINGLESS_V6,
    ])(
      'a whole @Query() DTO with %s (regression AUDIT5 F-I: every request failed with INVALID_TYPE)',
      (_label, make) => {
        const dto = make();
        expect(() => {
          assertFlatFields(dto, 'query', usedBy);
        }).toThrow(
          `nest-zod-kit: GET /x (X.list): @Query() ${dto.name}.value: every value in a query string is a string, which this field never accepts. Use @QueryInt or @QueryBool (or z.coerce) for a number or a boolean.`,
        );
      },
    );

    it('a whole @Param() DTO lists every field that takes no string', () => {
      @Dto(uniqueName('Flat_NumberParams'))
      class Flat_NumberParams {
        @Int({ max: 9 }) id!: number;
        @Str({ max: 3 }) slug!: string;
        @Bool() on!: boolean;
      }
      expect(() => {
        assertFlatFields(Flat_NumberParams, 'param', usedBy);
      }).toThrow(
        'nest-zod-kit: GET /x (X.list): @Param() Flat_NumberParams.id, Flat_NumberParams.on: every value in a path is a string, which this field never accepts.',
      );
    });

    it('an object field is reported first, before a field that takes no string', () => {
      @Dto(uniqueName('Flat_Both'))
      class Flat_Both {
        @Int({ max: 9 }) id!: number;
        @Field(z.object({ a: z.string() })) value!: unknown;
      }
      expect(() => {
        assertFlatFields(Flat_Both, 'query', usedBy);
      }).toThrow(`@Query() ${Flat_Both.name}.value: an object or an array cannot travel in a query string.`);
    });

    it('a whole @Param() DTO lists every such field', () => {
      @Dto(uniqueName('Flat_Params'))
      class Flat_Params {
        @Field(z.object({ a: z.string() })) a!: unknown;
        @Str({ max: 3 }) id!: string;
        @Field(z.array(z.string())) b!: unknown;
      }
      expect(() => {
        assertFlatFields(Flat_Params, 'param', usedBy);
      }).toThrow(
        'nest-zod-kit: GET /x (X.list): @Param() Flat_Params.a, Flat_Params.b: an object or an array cannot travel in a path.',
      );
    });
  });

  describe('edge cases', () => {
    it('a union that refers to itself is walked once', () => {
      const Union: z.ZodType = z.lazy(() => z.union([Union, z.string()])).meta({ id: uniqueName('Flat_Union') });
      @Dto(uniqueName('Flat_SelfUnion'))
      class Flat_SelfUnion {
        @Field(Union) value!: unknown;
      }
      expect(() => {
        assertFlatFields(Flat_SelfUnion, 'query', usedBy);
      }).not.toThrow();
    });

    it('a self-referencing raw id is walked once', () => {
      const Link: z.ZodType = z.lazy(() => Link.optional()).meta({ id: uniqueName('Flat_Link') });
      @Dto(uniqueName('Flat_Loop'))
      class Flat_Loop {
        @Field(Link) value!: unknown;
      }
      expect(() => {
        assertFlatFields(Flat_Loop, 'query', usedBy);
      }).not.toThrow();
    });
  });
});

describe('assertPathFields', () => {
  const usedBy = 'PUT /users/:id (Users.update)';
  @Dto(uniqueName('Flat_PathParams'))
  class Flat_PathParams {
    @Str({ max: 9 }) id!: string;
    @Optional() @Str({ max: 9 }) slug?: string | null;
  }

  describe('accepts', () => {
    it.each<[string, string[]]>([
      ['both in one path', ['/users/:id/:slug']],
      ['spread over the module, controller and method paths', ['/orgs/:id', 'users', ':slug']],
      ['in any of several paths', ['/users/:id', '/users/:id/:slug']],
      ['a pattern and a wildcard', ['/users/:id(\\d+)', '/files/*slug']],
      ['an optional segment', ['/users/:id{/:slug}']],
      ['a quoted name', ['/users/:"id"/:"slug"']],
    ])('%s', (_label, paths) => {
      expect(() => {
        assertPathFields(Flat_PathParams, paths, usedBy);
      }).not.toThrow();
    });

    it.each<[string, string, string]>([
      ['a quoted name with a dash', 'foo-bar', '/u/:"foo-bar"'],
      ['a quoted name with an escaped quote', 'say"hi', '/u/:"say\\"hi"'],
      ['a Unicode name', 'ид', '/v/:ид'],
      ['a Unicode wildcard', 'পথ', '/files/*পথ'],
      ['a name with $ and _', '$id_2', '/u/:$id_2/x'],
    ])('%s (regression AUDIT5-diff #9: valid path-to-regexp names were refused)', (_label, key, path) => {
      @Dto(uniqueName('Flat_NamedParam'))
      class Flat_NamedParam {
        @Field(z.string()) [key]!: string;
      }
      expect(() => {
        assertPathFields(Flat_NamedParam, [path], usedBy);
      }).not.toThrow();
      expect(() => {
        assertPathFields(Flat_NamedParam, ['/u/:other'], usedBy);
      }).toThrow(`@Param() ${Flat_NamedParam.name}.${key}: not a parameter of the route's path.`);
    });
  });

  describe('rejects', () => {
    it('a field no path names (regression: documented as a path parameter the path does not have)', () => {
      expect(() => {
        assertPathFields(Flat_PathParams, ['PUT /users/:id', 'users', ':id'], usedBy);
      }).toThrow(
        "nest-zod-kit: PUT /users/:id (Users.update): @Param() Flat_PathParams.slug: not a parameter of the route's path. A whole @Param() DTO holds path parameters only: add :slug to the path, or leave the field out (OmitDto/PickDto).",
      );
    });

    it('several fields are listed; a name that only starts like a parameter does not count', () => {
      expect(() => {
        assertPathFields(Flat_PathParams, ['/users/:identity'], usedBy);
      }).toThrow('@Param() Flat_PathParams.id, Flat_PathParams.slug: not a parameter');
    });
  });
});
