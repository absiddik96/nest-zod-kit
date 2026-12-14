import 'reflect-metadata';
import { Readable } from 'node:stream';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Module,
  Next,
  Post,
  Query,
  Redirect,
  Render,
  Res,
  Sse,
  StreamableFile,
  type Type,
  Version,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { type DiscoveryService, MetadataScanner, RouterModule } from '@nestjs/core';
import { DECORATORS, DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import fc from 'fast-check';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { ArrayOf, Dto, Field, Nested, Optional, schemaOf, z } from '../../src/core/index.js';
import { SchemaBinder } from '../../src/nest/binder.js';
import {
  type BinderReport,
  NEST_ZOD_BINDER,
  NestZodModule,
  Returns,
  type RouteViolation,
} from '../../src/nest/index.js';
import { interceptorsOf, routeArgsOf } from '../../src/nest/nest-internals.js';
import { NonJsonBodyGuard } from '../../src/nest/non-json-guard.js';
import { loadSwagger } from '../../src/nest/openapi.js';
import { type NestZodModuleOptions, resolveOptions } from '../../src/nest/options.js';
import { StreamErrorMapper } from '../../src/nest/stream-errors.js';
import { collectRouteViolations } from '../../src/testing/index.js';
import {
  appModule,
  badController,
  compile,
  createApp,
  CreateJobRequest,
  echoMissingSchema,
  http,
  jobsController,
  MeResponse,
  missingSchemaMessage,
  mixedController,
  proxiedController,
  type RecordingLogger,
  recordingLogger,
  startApp,
  usersController,
} from './fixtures.js';

function handlerOf(controller: Type, method: string): object {
  const handler: unknown = (controller.prototype as Record<string, unknown>)[method];
  if (typeof handler !== 'function') throw new Error(`${method} is not a method`);
  return handler;
}

function apiResponsesOf(controller: Type, method: string): Record<string, unknown> | undefined {
  return Reflect.getMetadata(DECORATORS.API_RESPONSE, handlerOf(controller, method)) as
    Record<string, unknown> | undefined;
}

/** What the binder warned about (Nest's own log lines have another context). */
function binderWarnings(logger: RecordingLogger): string[] {
  return logger.warn.mock.calls.filter(([, context]) => context === 'nest-zod-kit').map(([message]) => String(message));
}

/** The message `compile()` rejects with. */
async function startupError(module: Type, logger: RecordingLogger = recordingLogger()): Promise<string> {
  try {
    await compile(module, logger);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected compile() to fail');
}

const NO_RETURNS =
  'has no @Returns, so its response is not checked and may leak fields. Add @Returns(Dto), @Returns([Dto]) or @Returns(null).';
const NO_SCHEMA = 'has no schema. Type it with a @Dto class or pass { schema }.';
const BAD_CREATE = `POST /bad (BadController.create): @Body() (index 0, typed Object) ${NO_SCHEMA}`;
const BAD_FIND = `GET /bad (BadController.find): @Query('page') (index 0, typed Number) ${NO_SCHEMA}`;

/** Routes whose response Nest sends, and routes that write it themselves. */
@Controller('binder')
class Binder_ResponsesController {
  @Get('plain')
  plain() {
    return { ok: true };
  }

  @Get('raw')
  raw(@Res() response: { json(body: unknown): void }) {
    response.json({ ok: true });
  }

  @Get('next')
  next(@Next() next: () => void) {
    next();
  }

  @Get('passthrough')
  passthrough(@Res({ passthrough: true }) _response: unknown) {
    return { ok: true };
  }

  @Sse('events')
  events() {
    return of({ data: 'x' });
  }

  @Get('returns')
  @Returns(MeResponse)
  returns() {
    return { id: '1' };
  }
}

const missingReturns = (method: string, path: string): RouteViolation => ({
  kind: 'missing-returns',
  handler: `Binder_ResponsesController.${method}`,
  route: `GET /binder/${path}`,
  message: `GET /binder/${path} (Binder_ResponsesController.${method}) ${NO_RETURNS}`,
});

describe('SchemaBinder', () => {
  it('binds and documents during compile(), before createNestApplication(), createDocument() and init()', async () => {
    const JobsController = jobsController();
    const bodyArg = () => routeArgsOf(JobsController, 'create')['3:0'];
    expect(bodyArg()?.schema).toBeUndefined();
    expect(apiResponsesOf(JobsController, 'create')).toBeUndefined();

    const moduleRef = await compile(appModule({}, [JobsController, usersController()]));
    expect(bodyArg()?.schema).toBe(schemaOf(CreateJobRequest));
    expect(Object.keys(apiResponsesOf(JobsController, 'create') ?? {}).sort()).toEqual(['201', '422']);

    const app = moduleRef.createNestApplication();
    const document = SwaggerModule.createDocument(app, new DocumentBuilder().build());
    expect(Object.keys(document.components?.schemas ?? {}).sort()).toEqual([
      'Nest_CreateJob',
      'Nest_Job',
      'Nest_Me',
      'Nest_PatchResult',
      'Nest_Salary',
      'Nest_UpdateJob',
      'ValidationFailedResponse',
    ]);

    await app.init();
    await http(app).post('/jobs').send({ extra: 1 }).expect(422);
    await app.close();
  });

  describe('accepts', () => {
    it('the report is available as NEST_ZOD_BINDER and through collectRouteViolations (a copy)', async () => {
      const logger = recordingLogger();
      const app = await createApp({ controllers: [Binder_ResponsesController], logger, options: {} });
      const report = app.get<BinderReport>(NEST_ZOD_BINDER);

      expect(report.violations).toEqual([
        missingReturns('plain', 'plain'),
        missingReturns('passthrough', 'passthrough'),
      ]);
      expect(collectRouteViolations(app)).toEqual(report.violations);
      expect(collectRouteViolations(app)).not.toBe(report.violations);
      await app.close();
    });

    it.each([
      ['warn', [missingReturns('plain', 'plain'), missingReturns('passthrough', 'passthrough')]],
      ['ignore', []],
    ] as const)('onMissingReturns: %s → starts, reports %j', async (onMissingReturns, violations) => {
      const logger = recordingLogger();
      const app = await createApp({
        controllers: [Binder_ResponsesController],
        logger,
        options: { onMissingReturns },
      });

      expect(collectRouteViolations(app)).toEqual(violations);
      expect(binderWarnings(logger)).toEqual(violations.map((violation) => violation.message));
      await app.close();
    });

    it('onMissingSchema: warn → starts, warns, and a request still fails closed with MissingSchemaError (500)', async () => {
      const logger = recordingLogger();
      const app = await createApp({
        options: { onMissingSchema: 'warn', onMissingReturns: 'ignore' },
        controllers: [badController()],
        providers: echoMissingSchema,
        logger,
      });

      expect(binderWarnings(logger)).toEqual([BAD_CREATE, BAD_FIND]);
      expect(collectRouteViolations(app)).toEqual([
        {
          kind: 'missing-schema',
          handler: 'BadController.create',
          route: 'POST /bad',
          arg: '@Body() (index 0, typed Object)',
          message: BAD_CREATE,
        },
        {
          kind: 'missing-schema',
          handler: 'BadController.find',
          route: 'GET /bad',
          arg: "@Query('page') (index 0, typed Number)",
          message: BAD_FIND,
        },
      ]);

      const body = await http(app).post('/bad').send({ any: 'thing' }).expect(500);
      expect(body.body).toStrictEqual({
        message: missingSchemaMessage('BadController.create', '@Body() (index 0, typed Object)'),
      });
      const query = await http(app).get('/bad?page=1').expect(500);
      expect(query.body).toStrictEqual({
        message: missingSchemaMessage('BadController.find', "@Query('page') (index 0, typed Number)"),
      });
      await app.close();
    });
  });

  describe('rejects', () => {
    it('onMissingSchema: throw (default) → stops the app with one error listing every argument', async () => {
      expect(await startupError(appModule({}, [badController()]))).toBe(
        `nest-zod-kit: 2 route problem(s) found at startup:\n  - ${BAD_CREATE}\n  - ${BAD_FIND}`,
      );
    });

    it('onMissingReturns: throw → stops the app; @Res(), @Next() and @Sse() routes are not reported', async () => {
      expect(await startupError(appModule({ onMissingReturns: 'throw' }, [Binder_ResponsesController]))).toBe(
        'nest-zod-kit: 2 route problem(s) found at startup:\n' +
          `  - GET /binder/plain (Binder_ResponsesController.plain) ${NO_RETURNS}\n` +
          `  - GET /binder/passthrough (Binder_ResponsesController.passthrough) ${NO_RETURNS}`,
      );
    });

    it('onMissingReturns: throw on JobsController → names GET /jobs/health', async () => {
      expect(await startupError(appModule({ onMissingReturns: 'throw' }))).toBe(
        `nest-zod-kit: 1 route problem(s) found at startup:\n  - GET /jobs/health (JobsController.health) ${NO_RETURNS}`,
      );
    });

    it.each([
      [
        'schema: throw, returns: warn',
        { onMissingSchema: 'throw', onMissingReturns: 'warn' },
        [BAD_CREATE, BAD_FIND],
        [missingReturns('plain', 'plain').message, missingReturns('passthrough', 'passthrough').message],
      ],
      [
        'schema: warn, returns: throw',
        { onMissingSchema: 'warn', onMissingReturns: 'throw' },
        [missingReturns('plain', 'plain').message, missingReturns('passthrough', 'passthrough').message],
        [BAD_CREATE, BAD_FIND],
      ],
    ] as const)('%s → only the fatal ones in the error, the others warned', async (_title, options, fatal, warned) => {
      const logger = recordingLogger();
      const message = await startupError(appModule(options, [badController(), Binder_ResponsesController]), logger);

      expect(message).toBe(
        `nest-zod-kit: 2 route problem(s) found at startup:\n${fatal.map((line) => `  - ${line}`).join('\n')}`,
      );
      expect(binderWarnings(logger)).toEqual(warned);
    });
  });

  describe('edge cases', () => {
    it('bind() with a fake discovery and no swagger: lists each controller once, skips non-classes, documents nothing', () => {
      @Controller('binder-fake')
      class Binder_FakeController {
        @Post()
        @Returns(MeResponse)
        create(@Body() _body: CreateJobRequest) {
          return { id: '1' };
        }

        @Get()
        list() {
          return [];
        }
      }
      const discovery = {
        getControllers: () => [
          { metatype: Binder_FakeController },
          { metatype: Binder_FakeController },
          { metatype: null },
          { metatype: undefined },
        ],
      } as unknown as DiscoveryService;
      const binder = new SchemaBinder(resolveOptions({ onMissingReturns: 'warn' }));

      expect(binder.bind(discovery, new MetadataScanner(), undefined)).toBe(binder);
      expect(binder.violations).toEqual([
        {
          kind: 'missing-returns',
          handler: 'Binder_FakeController.list',
          route: 'GET /binder-fake',
          message: `GET /binder-fake (Binder_FakeController.list) ${NO_RETURNS}`,
        },
      ]);
      expect(routeArgsOf(Binder_FakeController, 'create')['3:0']?.schema).toBe(schemaOf(CreateJobRequest));
      expect(apiResponsesOf(Binder_FakeController, 'create')).toBeUndefined();
    });

    it('bind() with swagger → documents @Returns and the validation error', async () => {
      @Controller('binder-docs')
      class Binder_DocsController {
        @Post()
        @Returns(MeResponse)
        create(@Body() _body: CreateJobRequest) {
          return { id: '1' };
        }
      }
      const discovery = { getControllers: () => [{ metatype: Binder_DocsController }] } as unknown as DiscoveryService;
      new SchemaBinder(resolveOptions({ status: 400 })).bind(discovery, new MetadataScanner(), await loadSwagger());

      expect(Object.keys(apiResponsesOf(Binder_DocsController, 'create') ?? {}).sort()).toEqual(['201', '400']);
    });

    it('a controller registered in two modules is reported once', async () => {
      @Controller('binder-twice')
      class Binder_TwiceController {
        @Get()
        list() {
          return [];
        }
      }
      @Module({ controllers: [Binder_TwiceController] })
      class Binder_FirstModule {}
      @Module({ controllers: [Binder_TwiceController] })
      class Binder_SecondModule {}
      @Module({ imports: [NestZodModule.forRoot(), Binder_FirstModule, Binder_SecondModule] })
      class Binder_RootModule {}

      const moduleRef = await compile(Binder_RootModule);
      expect(collectRouteViolations(moduleRef)).toEqual([
        {
          kind: 'missing-returns',
          handler: 'Binder_TwiceController.list',
          route: 'GET /binder-twice',
          message: `GET /binder-twice (Binder_TwiceController.list) ${NO_RETURNS}`,
        },
      ]);
      await moduleRef.close();
    });

    it('two apps in one process with the same controller: the second binds the same schema', async () => {
      const JobsController = jobsController();
      const first = await startApp(appModule({}, [JobsController]));
      const second = await startApp(appModule({}, [JobsController]));

      expect(routeArgsOf(JobsController, 'create')['3:0']?.schema).toBe(schemaOf(CreateJobRequest));
      expect(Object.keys(apiResponsesOf(JobsController, 'create') ?? {}).sort()).toEqual(['201', '422']);
      await http(second).post('/jobs').send({ extra: 1 }).expect(422);
      await Promise.all([first.close(), second.close()]);
    });
  });
});

/** No metadata at all: not a DTO, found only when a schema that nests it is built. */
class Binder_Empty {
  readonly kind = 'empty';
}

@Dto('Binder_BrokenNested')
class Binder_BrokenNested {
  @Nested(() => Binder_Empty) inner!: Binder_Empty;
}

@Dto('Binder_BrokenArray')
class Binder_BrokenArray {
  @ArrayOf(Nested(() => Binder_Empty), { max: 3 }) items!: Binder_Empty[];
}

@Dto('Binder_OpenEnded')
class Binder_OpenEnded {
  @Field(z.record(z.string(), z.string())) labels!: Record<string, string>;
}

@Dto('Binder_DeepOpenEnded')
class Binder_DeepOpenEnded {
  @Optional() @Nested(() => Binder_OpenEnded) inner?: Binder_OpenEnded | null;
}

@Controller('build')
class Binder_BrokenBodyController {
  @Post()
  @Returns(null)
  create(@Body() _body: Binder_BrokenNested) {
    return undefined;
  }
}

@Controller('build')
class Binder_BrokenQueryController {
  @Get()
  @Returns(null)
  list(@Query() _query: Binder_BrokenArray) {
    return undefined;
  }
}

@Controller('build')
class Binder_OpenEndedBodyController {
  @Post()
  @Returns(null)
  create(@Body() _body: Binder_OpenEnded) {
    return undefined;
  }
}

@Controller('build')
class Binder_OpenEndedResponseController {
  @Get()
  @Returns([Binder_DeepOpenEnded])
  list() {
    return [];
  }
}

@Controller('build')
class Binder_BrokenResponseController {
  @Get()
  @Returns(Binder_BrokenNested)
  one() {
    return {};
  }
}

/** One DTO as the body (fine as a request) and as the response (refused: an open-ended field). */
@Controller('build')
class Binder_SameDtoController {
  @Post()
  @Returns(Binder_OpenEnded)
  create(@Body() body: Binder_OpenEnded) {
    return body;
  }
}

describe('SchemaBinder: every DTO is built in full at startup', () => {
  describe('accepts', () => {
    it('a request DTO with an open-ended field (a record) → starts', async () => {
      const moduleRef = await compile(appModule({}, [Binder_OpenEndedBodyController]));
      expect(collectRouteViolations(moduleRef)).toEqual([]);
      await moduleRef.close();
    });
  });

  describe('rejects', () => {
    it.each([
      [
        'a @Body() DTO nesting a class without @Dto',
        Binder_BrokenBodyController,
        'request',
        'Binder_BrokenNested',
        'POST /build (Binder_BrokenBodyController.create)',
      ],
      [
        'a @Query() DTO with an array of a class without @Dto',
        Binder_BrokenQueryController,
        'request',
        'Binder_BrokenArray',
        'GET /build (Binder_BrokenQueryController.list)',
      ],
      [
        'a @Returns DTO nesting a class without @Dto',
        Binder_BrokenResponseController,
        'response',
        'Binder_BrokenNested',
        'GET /build (Binder_BrokenResponseController.one)',
      ],
      [
        'one DTO as @Body() and @Returns, with a field only the response refuses',
        Binder_SameDtoController,
        'response',
        'Binder_OpenEnded',
        'POST /build (Binder_SameDtoController.create)',
      ],
      [
        'a @Returns([Dto]) whose nested DTO has an open-ended field',
        Binder_OpenEndedResponseController,
        'response',
        'Binder_DeepOpenEnded',
        'GET /build (Binder_OpenEndedResponseController.list)',
      ],
    ])('%s → the app does not start, naming the DTO and the route', async (_title, controller, mode, dto, route) => {
      const message = await startupError(appModule({}, [controller]));
      expect(
        message.startsWith(`nest-zod-kit: the ${mode} schema of ${dto} (used by ${route}) cannot be built: `),
      ).toBe(true);
    });

    it('the error keeps the cause', async () => {
      const error: unknown = await compile(appModule({}, [Binder_BrokenBodyController])).catch(
        (caught: unknown) => caught,
      );
      expect((error as Error).cause).toBeInstanceOf(Error);
      const cause = ((error as Error).cause as Error).message;
      expect(cause).toMatch(/^nest-zod-kit: /);
      expect((error as Error).message).toContain(`cannot be built: ${cause.slice('nest-zod-kit: '.length)}`);
      expect((error as Error).message.match(/nest-zod-kit: /g)).toHaveLength(1);
    });
  });
});

@Controller('kinds')
class Binder_ResponseKindsController {
  @Get('generator')
  async *generator() {
    await Promise.resolve();
    yield 'x';
  }

  @Get('readable')
  readable(): Readable {
    return Readable.from(['x']);
  }

  @Get('web-stream')
  webStream(): ReadableStream {
    return new ReadableStream();
  }

  @Get('file')
  file(): StreamableFile {
    return new StreamableFile(Buffer.from('x'));
  }

  @Get('response')
  response(): Response {
    return new Response('x');
  }

  @Get('redirect')
  @Redirect('/elsewhere')
  redirect() {
    return undefined;
  }

  @Get('promise')
  promise(): Promise<string> {
    return Promise.resolve('x');
  }

  @Get('untyped')
  untyped() {
    return 'x';
  }
}

@Controller('texts')
class Binder_TextRoutesController {
  @Get('view')
  @Render('index')
  view() {
    return { title: 'x' };
  }

  @Get('plain')
  @Header('content-type', 'text/plain')
  plain() {
    return 'ok';
  }

  @Get('csv')
  @Header('Content-Type', ' Text/CSV; charset=utf-8')
  csv() {
    return 'a,b';
  }

  @Get('other-header')
  @Header('cache-control', 'no-store')
  otherHeader() {
    return { secret: 'x' };
  }

  @Get('json')
  @Header('content-type', 'application/json; charset=utf-8')
  json() {
    return { secret: 'x' };
  }

  @Get('problem')
  @Header('Content-Type', 'application/problem+json')
  problem() {
    return { secret: 'x' };
  }

  @Get('computed')
  @Header('content-type', () => 'text/plain')
  computed() {
    return { secret: 'x' };
  }

  @Get('empty')
  @Header('content-type', '')
  empty() {
    return { secret: 'x' };
  }

  @Get('text-json')
  @Header('Content-Type', 'text/json')
  textJson() {
    return { secret: 'x' };
  }

  @Get('empty-view')
  @Render('')
  emptyView() {
    return { secret: 'x' };
  }

  @Get('json-last')
  @Header('Content-Type', 'application/json')
  @Header('Content-Type', 'text/plain')
  jsonLast() {
    return { secret: 'x' };
  }

  @Get('text-last')
  @Header('Content-Type', 'text/plain')
  @Header('Content-Type', 'application/json')
  textLast() {
    return 'ok';
  }
}

@Controller('nest-exempt')
class Binder_NestExemptController {
  @Get('raw')
  raw(@Res() response: { end(): void }) {
    response.end();
    return { secret: 'x' };
  }

  @Sse('events')
  events() {
    return of({ data: { secret: 'x' } });
  }
}

/** What the per-request check of each handler of `controller` names, or `undefined` when it has none. */
function guardsOf(controller: Type): Record<string, string | undefined> {
  const prototype = controller.prototype as object;
  const names = Object.getOwnPropertyNames(prototype).filter((name) => name !== 'constructor');
  return Object.fromEntries(
    names.map((name) => {
      const handler = Reflect.get(prototype, name) as object;
      const guard = interceptorsOf(handler).find((entry) => entry instanceof NonJsonBodyGuard);
      return [name, guard?.declared];
    }),
  );
}

/** The handlers of `controller` whose innermost interceptor is the `StreamErrorMapper`. */
function streamMappedOf(controller: Type): string[] {
  const prototype = controller.prototype as object;
  const names = Object.getOwnPropertyNames(prototype).filter((name) => name !== 'constructor');
  return names.filter(
    (name) => interceptorsOf(Reflect.get(prototype, name) as object).at(-1) instanceof StreamErrorMapper,
  );
}

describe('SchemaBinder: routes without a JSON body need no @Returns', () => {
  describe('edge cases', () => {
    it.each(['warn', 'ignore'] as const)(
      "onMissingReturns '%s': every other route without @Returns gets the StreamErrorMapper innermost (regression RECHECK7-A F4)",
      async (onMissingReturns) => {
        @Controller('stream-mapped')
        class Binder_ReturnsController {
          @Get() @Returns(null) none() {
            return undefined;
          }
        }
        const controllers = [Binder_ResponseKindsController, Binder_NestExemptController, Binder_ReturnsController];
        const moduleRef = await compile(appModule({ onMissingReturns }, controllers));
        expect(controllers.map(streamMappedOf)).toStrictEqual([
          ['generator', 'readable', 'webStream', 'promise', 'untyped'],
          [],
          [],
        ]);
        await moduleRef.close();
      },
    );

    it('every route exempted by what it declares gets the per-request check (regression: : StreamableFile was trusted); routes Nest itself never sends as JSON do not', async () => {
      const controllers = [Binder_ResponseKindsController, Binder_TextRoutesController, Binder_NestExemptController];
      const moduleRef = await compile(appModule({}, controllers));
      expect(controllers.map(guardsOf)).toStrictEqual([
        {
          generator: undefined,
          readable: undefined,
          webStream: undefined,
          file: 'return type StreamableFile',
          response: 'return type Response',
          redirect: undefined,
          promise: undefined,
          untyped: undefined,
        },
        {
          view: undefined,
          plain: 'Content-Type text/plain',
          csv: 'Content-Type text/csv',
          otherHeader: undefined,
          json: undefined,
          problem: undefined,
          computed: undefined,
          empty: undefined,
          textJson: undefined,
          emptyView: undefined,
          jsonLast: undefined,
          textLast: 'Content-Type text/plain',
        },
        { raw: undefined, events: undefined },
      ]);
      await moduleRef.close();
    });
  });

  describe('accepts', () => {
    it('StreamableFile and Response return types and @Redirect() are not reported; async generators, Readable and ReadableStream are (regression: exempt)', async () => {
      const moduleRef = await compile(appModule({}, [Binder_ResponseKindsController]));
      expect(collectRouteViolations(moduleRef).map((violation) => violation.handler)).toEqual([
        'Binder_ResponseKindsController.generator',
        'Binder_ResponseKindsController.readable',
        'Binder_ResponseKindsController.webStream',
        'Binder_ResponseKindsController.promise',
        'Binder_ResponseKindsController.untyped',
      ]);
      await moduleRef.close();
    });

    it('@Render(template) and a last @Header(Content-Type) of a type that is not JSON are not reported', async () => {
      const moduleRef = await compile(appModule({ onMissingReturns: 'warn' }, [Binder_TextRoutesController]));
      expect(collectRouteViolations(moduleRef).map((violation) => violation.handler)).toEqual([
        'Binder_TextRoutesController.otherHeader',
        'Binder_TextRoutesController.json',
        'Binder_TextRoutesController.problem',
        'Binder_TextRoutesController.computed',
        'Binder_TextRoutesController.empty',
        'Binder_TextRoutesController.textJson',
        'Binder_TextRoutesController.emptyView',
        'Binder_TextRoutesController.jsonLast',
      ]);
      await moduleRef.close();
    });
  });

  describe('rejects', () => {
    it("a JSON (text/json too), computed or empty Content-Type, another header, @Render('') or a JSON type set last → still reported (regression: text/json, @Render('') and two headers were exempt); with throw, startup stops", async () => {
      const message = await startupError(appModule({ onMissingReturns: 'throw' }, [Binder_TextRoutesController]));
      expect(message.split('\n').slice(1)).toStrictEqual(
        [
          'other-header (Binder_TextRoutesController.otherHeader)',
          'json (Binder_TextRoutesController.json)',
          'problem (Binder_TextRoutesController.problem)',
          'computed (Binder_TextRoutesController.computed)',
          'empty (Binder_TextRoutesController.empty)',
          'text-json (Binder_TextRoutesController.textJson)',
          'empty-view (Binder_TextRoutesController.emptyView)',
          'json-last (Binder_TextRoutesController.jsonLast)',
        ].map(
          (route) =>
            `  - GET /texts/${route} has no @Returns, so its response is not checked and may leak fields. Add @Returns(Dto), @Returns([Dto]) or @Returns(null).`,
        ),
      );
    });
  });
});

@Controller({ path: 'versioned', version: '2' })
class Binder_VersionedController {
  @Get()
  list() {
    return [];
  }

  @Get('multi')
  @Version(['1', '2'])
  multi() {
    return [];
  }

  @Get('neutral')
  @Version(VERSION_NEUTRAL)
  neutral() {
    return [];
  }
}

@Controller('plain')
class Binder_PlainController {
  @Get()
  list() {
    return [];
  }
}

@Module({ controllers: [Binder_VersionedController] })
class Binder_AdminModule {}

@Module({ controllers: [Binder_PlainController] })
class Binder_PlainModule {}

describe('SchemaBinder: the documented validation response', () => {
  /** The 422 response of `POST /jobs` in the OpenAPI document of an app with `options`. */
  async function documentedValidationError(options: NestZodModuleOptions): Promise<unknown> {
    const moduleRef = await compile(appModule(options, [jobsController()]));
    const app = moduleRef.createNestApplication();
    const document = SwaggerModule.createDocument(app, new DocumentBuilder().build());
    await app.close();
    return document.paths['/jobs']?.post?.responses['422'];
  }

  describe('accepts', () => {
    it('without exceptionFactory → the default ValidationFailedResponse body', async () => {
      expect(await documentedValidationError({})).toStrictEqual({
        description: 'Validation failed',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/ValidationFailedResponse' } } },
      });
    });
  });

  describe('edge cases', () => {
    it('with exceptionFactory → the status with a description only (the body is the app’s own)', async () => {
      expect(await documentedValidationError({ exceptionFactory: () => new BadRequestException() })).toStrictEqual({
        description:
          "Validation failed. The body (and the status, when it sets one) comes from the app's exceptionFactory.",
      });
    });
  });
});

describe('SchemaBinder: the paths in reports', () => {
  describe('accepts', () => {
    it('with the RouterModule path and the version; a module without a RouterModule path keeps its own', async () => {
      @Module({
        imports: [
          NestZodModule.forRoot(),
          Binder_AdminModule,
          Binder_PlainModule,
          RouterModule.register([{ path: 'admin', module: Binder_AdminModule }]),
        ],
      })
      class Binder_RoutedRoot {}
      const moduleRef = await compile(Binder_RoutedRoot);
      expect(collectRouteViolations(moduleRef).map((violation) => violation.route)).toEqual([
        'GET /admin/versioned (version 2)',
        'GET /admin/versioned/multi (versions 1, 2)',
        'GET /admin/versioned/neutral (version neutral)',
        'GET /plain',
      ]);
      await moduleRef.close();
    });
  });
});

describe('SchemaBinder: controllers whose argument metadata Nest reads on another class', () => {
  const hosts = [
    ['a class decorator returning a Proxy', proxiedController, 'proxied', 'Hosted_Routes'],
    ['a mixin that copied methods and constructor', mixedController, 'mixed', 'Mixed_Controller'],
  ] as const;

  describe('rejects', () => {
    it.each(hosts)(
      '%s: unvalidated @Body() / @Query() → the app does not start',
      async (_title, controller, path, name) => {
        expect(await startupError(appModule({}, [controller()]))).toBe(
          'nest-zod-kit: 2 route problem(s) found at startup:\n' +
            `  - POST /${path}/raw (${name}.raw): @Body() (index 0, typed Object) ${NO_SCHEMA}\n` +
            `  - GET /${path}/query (${name}.query): @Query() (index 0, typed Object) ${NO_SCHEMA}`,
        );
      },
    );

    it.each(hosts)(
      "%s, onMissingSchema: 'warn' → the raw body never reaches the handler (500)",
      async (_title, controller, path, name) => {
        const app = await createApp({
          options: { onMissingSchema: 'warn' },
          controllers: [controller()],
          providers: echoMissingSchema,
        });
        const raw = await http(app).post(`/${path}/raw`).send({ admin: true }).expect(500);
        const query = await http(app).get(`/${path}/query?admin=1`).expect(500);
        expect([raw.body, query.body]).toStrictEqual([
          { message: missingSchemaMessage(`${name}.raw`, '@Body() (index 0, typed Object)') },
          { message: missingSchemaMessage(`${name}.query`, '@Query() (index 0, typed Object)') },
        ]);
        await app.close();
      },
    );
  });

  describe('accepts', () => {
    it.each(hosts)(
      '%s: a @Dto body is validated, its schema bound where Nest reads it',
      async (_title, controller, path) => {
        const Hosted = controller(true);
        const app = await createApp({ controllers: [Hosted] });
        const invalid = await http(app).post(`/${path}/dto`).send({ company: '', extra: 1 }).expect(422);
        const valid = await http(app).post(`/${path}/dto`).send({ company: ' Acme ', contact: 'a@b.co', tags: [] });
        expect({
          invalid: invalid.body as unknown,
          valid: [valid.status, valid.body as unknown],
          schema: routeArgsOf(Hosted, 'dto')['3:0']?.schema,
        }).toStrictEqual({
          invalid: {
            error: {
              code: 'VALIDATION_FAILED',
              details: [
                { field: 'company', code: 'REQUIRED' },
                { field: 'contact', code: 'REQUIRED' },
                { field: 'tags', code: 'REQUIRED' },
                { field: 'extra', code: 'UNKNOWN_FIELD' },
              ],
            },
          },
          valid: [200, { id: 'Acme' }],
          schema: schemaOf(CreateJobRequest),
        });
        await app.close();
      },
    );

    // @nestjs/swagger reads parameter types on the instance's own prototype chain, so it does
    // not document the arguments of a mixin's copied methods at all (with or without this package).
    it('a Proxy-wrapped controller: the @Dto body is documented by reference', async () => {
      const app = await createApp({ controllers: [proxiedController(true)] });
      const document = SwaggerModule.createDocument(app, new DocumentBuilder().build());
      expect(document.paths['/proxied/dto']?.post?.requestBody).toStrictEqual({
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Nest_CreateJob' } } },
      });
      await app.close();
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Property: the Content-Type rule agrees with what Express sends. A route is reported at startup
// iff what it sends is JSON; otherwise, under 'throw', an object it returns is refused per request.
// ---------------------------------------------------------------------------------------------

const HEADER_NAMES = ['Content-Type', 'content-type', 'CONTENT-TYPE', 'Content-type', 'X-Other'];
const HEADER_VALUES = [
  'text/csv',
  'application/json',
  'TEXT/PLAIN; charset=utf-8',
  'application/problem+json',
  '',
  ' ',
  'application/x-ndjson',
  'text/json',
  'text/html',
  'application/octet-stream',
  ';charset=utf-8',
  'Application/JSON ',
  'application/vnd.api+json; ext=x',
  'text/csv; header=present; foo="a;b"',
  'image/svg+xml',
  'application/jsonl',
];

describe('SchemaBinder: the Content-Type rule (property)', () => {
  it('reported at startup iff Express sends JSON; otherwise an object answers 500 under throw', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ name: fc.constantFrom(...HEADER_NAMES), value: fc.constantFrom(...HEADER_VALUES) }), {
          minLength: 1,
          maxLength: 4,
        }),
        async (headers) => {
          @Controller('headers')
          class Binder_HeadersController {
            @Get()
            read() {
              return { secret: 'x' };
            }
          }
          const descriptor = Object.getOwnPropertyDescriptor(Binder_HeadersController.prototype, 'read');
          if (!descriptor) throw new Error('no method');
          // Decorators listed top-down apply bottom-up.
          for (const { name, value } of [...headers].reverse()) {
            Header(name, value)(Binder_HeadersController.prototype, 'read', descriptor);
          }
          const logger = recordingLogger();
          const app = await createApp({
            controllers: [Binder_HeadersController],
            options: { onMissingReturns: 'warn' },
            logger,
          });
          const throwing = await createApp({
            controllers: [Binder_HeadersController],
            options: { onMissingReturns: 'throw' },
            logger,
          }).catch(() => undefined);
          try {
            const reported = collectRouteViolations(app).some((violation) => violation.kind === 'missing-returns');
            const sent = (await http(app).get('/headers')).headers['content-type'] ?? '';
            const sentType = sent.replace(/;.*$/s, '').trim().toLowerCase();
            const isJson = sentType === '' || sentType.includes('json');
            const refused = throwing ? (await http(throwing).get('/headers')).status === 500 : undefined;
            expect({ headers, reported, refused }).toStrictEqual({
              headers,
              reported: isJson,
              refused: isJson ? undefined : true,
            });
          } finally {
            await app.close();
            await throwing?.close();
          }
        },
      ),
      { numRuns: Number(process.env.PBT_RUNS ?? 20) },
    );
  }, 60_000);
});
