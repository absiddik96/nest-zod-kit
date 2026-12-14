import { describe, expect, it } from 'vitest';
import { registerDtoName } from '../../src/core/dto-names.js';
import { Dto, Str } from '../../src/core/index.js';
import { COMPONENT_REF } from '../../src/nest/openapi-names.js';
import { assertCanonical, routesReferring, type SwaggerDocument } from '../../src/nest/openapi-report.js';

@Dto('OaReport_User')
class OaReport_User {
  @Str({ max: 5 }) name!: string;
}

@Dto('OaReport_Account')
class OaReportAccountDto {
  @Str({ max: 5 }) name!: string;
}

const ref = (name: string) => ({ $ref: COMPONENT_REF + name });
const json = (name: string) => ({ content: { 'application/json': { schema: ref(name) } } });

const document: SwaggerDocument = {
  paths: {
    '/users': {
      parameters: [{ schema: ref('User') }],
      get: { responses: { 200: json('User') } },
      post: { requestBody: json('UserInput'), responses: { 201: json('User') } },
    },
    '/teams': { patch: { requestBody: { content: { 'application/json': { schema: { items: ref('User') } } } } } },
  },
  components: {
    schemas: {
      User: { type: 'object' },
      UserInput: { type: 'object' },
      Wrapper: { properties: { inner: ref('Inner') } },
      Other: { items: ref('Inner') },
      Inner: { type: 'string' },
      Lonely: { type: 'string' },
    },
  },
};

describe('routesReferring', () => {
  describe('accepts', () => {
    it.each([
      ['User', 'GET /users, POST /users, PATCH /teams'],
      ['UserInput', 'POST /users'],
      ['Inner', "component 'Wrapper', component 'Other'"],
    ])('%s → %s', (name, expected) => {
      expect(routesReferring(document, name)).toBe(expected);
    });
  });

  describe('rejects', () => {
    it.each(['Lonely', 'Missing', 'Use'])('%s, referred to by nothing → no route', (name) => {
      expect(routesReferring(document, name)).toBe('no route (extraModels or @ApiExtraModels)');
    });
  });

  describe('edge cases', () => {
    it('a path-level parameters list is not an operation', () => {
      const onlyParameters: SwaggerDocument = { paths: { '/x': { parameters: [{ schema: ref('P') }] } } };
      expect(routesReferring(onlyParameters, 'P')).toBe('no route (extraModels or @ApiExtraModels)');
    });

    it('a document without components', () => {
      expect(routesReferring({ paths: {} }, 'User')).toBe('no route (extraModels or @ApiExtraModels)');
    });
  });
});

describe('assertCanonical', () => {
  const withRoute = (name: string): SwaggerDocument => ({
    paths: { '/x': { get: { responses: { 200: json(name) } } } },
  });
  const EMPTY_MODEL = { type: 'object', properties: {} };

  describe('accepts', () => {
    it.each<[string, Record<string, unknown>, ReadonlyMap<string, string>]>([
      ['no foreign components', {}, new Map([['OaReport_User', "the response schema of @Dto('OaReport_User')"]])],
      ['a foreign component of its own (a class with @ApiProperty)', { Pet: EMPTY_MODEL }, new Map()],
      ['a foreign component next to ours', { Pet: EMPTY_MODEL }, new Map([['User', 'ours']])],
    ])('%s → no error', (_label, foreign, ours) => {
      expect(() => {
        assertCanonical(withRoute('Pet'), { foreign, ours, dtos: [] });
      }).not.toThrow();
    });
  });

  describe('rejects', () => {
    it("@nestjs/swagger's model of a @Dto class the document uses, with the fields the CLI plugin lists (regression RECHECK7-A F5)", () => {
      const model = { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] };
      expect(() => {
        assertCanonical(withRoute('OaReport_User'), {
          foreign: { OaReport_User: model },
          ours: new Map(),
          dtos: [OaReport_User],
        });
      }).toThrow(
        "the OpenAPI component 'OaReport_User' is @nestjs/swagger's own model of the class OaReport_User (@Dto('OaReport_User')), which does not document its rules (it lists none of its fields, or only their names and types).",
      );
    });

    it("@nestjs/swagger's model of a @Dto class without a properties list", () => {
      expect(() => {
        assertCanonical(withRoute('OaReport_User'), {
          foreign: { OaReport_User: { type: 'object' } },
          ours: new Map(),
          dtos: [],
        });
      }).toThrow("the OpenAPI component 'OaReport_User' is @nestjs/swagger's own model of the class OaReport_User");
    });

    it("@nestjs/swagger's model of a @Dto class, named like the DTO", () => {
      expect(OaReport_User.name).toBe('OaReport_User');
      expect(() => {
        assertCanonical(withRoute('OaReport_User'), {
          foreign: { OaReport_User: EMPTY_MODEL },
          ours: new Map(),
          dtos: [],
        });
      }).toThrow(
        "nest-zod-kit: GET /x: the OpenAPI component 'OaReport_User' is @nestjs/swagger's own model of the class OaReport_User (@Dto('OaReport_User')), which does not document its rules (it lists none of its fields, or only their names and types). A @Dto class given as a type (@ApiResponse({ type }), @ApiBody({ type }), @ApiQuery({ type }), @ApiParam({ type }), a lazy type: () => OaReport_User, @ApiExtraModels or extraModels) is read by @nestjs/swagger, not by nest-zod-kit: use @Returns(OaReport_User) for a response, or standardSchema: schemaOf(OaReport_User).",
      );
    });

    it('a model named after the class of a DTO whose @Dto name differs names the DTO', () => {
      expect(OaReportAccountDto.name).toBe('OaReportAccountDto');
      expect(() => {
        assertCanonical(
          { paths: {} },
          { foreign: { OaReportAccountDto: EMPTY_MODEL }, ours: new Map([['OaReport_Account', 'ours']]), dtos: [] },
        );
      }).toThrow(
        /^nest-zod-kit: no route \(extraModels or @ApiExtraModels\): the OpenAPI component 'OaReportAccountDto' is @nestjs\/swagger's own model of the class OaReportAccountDto \(@Dto\('OaReport_Account'\)\), .* use @Returns\(OaReportAccountDto\) for a response, or standardSchema: schemaOf\(OaReportAccountDto\)\.$/,
      );
    });

    it('another schema under a name the package writes', () => {
      expect(() => {
        assertCanonical(withRoute('Pet'), {
          foreign: { Pet: { type: 'string' } },
          ours: new Map([['Pet', "the request schema of @Dto('Pet')"]]),
          dtos: [],
        });
      }).toThrow(
        "nest-zod-kit: GET /x: two different schemas are documented as the OpenAPI component 'Pet': one in the request schema of @Dto('Pet'), one @nestjs/swagger wrote itself (a class with @ApiProperty, or another library's schema). Give one of them another name (@Dto(name) or meta({ id })).",
      );
    });
  });

  describe('edge cases', () => {
    it('a class with @ApiProperty fields named like a DTO the document does not use: left alone', () => {
      const model = { type: 'object', properties: { name: { type: 'string' } } };
      expect(() => {
        assertCanonical(withRoute('OaReport_User'), {
          foreign: { OaReport_User: model, OaReportAccountDto: model },
          ours: new Map(),
          dtos: [],
        });
      }).not.toThrow();
    });

    it('a component with fields the DTO does not have is no model of it: a name clash when the package writes the name', () => {
      const model = { type: 'object', properties: { other: { type: 'string' } } };
      expect(() => {
        assertCanonical(withRoute('OaReport_User'), {
          foreign: { OaReport_User: model },
          ours: new Map([['OaReport_User', "the response schema of @Dto('OaReport_User')"]]),
          dtos: [OaReport_User],
        });
      }).toThrow("two different schemas are documented as the OpenAPI component 'OaReport_User'");
    });

    it('an empty component that is no object is no model', () => {
      expect(() => {
        assertCanonical(withRoute('OaReport_User'), {
          foreign: { OaReport_User: { type: 'string' } },
          ours: new Map(),
          dtos: [],
        });
      }).not.toThrow();
    });

    it('a name held by a class that is no @Dto: its class name is not a DTO model', () => {
      class OaReportPlainClass {
        readonly plain = true;
      }
      registerDtoName('OaReport_Plain', OaReportPlainClass);
      expect(() => {
        assertCanonical({ paths: {} }, { foreign: { OaReportPlainClass: EMPTY_MODEL }, ours: new Map(), dtos: [] });
      }).not.toThrow();
    });

    it('reports the first offending component in name order', () => {
      const foreign = { Zeta: {}, Alpha: {}, OaReport_User: EMPTY_MODEL };
      expect(() => {
        assertCanonical(
          { paths: {} },
          {
            foreign,
            ours: new Map([
              ['Zeta', 'z'],
              ['Alpha', 'a'],
            ]),
            dtos: [],
          },
        );
      }).toThrow("component 'Alpha'");
    });
  });
});
