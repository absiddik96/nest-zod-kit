import 'reflect-metadata';
import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  RequestMethod,
  Res,
  type Type,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  Bool,
  Default,
  Dto,
  type DtoClass,
  Field,
  Int,
  Nested,
  Optional,
  QueryBool,
  QueryInt,
  schemaOf,
  Str,
  z,
} from '../../src/core/index.js';
import { uniqueName } from '../core/helpers.js';
import { flatSchemaOf } from '../../src/nest/flat-schema.js';
import { missingSchemaErrorOf } from '../../src/nest/fail-closed.js';
import { type RouteArgs, routeArgsOf } from '../../src/nest/nest-internals.js';
import { documentedArgSchema, originalArgSchema } from '../../src/nest/arg-schema.js';
import { bindRouteArgs } from '../../src/nest/route-args.js';
import type { Route } from '../../src/nest/routes.js';
import { Returns } from '../../src/nest/index.js';
import {
  appModule,
  CreateJobRequest,
  CurrentUser,
  http,
  IdParams,
  ListJobsQuery,
  methodOf,
  NotADto,
  startApp,
  UpdateJobRequest,
} from './fixtures.js';

/** A route as `discoverRoutes` would list it, always `POST /route-args`. */
function routeOf(controller: Type, method: string): Route {
  return {
    controller,
    method,
    handler: methodOf(controller, method),
    verb: RequestMethod.POST,
    name: `${controller.name}.${method}`,
    endpoint: 'POST /route-args',
  };
}

/** The route arguments the class itself holds for `method` (not inherited ones). */
function ownArgs(controller: object, method: string): RouteArgs | undefined {
  return Reflect.getOwnMetadata('__routeArguments__', controller, method) as RouteArgs | undefined;
}

const NO_SCHEMA = 'has no schema. Type it with a @Dto class or pass { schema }.';

/** The DTO a bound schema stands for. */
function dtoOf(schema: unknown): unknown {
  const all: DtoClass[] = [CreateJobRequest, ListJobsQuery, IdParams];
  return all.find(
    (dto) => schema === schemaOf(dto) || schema === flatSchemaOf(dto) || schema === flatSchemaOf(dto, 'param'),
  );
}

/** A fresh controller with one DTO-typed argument per method: binding writes onto it, so each test gets its own. */
function boundController() {
  @Controller('route-args')
  class RouteArgs_Bound {
    @Post('body')
    body(@Body() _body: CreateJobRequest) {
      return undefined;
    }

    @Post('query')
    query(@Query() _query: ListJobsQuery) {
      return undefined;
    }

    @Post('params/:id')
    params(@Param() _params: IdParams) {
      return undefined;
    }

    @Post('query-field')
    queryField(@Query('filter') _filter: ListJobsQuery) {
      return undefined;
    }

    @Post('body-field')
    bodyField(@Body('job') _job: CreateJobRequest) {
      return undefined;
    }

    @Post('param-field/:id')
    paramField(@Param('id') _id: IdParams) {
      return undefined;
    }
  }
  return RouteArgs_Bound;
}

describe('bindRouteArgs', () => {
  describe('accepts', () => {
    it.each([
      ['@Body() body: CreateJobRequest', 'body', '3:0', schemaOf(CreateJobRequest)],
      ['@Query() query: ListJobsQuery', 'query', '4:0', flatSchemaOf(ListJobsQuery)],
      ['@Param() params: IdParams', 'params', '5:0', flatSchemaOf(IdParams, 'param')],
      ["@Query('filter') filter: ListJobsQuery", 'queryField', '4:0', schemaOf(ListJobsQuery)],
      ["@Body('job') job: CreateJobRequest", 'bodyField', '3:0', schemaOf(CreateJobRequest)],
      ["@Param('id') id: IdParams", 'paramField', '5:0', schemaOf(IdParams)],
    ])('%s → binds the schema', (_title, method, key, schema) => {
      const RouteArgs_Bound = boundController();
      const before = routeArgsOf(RouteArgs_Bound, method);
      expect(before[key]?.schema).toBeUndefined();

      expect(bindRouteArgs(routeOf(RouteArgs_Bound, method))).toEqual({
        validates: true,
        violations: [],
        dtos: [dtoOf(schema)],
      });

      const after = routeArgsOf(RouteArgs_Bound, method);
      expect(after).toEqual({ [key]: { ...before[key], schema } });
      expect(after[key]?.schema).toBe(schema);
    });

    it('keeps the other arguments as they are (custom decorators, @Req, @Res, pipes)', () => {
      @Controller('route-args')
      class RouteArgs_Mixed {
        @Post()
        create(
          @Req() _request: unknown,
          @CurrentUser() _user: unknown,
          @Body(ParseIntPipe) _body: CreateJobRequest,
          @Res({ passthrough: true }) _response: unknown,
        ) {
          return undefined;
        }
      }
      const before = routeArgsOf(RouteArgs_Mixed, 'create');
      const keys = Object.keys(before);

      expect(bindRouteArgs(routeOf(RouteArgs_Mixed, 'create'))).toEqual({
        validates: true,
        violations: [],
        dtos: [CreateJobRequest],
      });

      const after = routeArgsOf(RouteArgs_Mixed, 'create');
      expect(Object.keys(after)).toEqual(keys);
      for (const key of keys.filter((name) => name !== '3:2')) expect(after[key]).toBe(before[key]);
      expect(after['3:2']).toEqual({
        index: 2,
        data: undefined,
        pipes: [ParseIntPipe],
        schema: schemaOf(CreateJobRequest),
      });
    });

    it('an explicit zod { schema } is replaced by a documented copy that validates the same, and counts as validated', () => {
      const schema = z.object({ n: z.int() });
      @Controller('route-args')
      class RouteArgs_Explicit {
        @Post()
        create(@Body({ schema }) _body: unknown) {
          return undefined;
        }
      }
      const before = ownArgs(RouteArgs_Explicit, 'create');

      expect(bindRouteArgs(routeOf(RouteArgs_Explicit, 'create'))).toEqual({
        validates: true,
        violations: [],
        dtos: [],
      });

      const copy = ownArgs(RouteArgs_Explicit, 'create')?.['3:0']?.schema;
      expect(before?.['3:0']?.schema).toBe(schema);
      expect(copy).not.toBe(schema);
      expect(originalArgSchema(copy)).toBe(schema);
      expect(copy).toBe(documentedArgSchema(schema, 'any origin'));
      const input = (copy as { '~standard': { jsonSchema: Record<string, (o: object) => unknown> } })[
        '~standard'
      ].jsonSchema.input?.({ target: 'openapi-3.0' });
      // Documented as the request checks it: strict (regression: M4, documented as written).
      expect(input).toMatchObject({ additionalProperties: false });
    });

    it('{ schema: schemaOf(Dto) } is kept as it is and bound as that DTO, twice too (regression VERIFY6-design F2, diff M3)', () => {
      @Controller('route-args')
      class RouteArgs_OwnDtoSchema {
        @Post()
        create(@Body({ schema: schemaOf(CreateJobRequest) }) _body: unknown) {
          return undefined;
        }
      }
      const route = routeOf(RouteArgs_OwnDtoSchema, 'create');
      for (let run = 0; run < 2; run += 1) {
        expect(bindRouteArgs(route)).toEqual({ validates: true, violations: [], dtos: [CreateJobRequest] });
        expect(ownArgs(RouteArgs_OwnDtoSchema, 'create')?.['3:0']?.schema).toBe(schemaOf(CreateJobRequest));
      }
    });

    it("{ schema: schemaOf(Dto) } validates with the DTO's field error codes and its maxDepth (regression VERIFY6-design F2)", async () => {
      @Dto(uniqueName('RouteArgs_V6Tree'), { maxDepth: 2 })
      class RouteArgs_V6Tree {
        @Str({ max: 3, error: 'BAD_NAME' }) name!: string;
        @Optional() @Nested(() => RouteArgs_V6Tree) c?: RouteArgs_V6Tree | null;
      }
      @Controller('own-dto-schema')
      class RouteArgs_OwnTree {
        @Post() @Returns(null) create(@Body({ schema: schemaOf(RouteArgs_V6Tree) }) _body: RouteArgs_V6Tree) {
          return undefined;
        }
      }
      const app = await startApp(appModule({}, [RouteArgs_OwnTree]));
      try {
        const deep = { name: 'a', c: { name: 'b', c: { name: 'c' } } };
        const tooDeep = await http(app).post('/own-dto-schema').send(deep).expect(422);
        expect(tooDeep.body.error.details).toEqual([expect.objectContaining({ code: 'TOO_DEEP', params: { max: 2 } })]);
        const named = await http(app).post('/own-dto-schema').send({ name: 'toolong' }).expect(422);
        expect(named.body.error.details).toEqual([expect.objectContaining({ field: 'name', code: 'BAD_NAME' })]);
      } finally {
        await app.close();
      }
    });

    it("a named argument's zod { schema } (@Query('q', { schema })) is documented too", () => {
      const schema = z.string().max(3);
      @Controller('route-args')
      class RouteArgs_NamedSchema {
        @Post()
        create(@Query('q', { schema }) _q: string) {
          return undefined;
        }
      }
      expect(bindRouteArgs(routeOf(RouteArgs_NamedSchema, 'create')).validates).toBe(true);
      expect(originalArgSchema(ownArgs(RouteArgs_NamedSchema, 'create')?.['4:0']?.schema)).toBe(schema);
    });

    it('binding twice keeps the documented copy: nothing is rewritten', () => {
      const schema = z.object({ n: z.int() });
      @Controller('route-args')
      class RouteArgs_ExplicitTwice {
        @Post()
        create(@Body({ schema }) _body: unknown) {
          return undefined;
        }
      }
      const route = routeOf(RouteArgs_ExplicitTwice, 'create');
      bindRouteArgs(route);
      const bound = ownArgs(RouteArgs_ExplicitTwice, 'create');
      bindRouteArgs(route);
      expect(ownArgs(RouteArgs_ExplicitTwice, 'create')).toBe(bound);
    });

    it('a { schema } of another Standard Schema library is kept untouched', () => {
      const schema = {
        '~standard': { version: 1 as const, vendor: 'other', validate: (value: unknown) => ({ value }) },
      };
      @Controller('route-args')
      class RouteArgs_Foreign {
        @Post()
        create(@Body({ schema }) _body: unknown) {
          return undefined;
        }
      }
      const before = ownArgs(RouteArgs_Foreign, 'create');
      expect(bindRouteArgs(routeOf(RouteArgs_Foreign, 'create')).validates).toBe(true);
      expect(ownArgs(RouteArgs_Foreign, 'create')).toBe(before);
    });

    it('binds a method a controller inherits on the controller itself; the base class keeps its own, untouched', () => {
      abstract class RouteArgs_Base {
        @Post(':id')
        create(@Param('id') _id: string, @Body() _body: CreateJobRequest) {
          return undefined;
        }
      }
      @Controller('route-args')
      class RouteArgs_Child extends RouteArgs_Base {}
      const base = ownArgs(RouteArgs_Base, 'create');

      expect(bindRouteArgs(routeOf(RouteArgs_Child, 'create'))).toEqual({
        validates: true,
        violations: [],
        dtos: [CreateJobRequest],
      });

      expect(ownArgs(RouteArgs_Base, 'create')).toBe(base);
      expect(base?.['3:1']?.schema).toBeUndefined();
      const child = ownArgs(RouteArgs_Child, 'create');
      expect(child?.['3:1']?.schema).toBe(schemaOf(CreateJobRequest));
      // Copies, not the base's own objects: swagger leaves those out of a subclass's parameters.
      expect(child?.['5:0']).toEqual(base?.['5:0']);
      expect(child?.['5:0']).not.toBe(base?.['5:0']);
    });

    it('sibling controllers overriding an inherited method with their own body types → each bound with its own DTO', () => {
      abstract class RouteArgs_GenericBase {
        @Post()
        create(@Body() _body: unknown) {
          return undefined;
        }
      }
      @Controller('a')
      class RouteArgs_CreateA extends RouteArgs_GenericBase {
        @Post()
        override create(_body: CreateJobRequest) {
          return undefined;
        }
      }
      @Controller('b')
      class RouteArgs_UpdateB extends RouteArgs_GenericBase {
        @Post()
        override create(_body: UpdateJobRequest) {
          return undefined;
        }
      }

      expect(bindRouteArgs(routeOf(RouteArgs_CreateA, 'create')).dtos).toEqual([CreateJobRequest]);
      expect(bindRouteArgs(routeOf(RouteArgs_UpdateB, 'create')).dtos).toEqual([UpdateJobRequest]);

      expect(routeArgsOf(RouteArgs_CreateA, 'create')['3:0']?.schema).toBe(schemaOf(CreateJobRequest));
      expect(routeArgsOf(RouteArgs_UpdateB, 'create')['3:0']?.schema).toBe(schemaOf(UpdateJobRequest));
      expect(ownArgs(RouteArgs_GenericBase, 'create')?.['3:0']?.schema).toBeUndefined();
    });

    it('a subclass of a bound controller with other parameter types → the schema the binder wrote is worked out again', () => {
      @Controller('base')
      class RouteArgs_BoundBase {
        @Post()
        create(@Body() _body: CreateJobRequest) {
          return undefined;
        }
      }
      @Controller('child')
      class RouteArgs_OtherChild extends RouteArgs_BoundBase {
        @Post()
        override create(_body: UpdateJobRequest) {
          return undefined;
        }
      }
      bindRouteArgs(routeOf(RouteArgs_BoundBase, 'create'));

      expect(bindRouteArgs(routeOf(RouteArgs_OtherChild, 'create')).dtos).toEqual([UpdateJobRequest]);
      expect(routeArgsOf(RouteArgs_OtherChild, 'create')['3:0']?.schema).toBe(schemaOf(UpdateJobRequest));
      expect(routeArgsOf(RouteArgs_BoundBase, 'create')['3:0']?.schema).toBe(schemaOf(CreateJobRequest));
    });

    it('a subclass that types a bound path param without a DTO (an intersection: typed Object) → the schema the binder wrote is dropped', () => {
      @Controller('base')
      class RouteArgs_ParamBase {
        @Post(':id')
        create(@Param('id') _id: IdParams) {
          return undefined;
        }
      }
      @Controller('child')
      class RouteArgs_ParamChild extends RouteArgs_ParamBase {
        @Post(':id')
        override create(_id: IdParams & string) {
          return undefined;
        }
      }
      bindRouteArgs(routeOf(RouteArgs_ParamBase, 'create'));

      expect(bindRouteArgs(routeOf(RouteArgs_ParamChild, 'create'))).toEqual({
        validates: false,
        violations: [],
        dtos: [],
      });
      expect(ownArgs(RouteArgs_ParamChild, 'create')?.['5:0']).toEqual({ index: 0, data: 'id', pipes: [] });
      expect(routeArgsOf(RouteArgs_ParamBase, 'create')['5:0']?.schema).toBe(schemaOf(IdParams));
    });

    it("a subclass of a controller with a user's { schema } → the user's schema is kept (as its documented copy)", () => {
      const schema = z.strictObject({ n: z.int() });
      @Controller('base')
      class RouteArgs_GivenBase {
        @Post()
        create(@Body({ schema }) _body: unknown) {
          return undefined;
        }
      }
      @Controller('child')
      class RouteArgs_GivenChild extends RouteArgs_GivenBase {
        @Post()
        override create(_body: UpdateJobRequest) {
          return undefined;
        }
      }

      expect(bindRouteArgs(routeOf(RouteArgs_GivenChild, 'create'))).toEqual({
        validates: true,
        violations: [],
        dtos: [],
      });
      expect(originalArgSchema(routeArgsOf(RouteArgs_GivenChild, 'create')['3:0']?.schema)).toBe(schema);
    });

    it('a whole @Query() / @Param() DTO of @QueryInt, @QueryBool, z.coerce and strings binds', () => {
      @Dto(uniqueName('RouteArgs_StringQuery'))
      class RouteArgs_StringQuery {
        @QueryInt({ max: 99 }) page!: number;
        @QueryBool() active!: boolean;
        @Field(z.coerce.number()) limit!: number;
        @Str({ max: 9 }) q!: string;
      }
      @Controller('route-args')
      class RouteArgs_StringController {
        @Get()
        list(@Query() _query: RouteArgs_StringQuery) {
          return undefined;
        }

        @Get(':page/:active/:limit/:q')
        one(@Param() _params: RouteArgs_StringQuery) {
          return undefined;
        }
      }
      expect(() => bindRouteArgs(routeOf(RouteArgs_StringController, 'list'))).not.toThrow();
      expect(() => bindRouteArgs(routeOf(RouteArgs_StringController, 'one'))).not.toThrow();
      expect(ownArgs(RouteArgs_StringController, 'one')?.['5:0']?.schema).toBe(
        flatSchemaOf(RouteArgs_StringQuery, 'param'),
      );
    });

    it('a whole @Param() DTO whose fields are quoted or Unicode path names binds (regression AUDIT5-diff #9: refused)', () => {
      @Dto(uniqueName('RouteArgs_NamedParams'))
      class RouteArgs_NamedParams {
        @Field(z.string()) 'foo-bar'!: string;
        @Field(z.string()) ид!: string;
      }
      @Controller('route-args')
      class RouteArgs_NamedController {
        @Get('u/:"foo-bar"/v/:ид')
        both(@Param() _params: RouteArgs_NamedParams) {
          return undefined;
        }

        @Get('u/:"foo-bar"')
        partial(@Param() _params: RouteArgs_NamedParams) {
          return undefined;
        }
      }
      expect(() => bindRouteArgs(routeOf(RouteArgs_NamedController, 'both'))).not.toThrow();
      expect(() => bindRouteArgs(routeOf(RouteArgs_NamedController, 'partial'))).toThrow(
        "@Param() RouteArgs_NamedParams.ид: not a parameter of the route's path.",
      );
    });
  });

  describe('rejects', () => {
    it('a whole @Query() DTO with an object field → the app does not start (regression: documented, but unsendable)', () => {
      @Dto(uniqueName('RouteArgs_ObjectQuery'))
      class RouteArgs_ObjectQuery {
        @Field(z.object({ a: z.string() })) filter!: { a: string };
      }
      @Controller('route-args')
      class RouteArgs_ObjectQueryController {
        @Post()
        create(@Query() _query: RouteArgs_ObjectQuery) {
          return undefined;
        }
      }
      expect(() => bindRouteArgs(routeOf(RouteArgs_ObjectQueryController, 'create'))).toThrow(
        'nest-zod-kit: POST /route-args (RouteArgs_ObjectQueryController.create): @Query() RouteArgs_ObjectQuery.filter: an object or an array cannot travel in a query string.',
      );
    });

    it('a whole @Query() / @Param() DTO with a field that takes no string → the app does not start (regression AUDIT5 F-I: every request failed with INVALID_TYPE)', () => {
      @Dto(uniqueName('RouteArgs_NumberQuery'))
      class RouteArgs_NumberQuery {
        @Int({ max: 99 }) page!: number;
        @Field(z.number()) limit!: number;
        @Bool() active!: boolean;
      }
      @Controller('route-args')
      class RouteArgs_NumberController {
        @Get()
        list(@Query() _query: RouteArgs_NumberQuery) {
          return undefined;
        }

        @Get(':page/:limit/:active')
        one(@Param() _params: RouteArgs_NumberQuery) {
          return undefined;
        }
      }
      const fields = 'RouteArgs_NumberQuery.page, RouteArgs_NumberQuery.limit, RouteArgs_NumberQuery.active';
      expect(() => bindRouteArgs(routeOf(RouteArgs_NumberController, 'list'))).toThrow(
        `nest-zod-kit: POST /route-args (RouteArgs_NumberController.list): @Query() ${fields}: every value in a query string is a string, which this field never accepts. Use @QueryInt or @QueryBool (or z.coerce) for a number or a boolean.`,
      );
      expect(() => bindRouteArgs(routeOf(RouteArgs_NumberController, 'one'))).toThrow(
        `nest-zod-kit: POST /route-args (RouteArgs_NumberController.one): @Param() ${fields}: every value in a path is a string, which this field never accepts.`,
      );
    });

    it('a whole @Param() DTO with a field the path does not name → the app does not start (regression: a phantom path parameter)', () => {
      @Dto(uniqueName('RouteArgs_PathParams'))
      class RouteArgs_PathParams {
        @Field(z.string()) id!: string;
        @Field(z.string()) slug!: string;
      }
      @Controller(':id')
      class RouteArgs_PathController {
        @Post(['edit/:slug', 'edit'])
        edit(@Param() _params: RouteArgs_PathParams) {
          return undefined;
        }

        @Post('stray')
        stray(@Param() _params: RouteArgs_PathParams) {
          return undefined;
        }
      }
      expect(() => bindRouteArgs(routeOf(RouteArgs_PathController, 'edit'))).not.toThrow();
      expect(() => bindRouteArgs(routeOf(RouteArgs_PathController, 'stray'))).toThrow(
        "nest-zod-kit: POST /route-args (RouteArgs_PathController.stray): @Param() RouteArgs_PathParams.slug: not a parameter of the route's path. A whole @Param() DTO holds path parameters only: add :slug to the path, or leave the field out (OmitDto/PickDto).",
      );
    });

    it('a whole @Param() DTO on a class without @Controller() path: only the endpoint counts', () => {
      @Dto(uniqueName('RouteArgs_LooseParams'))
      class RouteArgs_LooseParams {
        @Field(z.string()) id!: string;
      }
      class RouteArgs_NoPath {
        @Post()
        one(@Param() _params: RouteArgs_LooseParams) {
          return undefined;
        }
      }
      expect(() => bindRouteArgs({ ...routeOf(RouteArgs_NoPath, 'one'), endpoint: 'POST /x/:id' })).not.toThrow();
    });

    it.each([
      ['body', '@Body()'],
      ['bodyField', "@Body('job')"],
    ])(
      "the route's own %s DTO that cannot be built → the startup build error, naming the route (regression: no route)",
      (method) => {
        @Dto(uniqueName('RouteArgs_BadDefault'))
        class RouteArgs_BadDefault {
          @Default(-5) @Int({ min: 0 }) salary!: number;
        }
        @Controller('route-args')
        class RouteArgs_BadDefaultController {
          @Post()
          body(@Body() _body: RouteArgs_BadDefault) {
            return undefined;
          }

          @Post('field')
          bodyField(@Body('job') _job: RouteArgs_BadDefault) {
            return undefined;
          }
        }
        expect(() => bindRouteArgs(routeOf(RouteArgs_BadDefaultController, method))).toThrow(
          `nest-zod-kit: the request schema of RouteArgs_BadDefault (used by POST /route-args (RouteArgs_BadDefaultController.${method})) cannot be built: 'RouteArgs_BadDefault.salary' has @Default(-5), which the field rejects (TOO_SMALL).`,
        );
      },
    );

    it('a whole @Query() DTO that cannot be built → the startup build error, naming the route', () => {
      class RouteArgs_NoDto {
        readonly kind = 'none';
      }
      @Dto(uniqueName('RouteArgs_BrokenQuery'))
      class RouteArgs_BrokenQuery {
        @Nested(() => RouteArgs_NoDto) inner!: RouteArgs_NoDto;
      }
      @Controller('route-args')
      class RouteArgs_BrokenQueryController {
        @Post()
        create(@Query() _query: RouteArgs_BrokenQuery) {
          return undefined;
        }
      }
      expect(() => bindRouteArgs(routeOf(RouteArgs_BrokenQueryController, 'create'))).toThrow(
        /^nest-zod-kit: the request schema of RouteArgs_BrokenQuery \(used by POST \/route-args \(RouteArgs_BrokenQueryController\.create\)\) cannot be built: /,
      );
    });

    interface Shape {
      id: string;
    }

    @Controller('route-args')
    class RouteArgs_Missing {
      @Post()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the case under test
      anyBody(@Body() _body: any) {
        return undefined;
      }

      @Post()
      numberBody(@Body() _body: number) {
        return undefined;
      }

      @Post()
      stringBody(@Body() _body: string) {
        return undefined;
      }

      @Post()
      booleanBody(@Body() _body: boolean) {
        return undefined;
      }

      @Post()
      interfaceBody(@Body() _body: Shape) {
        return undefined;
      }

      @Post()
      arrayBody(@Body() _body: string[]) {
        return undefined;
      }

      @Post()
      classBody(@Body() _body: NotADto) {
        return undefined;
      }

      @Post()
      queryField(@Query('page') _page: number) {
        return undefined;
      }

      @Post()
      bodyField(@Body('name') _name: string) {
        return undefined;
      }

      @Post()
      wholeQuery(@Query() _query: Record<string, string>) {
        return undefined;
      }

      @Post()
      wholeParams(@Param() _params: Record<string, string>) {
        return undefined;
      }

      @Post()
      second(@CurrentUser() _user: unknown, @Body() _body: Shape) {
        return undefined;
      }
    }

    it.each([
      ['anyBody', '@Body() (index 0, typed Object)'],
      ['numberBody', '@Body() (index 0, typed Number)'],
      ['stringBody', '@Body() (index 0, typed String)'],
      ['booleanBody', '@Body() (index 0, typed Boolean)'],
      ['interfaceBody', '@Body() (index 0, typed Object)'],
      ['arrayBody', '@Body() (index 0, typed Array)'],
      ['classBody', '@Body() (index 0, typed NotADto)'],
      ['queryField', "@Query('page') (index 0, typed Number)"],
      ['bodyField', "@Body('name') (index 0, typed String)"],
      ['wholeQuery', '@Query() (index 0, typed Object)'],
      ['wholeParams', '@Param() (index 0, typed Object)'],
      ['second', '@Body() (index 1, typed Object)'],
    ])('%s → %s, marked for the pipe to fail closed', (method, arg) => {
      const before = ownArgs(RouteArgs_Missing, method) ?? {};
      const key = Object.keys(before).find((name) => /^[345]:/.test(name)) ?? '';

      expect(bindRouteArgs(routeOf(RouteArgs_Missing, method))).toEqual({
        validates: false,
        violations: [
          {
            kind: 'missing-schema',
            handler: `RouteArgs_Missing.${method}`,
            route: 'POST /route-args',
            arg,
            message: `POST /route-args (RouteArgs_Missing.${method}): ${arg} ${NO_SCHEMA}`,
          },
        ],
        dtos: [],
      });
      const after = ownArgs(RouteArgs_Missing, method) ?? {};
      const error = missingSchemaErrorOf(after[key]?.schema);
      expect([error?.handler, error?.arg]).toStrictEqual([`RouteArgs_Missing.${method}`, arg]);
      expect({ ...after[key], schema: undefined }).toEqual({ ...before[key], schema: undefined });
    });

    it('a second run keeps the same marker: nothing is rewritten', () => {
      @Controller('route-args')
      class RouteArgs_MarkedTwice {
        @Post()
        create(@Body() _body: NotADto) {
          return undefined;
        }
      }
      const route = routeOf(RouteArgs_MarkedTwice, 'create');
      bindRouteArgs(route);
      const marked = ownArgs(RouteArgs_MarkedTwice, 'create');

      expect(bindRouteArgs(route).violations).toHaveLength(1);
      expect(ownArgs(RouteArgs_MarkedTwice, 'create')).toBe(marked);
    });

    it('reports every argument without a schema (last argument first: parameter decorators run right to left) and still binds the others', () => {
      @Controller('route-args')
      class RouteArgs_Several {
        @Post(':id')
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the case under test
        create(@Body() _body: any, @Query('q') _q: string, @Param() _params: IdParams) {
          return undefined;
        }
      }
      const result = bindRouteArgs(routeOf(RouteArgs_Several, 'create'));

      expect(result.validates).toBe(true);
      expect(result.dtos).toEqual([IdParams]);
      expect(result.violations.map((violation) => violation.arg)).toEqual([
        "@Query('q') (index 1, typed String)",
        '@Body() (index 0, typed Object)',
      ]);
      expect(routeArgsOf(RouteArgs_Several, 'create')['5:2']?.schema).toBe(flatSchemaOf(IdParams, 'param'));
    });

    it('without emitDecoratorMetadata → says there is no type information', () => {
      @Controller('route-args')
      class RouteArgs_NoMetadata {
        @Post()
        create(@Body() _body: CreateJobRequest, @Query('q') _q: string) {
          return undefined;
        }
      }
      Reflect.deleteMetadata('design:paramtypes', RouteArgs_NoMetadata.prototype, 'create');
      const untyped = 'with no type information (compile with emitDecoratorMetadata)';

      expect(bindRouteArgs(routeOf(RouteArgs_NoMetadata, 'create')).violations).toEqual([
        {
          kind: 'missing-schema',
          handler: 'RouteArgs_NoMetadata.create',
          route: 'POST /route-args',
          arg: `@Query('q') (index 1, ${untyped})`,
          message: `POST /route-args (RouteArgs_NoMetadata.create): @Query('q') (index 1, ${untyped}) ${NO_SCHEMA}`,
        },
        {
          kind: 'missing-schema',
          handler: 'RouteArgs_NoMetadata.create',
          route: 'POST /route-args',
          arg: `@Body() (index 0, ${untyped})`,
          message: `POST /route-args (RouteArgs_NoMetadata.create): @Body() (index 0, ${untyped}) ${NO_SCHEMA}`,
        },
      ]);
    });
  });

  describe('edge cases', () => {
    @Controller('route-args')
    class RouteArgs_Edge {
      @Post()
      noArgs() {
        return undefined;
      }

      @Post(':id')
      pathParam(@Param('id') _id: string) {
        return undefined;
      }

      @Post()
      customOnly(@CurrentUser() _user: unknown, @Req() _request: unknown, @Res() _response: unknown) {
        return undefined;
      }

      @Post(':id')
      paramAndBody(@Param('id') _id: string, @Body() _body: CreateJobRequest) {
        return undefined;
      }
    }

    it.each([
      ['a method without arguments', 'noArgs', false],
      ["@Param('id') id: string (a path param by name needs no schema)", 'pathParam', false],
      ['only custom, @Req() and @Res() arguments', 'customOnly', false],
      ["@Param('id') id: string next to a @Dto body", 'paramAndBody', true],
    ])('%s → validates: %s, no violations', (_title, method, validates) => {
      expect(bindRouteArgs(routeOf(RouteArgs_Edge, method))).toEqual({
        validates,
        violations: [],
        dtos: validates ? [CreateJobRequest] : [],
      });
    });

    it.each(['pathParam', 'customOnly'])('%s → the metadata is not rewritten', (method) => {
      const before = ownArgs(RouteArgs_Edge, method);
      bindRouteArgs(routeOf(RouteArgs_Edge, method));
      expect(ownArgs(RouteArgs_Edge, method)).toBe(before);
    });

    it('a second run is idempotent: the bound schema counts as validated and nothing is rewritten', () => {
      @Controller('route-args')
      class RouteArgs_Twice {
        @Post()
        create(@Body() _body: CreateJobRequest) {
          return undefined;
        }
      }
      const route = routeOf(RouteArgs_Twice, 'create');
      bindRouteArgs(route);
      const bound = ownArgs(RouteArgs_Twice, 'create');

      expect(bindRouteArgs(route)).toEqual({ validates: true, violations: [], dtos: [CreateJobRequest] });
      expect(ownArgs(RouteArgs_Twice, 'create')).toBe(bound);
      expect(bound?.['3:0']?.schema).toBe(schemaOf(CreateJobRequest));
    });

    it('a second run on an inherited method: the copy on the controller is kept, the base stays untouched', () => {
      abstract class RouteArgs_TwiceBase {
        @Post()
        create(@Body() _body: CreateJobRequest) {
          return undefined;
        }
      }
      @Controller('a')
      class RouteArgs_TwiceA extends RouteArgs_TwiceBase {}
      const base = ownArgs(RouteArgs_TwiceBase, 'create');

      bindRouteArgs(routeOf(RouteArgs_TwiceA, 'create'));
      const bound = ownArgs(RouteArgs_TwiceA, 'create');

      expect(bindRouteArgs(routeOf(RouteArgs_TwiceA, 'create'))).toEqual({
        validates: true,
        violations: [],
        dtos: [CreateJobRequest],
      });
      expect(ownArgs(RouteArgs_TwiceA, 'create')).toBe(bound);
      expect(ownArgs(RouteArgs_TwiceBase, 'create')).toBe(base);
    });
  });
});
