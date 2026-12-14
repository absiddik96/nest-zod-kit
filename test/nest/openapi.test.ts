import 'reflect-metadata';
import {
  Body,
  ConsoleLogger,
  Controller,
  Get,
  HttpCode,
  type INestApplication,
  Logger,
  Param,
  Post,
  Query,
  RequestMethod,
  VersioningType,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import * as swaggerModule from '@nestjs/swagger';
import {
  ApiExtraModels,
  ApiResponse,
  DECORATORS,
  DocumentBuilder,
  type OpenAPIObject,
  SwaggerModule,
} from '@nestjs/swagger';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Dto, schemaOf, Str } from '../../src/core/index.js';
import { Returns } from '../../src/nest/index.js';
import { uniqueName } from '../core/helpers.js';
import { flatSchemaOf } from '../../src/nest/flat-schema.js';
import { routeArgsOf } from '../../src/nest/nest-internals.js';
import { createOpenApiDocument } from '../../src/nest/openapi-document.js';
import { documentRoute, isSwaggerNotFound, loadSwagger, type Swagger } from '../../src/nest/openapi.js';
import { docSourceOf } from '../../src/nest/openapi-schema.js';
import type { Route } from '../../src/nest/routes.js';
import {
  appModule,
  compile,
  CreateJobRequest,
  http,
  IdParams,
  JobResponse,
  jobsController,
  ListJobsQuery,
  MeResponse,
  methodOf,
  recordingLogger,
  startApp,
  usersController,
  validJob,
} from './fixtures.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- walking an OpenAPI document
type Json = Record<string, any>;

function defined<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}

function document(app: INestApplication): OpenAPIObject {
  return SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('t').build());
}

const schemasOf = (doc: OpenAPIObject): Json => defined(doc.components?.schemas);
const operation = (doc: OpenAPIObject, path: string, verb: string): Json => defined((doc.paths[path] as Json)[verb]);
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: unknown) => ({ 'application/json': { schema } });
const validationFailed = { description: 'Validation failed', content: json(ref('ValidationFailedResponse')) };

@Controller({ path: 'docs', version: '2' })
class OpenApi_DocsController {
  @Get(':id')
  @Returns(MeResponse)
  one(@Param() params: IdParams) {
    return { id: params.id };
  }

  @Get()
  @Returns(MeResponse)
  filtered(@Query('filter') filter: ListJobsQuery) {
    return { id: String(filter.page) };
  }

  @Post('accepted')
  @HttpCode(202)
  @Returns(JobResponse)
  accept(@Body() body: CreateJobRequest) {
    return { id: 'a', company: body.company, status: body.status };
  }

  @Post('mine')
  @ApiResponse({ status: 201, description: 'Mine' })
  @ApiResponse({ status: 422, description: 'My errors' })
  @Returns(JobResponse)
  mine(@Body() body: CreateJobRequest) {
    return { id: 'm', company: body.company, status: body.status };
  }

  @Post('explicit')
  @Returns(MeResponse, 299)
  explicit() {
    return { id: 'x' };
  }
}

describe('OpenAPI, normal flow: NestFactory.create → createDocument → listen', () => {
  let app: INestApplication;
  let doc: OpenAPIObject;
  let boundBeforeCreate: unknown;
  let boundBeforeDocument: unknown;

  beforeAll(async () => {
    Logger.overrideLogger(recordingLogger());
    const JobsController = jobsController();
    boundBeforeCreate = routeArgsOf(JobsController, 'list')['4:0']?.schema;
    app = await NestFactory.create(appModule({}, [JobsController, usersController()]));
    // The binder ran inside create(): the schema is already in the route metadata.
    boundBeforeDocument = routeArgsOf(JobsController, 'list')['4:0']?.schema;
    doc = document(app);
    await app.listen(0);
  });
  afterAll(async () => {
    await app.close();
    Logger.overrideLogger(new ConsoleLogger());
  });

  describe('accepts', () => {
    it('binds inside NestFactory.create(), before createDocument', () => {
      expect(boundBeforeCreate).toBeUndefined();
      expect(boundBeforeDocument).toBe(flatSchemaOf(ListJobsQuery));
    });

    it('documents a request body by DTO name (request-only: the plain name, @Default and all), strict, with its required fields', () => {
      // createOpenApiDocument: plain createDocument keeps one component per name, so the request
      // and the response side of Nest_Salary (both used by the app) would share it.
      const own = createOpenApiDocument(app, new DocumentBuilder().setTitle('t').build()) as unknown as OpenAPIObject;
      const schemas = schemasOf(own);
      expect(schemas.Nest_CreateJob).toMatchObject({
        type: 'object',
        additionalProperties: false,
        required: ['company', 'contact', 'tags'],
      });
      // OpenAPI 3.0.3 form that allows null (regression: { nullable, allOf } without a type, which means "not null").
      const salary = schemas.Nest_CreateJob.properties.salary as Json;
      const salaryName = String(salary.anyOf[0].$ref).replace('#/components/schemas/', '');
      expect(salary).toEqual({
        anyOf: [ref(salaryName), { type: 'object', nullable: true, enum: [null] }],
      });
      expect(schemas[salaryName]).toEqual({
        type: 'object',
        properties: {
          min: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
          max: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
        },
        required: ['min', 'max'],
        additionalProperties: false,
      });
      expect(operation(own, '/jobs', 'post').requestBody).toEqual({
        required: true,
        content: json(ref('Nest_CreateJob')),
      });
    });

    it('invents no class-named component for DTO classes', () => {
      expect(Object.keys(schemasOf(doc)).sort()).toEqual([
        'Nest_CreateJob',
        'Nest_Job',
        'Nest_Me',
        'Nest_PatchResult',
        'Nest_Salary',
        'Nest_UpdateJob',
        'ValidationFailedResponse',
      ]);
    });

    it.each([
      [
        'POST /jobs',
        '/jobs',
        'post',
        { '201': { description: 'Created', content: json(ref('Nest_Job')) }, '422': validationFailed },
      ],
      [
        'GET /jobs',
        '/jobs',
        'get',
        {
          '200': { description: 'OK', content: json({ type: 'array', items: ref('Nest_Job') }) },
          '422': validationFailed,
        },
      ],
      ['GET /jobs/{id}', '/jobs/{id}', 'get', { '200': { description: 'OK', content: json(ref('Nest_Job')) } }],
      ['DELETE /jobs/{id}', '/jobs/{id}', 'delete', { '204': { description: 'No content' } }],
      [
        'POST /jobs/schema',
        '/jobs/schema',
        'post',
        { '200': { description: 'OK', content: json(ref('Nest_Me')) }, '422': validationFailed },
      ],
      ['GET /users/me', '/users/me', 'get', { '200': { description: 'OK', content: json(ref('Nest_Me')) } }],
      ['GET /jobs/health (no @Returns)', '/jobs/health', 'get', { '200': { description: '' } }],
    ])('%s → responses', (_title, path, verb, responses) => {
      expect(operation(doc, path, verb).responses).toEqual(responses);
    });

    it('documents the 422 envelope as the ValidationFailedResponse component', () => {
      expect(schemasOf(doc).ValidationFailedResponse).toEqual({
        type: 'object',
        properties: {
          error: {
            type: 'object',
            properties: {
              code: { type: 'string', enum: ['VALIDATION_FAILED'] },
              message: { type: 'string' },
              details: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    field: { nullable: true, type: 'string' },
                    code: { type: 'string' },
                    params: { type: 'object', additionalProperties: {} },
                    message: { type: 'string' },
                  },
                  required: ['field', 'code'],
                  additionalProperties: false,
                },
              },
            },
            required: ['code', 'details'],
            additionalProperties: false,
          },
        },
        required: ['error'],
        additionalProperties: false,
      });
    });

    it('expands a query DTO into one parameter per field', () => {
      const parameters = operation(doc, '/jobs', 'get').parameters as Json[];
      expect(parameters.map((parameter) => [parameter.name, parameter.in, parameter.required])).toEqual([
        ['page', 'query', false],
        ['q', 'query', false],
      ]);
    });

    it('serves requests after listen()', async () => {
      const res = await http(app).get('/jobs?page=3').expect(200);
      expect(res.body).toEqual([
        { id: 'p3', company: 'Acme', status: 'applied' },
        { id: 'q', company: 'Acme', status: 'applied' },
      ]);
    });
  });
});

describe('OpenAPI, test flow: compile → createNestApplication → createDocument → init', () => {
  describe('accepts', () => {
    it('documents a PartialDto with no required fields, and serves requests', async () => {
      const moduleRef = await compile(appModule());
      const app = moduleRef.createNestApplication();
      const doc = document(app);
      expect(schemasOf(doc).Nest_UpdateJob).toMatchObject({ additionalProperties: false });
      expect(schemasOf(doc).Nest_UpdateJob.required).toBeUndefined();
      await app.init();
      const res = await http(app).patch('/jobs/1').send({ link: null }).expect(200);
      expect(res.body).toEqual({ keys: ['link'], received: { link: null } });
      await app.close();
    });
  });

  describe('edge cases', () => {
    it('a second app with the same controllers documents each response once, unchanged', async () => {
      const controllers = [jobsController()];
      const first = await startApp(appModule({}, controllers));
      const second = await startApp(appModule({}, controllers));
      for (const app of [first, second]) {
        expect(operation(document(app), '/jobs', 'post').responses).toEqual({
          '201': { description: 'Created', content: json(ref('Nest_Job')) },
          '422': validationFailed,
        });
      }
      await first.close();
      await second.close();
    });

    it('apps created one after the other, each documented before the next: each documents its own status', async () => {
      const controllers = [jobsController()];
      const first = await startApp(appModule({ status: 400 }, controllers));
      expect(Object.keys(operation(document(first), '/jobs', 'post').responses as Json)).toEqual(['201', '400']);
      await first.close();
      const second = await startApp(appModule({}, controllers));
      expect(Object.keys(operation(document(second), '/jobs', 'post').responses as Json)).toEqual(['201', '422']);
      await second.close();
    });

    it('two apps alive at once with different statuses: the documents follow the app created last (the metadata is per class); requests follow each app', async () => {
      const controllers = [jobsController()];
      const first = await startApp(appModule({}, controllers));
      const second = await startApp(appModule({ status: 400 }, controllers));
      for (const app of [first, second]) {
        expect(Object.keys(operation(document(app), '/jobs', 'post').responses as Json)).toEqual(['201', '400']);
      }
      await http(first).post('/jobs').send({}).expect(422);
      await http(second).post('/jobs').send({}).expect(400);
      await first.close();
      await second.close();
    });
  });
});

describe('OpenAPI with a global prefix, URI versioning and options.status', () => {
  let app: INestApplication;
  let doc: OpenAPIObject;

  beforeAll(async () => {
    const moduleRef = await compile(appModule({ status: 400 }, [OpenApi_DocsController]));
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI });
    doc = document(app);
    await app.init();
  });
  afterAll(() => app.close());

  describe('accepts', () => {
    it('documents the prefixed, versioned paths', () => {
      expect(Object.keys(doc.paths)).toEqual([
        '/api/v2/docs/{id}',
        '/api/v2/docs',
        '/api/v2/docs/accepted',
        '/api/v2/docs/mine',
        '/api/v2/docs/explicit',
      ]);
    });

    it('expands a whole @Param() DTO into path parameters', () => {
      expect(operation(doc, '/api/v2/docs/{id}', 'get').parameters).toEqual([
        { name: 'id', required: true, in: 'path', schema: { type: 'string', maxLength: 10, pattern: '^\\d+$' } },
      ]);
    });

    it("documents @Query('filter') typed with a DTO by reference", () => {
      expect(operation(doc, '/api/v2/docs', 'get').parameters).toEqual([
        { name: 'filter', required: true, in: 'query', schema: ref('Nest_ListJobs') },
      ]);
    });

    it.each([
      [
        '@HttpCode(202), @Returns without status',
        '/api/v2/docs/accepted',
        { '202': { description: 'OK', content: json(ref('Nest_Job')) }, '400': validationFailed },
      ],
      [
        "the user's own @ApiResponse(201) and (422)",
        '/api/v2/docs/mine',
        { '201': { description: 'Mine' }, '400': validationFailed, '422': { description: 'My errors' } },
      ],
      [
        '@Returns(Dto, 299), no input',
        '/api/v2/docs/explicit',
        { '299': { description: 'OK', content: json(ref('Nest_Me')) } },
      ],
    ])('%s → responses', (_title, path, responses) => {
      expect(operation(doc, path, 'post').responses).toEqual(responses);
    });

    it('documents options.status (400) instead of 422', () => {
      expect(operation(doc, '/api/v2/docs/{id}', 'get').responses).toEqual({
        '200': { description: 'OK', content: json(ref('Nest_Me')) },
        '400': validationFailed,
      });
    });

    it('validates requests on the prefixed, versioned routes', async () => {
      expect((await http(app).get('/api/v2/docs/123').expect(200)).body).toEqual({ id: '123' });
      expect((await http(app).post('/api/v2/docs/accepted').send(validJob).expect(202)).body).toEqual({
        id: 'a',
        company: 'Acme',
        status: 'applied',
      });
    });
  });

  describe('rejects', () => {
    it.each([
      ['GET /api/v2/docs/abc', () => http(app).get('/api/v2/docs/abc'), [{ field: 'id', code: 'INVALID_FORMAT' }]],
      [
        'POST /api/v2/docs/accepted {}',
        () => http(app).post('/api/v2/docs/accepted').send({}),
        [
          { field: 'company', code: 'REQUIRED' },
          { field: 'contact', code: 'REQUIRED' },
          { field: 'tags', code: 'REQUIRED' },
        ],
      ],
    ])('%s → 400', async (_title, send, details) => {
      const res = await send().expect(400);
      expect(res.body).toEqual({ error: { code: 'VALIDATION_FAILED', details } });
    });

    it('does not answer the unversioned, unprefixed path', async () => {
      await http(app).get('/docs/123').expect(404);
    });
  });
});

describe('OpenAPI with @ApiExtraModels(Dto)', () => {
  describe('accepts', () => {
    it.each(['controller', 'handler'])(
      "on the %s → the app starts: the binder leaves the user's swagger metadata as it is (createOpenApiDocument reports it)",
      async (where) => {
        @Dto(uniqueName('OpenApi_Extra'))
        class OpenApi_Extra {
          @Str({ max: 3 }) a!: string;
        }
        @Controller(uniqueName('extra'))
        class OpenApi_ExtraController {
          @Get()
          @Returns(OpenApi_Extra)
          one() {
            return {};
          }
        }
        if (where === 'controller') ApiExtraModels(String, OpenApi_Extra)(OpenApi_ExtraController);
        else
          ApiExtraModels(OpenApi_Extra)(OpenApi_ExtraController.prototype, 'one', {
            value: methodOf(OpenApi_ExtraController, 'one'),
          });
        const nest = await startApp(appModule({}, [OpenApi_ExtraController]));
        await nest.close();
      },
    );
  });

  describe('edge cases', () => {
    it('a class that is no @Dto stays allowed', async () => {
      class OpenApi_Plain {
        readonly kind = 'plain';
      }
      @ApiExtraModels(OpenApi_Plain)
      @Controller(uniqueName('extra'))
      class OpenApi_PlainController {
        @Get()
        @Returns(null)
        one() {
          return undefined;
        }
      }
      const nest = await startApp(appModule({}, [OpenApi_PlainController]));
      expect(Object.keys(defined(document(nest).components?.schemas))).toContain('OpenApi_Plain');
      await nest.close();
    });
  });
});

describe('documentRoute', () => {
  class OpenApi_Stub {
    readonly kind = 'stub';
  }
  const handle = (): undefined => undefined;
  const route: Route = {
    controller: OpenApi_Stub,
    method: 'handle',
    handler: handle,
    verb: RequestMethod.GET,
    name: 'OpenApi_Stub.handle',
    endpoint: 'GET /stub',
  };
  const stubSwagger = () => {
    const apply = vi.fn();
    const swagger = {
      DECORATORS: { API_RESPONSE: 'stub/apiResponse', API_PARAMETERS: 'stub/apiParameters' },
      ApiResponse: vi.fn(() => apply),
    };
    return { swagger, apply };
  };

  describe('accepts', () => {
    it('applies the @Returns response, then the validation error response', () => {
      const { swagger, apply } = stubSwagger();
      documentRoute(swagger as unknown as Swagger, route, {
        returns: { dto: null, isArray: false },
        validates: true,
        errorStatus: 422,
        run: {},
      });
      expect(swagger.ApiResponse.mock.calls.map(([options]: unknown[]) => options)).toEqual([
        { status: 200, description: 'No content' },
        { status: 422, description: 'Validation failed', standardSchema: expect.anything() },
      ]);
      expect(apply).toHaveBeenCalledTimes(2);
      expect(apply).toHaveBeenCalledWith(OpenApi_Stub.prototype, 'handle', { value: handle });
    });
  });

  describe('edge cases', () => {
    it('with an exceptionFactory: the status with a description, no body (regression: the default envelope was documented)', () => {
      const { swagger } = stubSwagger();
      documentRoute(swagger as unknown as Swagger, route, {
        returns: undefined,
        validates: true,
        errorStatus: 400,
        customErrors: true,
        run: {},
      });
      expect(swagger.ApiResponse.mock.calls.map(([options]: unknown[]) => options)).toEqual([
        {
          status: 400,
          description:
            "Validation failed. The body (and the status, when it sets one) comes from the app's exceptionFactory.",
        },
      ]);
    });

    it('customErrors: false documents the default envelope', () => {
      const { swagger } = stubSwagger();
      documentRoute(swagger as unknown as Swagger, route, {
        returns: undefined,
        validates: true,
        errorStatus: 422,
        customErrors: false,
        run: {},
      });
      expect(swagger.ApiResponse.mock.calls.map(([options]: unknown[]) => options)).toEqual([
        { status: 422, description: 'Validation failed', standardSchema: expect.anything() },
      ]);
    });

    it('applies nothing for a route without @Returns that validates nothing', () => {
      const { swagger, apply } = stubSwagger();
      documentRoute(swagger as unknown as Swagger, route, {
        returns: undefined,
        validates: false,
        errorStatus: 422,
        run: {},
      });
      expect(swagger.ApiResponse).not.toHaveBeenCalled();
      expect(apply).not.toHaveBeenCalled();
    });

    it('skips a status the handler already documents', () => {
      const { swagger, apply } = stubSwagger();
      const handler = (): undefined => undefined;
      Reflect.defineMetadata('stub/apiResponse', { '422': { description: 'mine' } }, handler);
      documentRoute(
        swagger as unknown as Swagger,
        { ...route, handler },
        {
          returns: undefined,
          validates: true,
          errorStatus: 422,
          run: {},
        },
      );
      expect(apply).not.toHaveBeenCalled();
    });

    it("leaves the user's swagger metadata as it is, a @Dto type included", () => {
      const { swagger } = stubSwagger();
      class OpenApi_Meta {
        readonly kind = 'meta';
      }
      const handler = (): undefined => undefined;
      const responses = { '200': { type: [MeResponse] }, '201': { type: MeResponse } };
      const params = [{ in: 'body', type: MeResponse }];
      Reflect.defineMetadata('stub/apiResponse', responses, handler);
      Reflect.defineMetadata('stub/apiParameters', params, handler);
      documentRoute(
        swagger as unknown as Swagger,
        { ...route, controller: OpenApi_Meta, handler },
        { returns: undefined, validates: false, errorStatus: 422, run: {} },
      );
      expect(Reflect.getMetadata('stub/apiResponse', handler)).toBe(responses);
      expect(responses).toStrictEqual({ '200': { type: [MeResponse] }, '201': { type: MeResponse } });
      expect(Reflect.getMetadata('stub/apiParameters', handler)).toBe(params);
      expect(params).toStrictEqual([{ in: 'body', type: MeResponse }]);
    });

    it.each([false, true])(
      "documents @Returns(Dto) by the DTO's response schema, documented as the DTO's (isArray: %s)",
      (isArray) => {
        const { swagger } = stubSwagger();
        documentRoute(
          swagger as unknown as Swagger,
          { ...route, handler: (): undefined => undefined },
          { returns: { dto: MeResponse, isArray }, validates: false, errorStatus: 422, run: {} },
        );
        const [[options]] = swagger.ApiResponse.mock.calls as unknown as [[Json]];
        expect(options).toStrictEqual({
          status: 200,
          description: 'OK',
          standardSchema: schemaOf(MeResponse, 'response'),
          ...(isArray ? { isArray: true } : {}),
        });
        expect(docSourceOf(options.standardSchema)?.dto).toBe(MeResponse);
      },
    );

    it("documents the validation error body as the package's ValidationFailedResponse", () => {
      const { swagger } = stubSwagger();
      documentRoute(swagger as unknown as Swagger, route, {
        returns: undefined,
        validates: true,
        errorStatus: 422,
        run: {},
      });
      const [[options]] = swagger.ApiResponse.mock.calls as unknown as [[Json]];
      expect(docSourceOf(options.standardSchema)?.origin).toBe("the package's ValidationFailedResponse");
    });

    it('writes real @nestjs/swagger metadata on the handler', () => {
      class OpenApi_Real {
        readonly kind = 'real';
      }
      const create = (): undefined => undefined;
      Post()(OpenApi_Real.prototype, 'create', { value: create });
      documentRoute(
        swaggerModule,
        {
          ...route,
          controller: OpenApi_Real,
          method: 'create',
          handler: create,
          verb: RequestMethod.POST,
        },
        { returns: { dto: MeResponse, isArray: true }, validates: false, errorStatus: 422, run: {} },
      );
      expect(Object.keys(Reflect.getMetadata(DECORATORS.API_RESPONSE, create) as Json)).toEqual(['201']);
    });

    it("a new run replaces what an earlier run added, keeps the user's own, and adds each status once per run", () => {
      class OpenApi_Runs {
        readonly kind = 'runs';
      }
      const create = (): undefined => undefined;
      Post()(OpenApi_Runs.prototype, 'create', { value: create });
      ApiResponse({ status: 409, description: 'Mine' })(OpenApi_Runs.prototype, 'create', { value: create });
      const runRoute = {
        ...route,
        controller: OpenApi_Runs,
        method: 'create',
        handler: create,
        verb: RequestMethod.POST,
      };
      const responses = (run: object, errorStatus: number) => ({
        returns: { dto: MeResponse, isArray: false },
        validates: true,
        errorStatus,
        run,
      });
      const documented = () => Reflect.getMetadata(DECORATORS.API_RESPONSE, create) as Json;
      const first = {};
      documentRoute(swaggerModule, runRoute, responses(first, 422));
      documentRoute(swaggerModule, runRoute, responses(first, 422));
      expect(Object.keys(documented())).toEqual(['201', '409', '422']);
      expect(documented()['422'].description).toBe('Validation failed');

      documentRoute(swaggerModule, runRoute, responses({}, 400));
      expect(Object.keys(documented())).toEqual(['201', '400', '409']);
      expect([documented()['201'].description, documented()['409'].description]).toEqual(['Created', 'Mine']);
    });
  });
});

describe('loadSwagger', () => {
  /** What `loadSwagger` makes of an import of `@nestjs/swagger` that fails with `error`. */
  const loadWith = (error: Error): Promise<unknown> =>
    loadSwagger(() => Promise.reject(error)).catch((caught: unknown) => ({ thrown: caught }));

  const notFound = (message: string, code = 'ERR_MODULE_NOT_FOUND') => Object.assign(new Error(message), { code });

  describe('accepts', () => {
    it('returns @nestjs/swagger when it is installed', async () => {
      const swagger = await loadSwagger();
      expect(swagger?.ApiResponse).toBe(ApiResponse);
    });
  });

  describe('rejects', () => {
    it.each<[string, Error]>([
      [
        'a dependency of @nestjs/swagger is missing',
        notFound("Cannot find package 'es-toolkit' imported from /app/node_modules/@nestjs/swagger/dist/index.js"),
      ],
      [
        'the same message without ERR_MODULE_NOT_FOUND',
        new Error("Cannot find package '@nestjs/swagger' imported from /app"),
      ],
      ['@nestjs/swagger itself throws while loading', new TypeError('broken install')],
      [
        'a dependency of @nestjs/swagger is missing, under Jest or webpack (MODULE_NOT_FOUND)',
        notFound(
          "Cannot find module 'swagger-ui-dist' from 'node_modules/@nestjs/swagger/dist/index.js'",
          'MODULE_NOT_FOUND',
        ),
      ],
    ])('%s → the error is thrown', async (_title, error) => {
      expect(await loadWith(error)).toEqual({ thrown: error });
    });

    it('a rejection with null → thrown as it is', async () => {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the case under test: a non-Error rejection
      await expect(loadSwagger(() => Promise.reject(null))).rejects.toBeNull();
    });
  });

  describe('edge cases', () => {
    it.each([
      ["Cannot find package '@nestjs/swagger' imported from /app/dist/nest/openapi.js"],
      ["Cannot find module '@nestjs/swagger' imported from /app/dist/nest/openapi.js"],
    ])('%s (ERR_MODULE_NOT_FOUND) → undefined: not installed', async (message) => {
      expect(await loadWith(notFound(message))).toBeUndefined();
    });

    it.each([
      ['Jest', "Cannot find module '@nestjs/swagger' from 'node_modules/nest-zod-kit/dist/nest/openapi.js'"],
      ['webpack', "Cannot find module '@nestjs/swagger'"],
    ])(
      '%s: MODULE_NOT_FOUND for @nestjs/swagger → undefined: not installed (regression: the module failed to start)',
      async (_runner, message) => {
        expect(await loadWith(notFound(message, 'MODULE_NOT_FOUND'))).toBeUndefined();
        expect(isSwaggerNotFound(notFound(message, 'MODULE_NOT_FOUND'))).toBe(true);
      },
    );
  });
});
