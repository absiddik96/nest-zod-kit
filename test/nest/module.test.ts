import 'reflect-metadata';
import {
  BadRequestException,
  Body,
  type ConfigurableModuleOptionsFactory,
  Controller,
  Get,
  Inject,
  type INestApplication,
  Injectable,
  Module,
  Post,
  type Type,
} from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import * as swaggerModule from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { Dto, Int } from '../../src/core/index.js';
import {
  fieldError,
  NEST_ZOD_OPTIONS,
  NestZodModule,
  type NestZodModuleAsyncOptions,
  type NestZodModuleOptions,
  type ResolvedNestZodOptions,
  Returns,
} from '../../src/nest/index.js';
import { SWAGGER_MODULE } from '../../src/nest/tokens.js';
import {
  compile,
  CreateJobRequest,
  DEFAULT_OPTIONS,
  http,
  JobResponse,
  recordingLogger,
  startApp,
} from './fixtures.js';

const invalidJob = { company: '', contact: 'a@b.co', tags: [] };

@Controller('module')
class Module_JobsController {
  @Post()
  @Returns(JobResponse)
  create(@Body() body: CreateJobRequest) {
    return { id: 'm1', company: body.company, status: body.status, passwordHash: 'secret' };
  }
}

/** A root module that imports `nestZod` next to the test controller. */
function rootWith(nestZod: ReturnType<typeof NestZodModule.forRoot>, imports: Type[] = []): Type {
  @Module({ imports: [nestZod, ...imports], controllers: [Module_JobsController] })
  class Module_RootModule {}
  return Module_RootModule;
}

/** A root module that imports two `NestZodModule`s. */
function rootWithBoth(
  first: ReturnType<typeof NestZodModule.forRoot>,
  second: ReturnType<typeof NestZodModule.forRoot>,
): Type {
  @Module({ imports: [first, second], controllers: [Module_JobsController] })
  class Module_TwiceModule {}
  return Module_TwiceModule;
}

const CONFIG = Symbol('Module_CONFIG');

@Module({ providers: [{ provide: CONFIG, useValue: { status: 400 } }], exports: [CONFIG] })
class Module_ConfigModule {}

@Injectable()
class Module_OptionsFactory implements ConfigurableModuleOptionsFactory<NestZodModuleOptions, 'create'> {
  create(): NestZodModuleOptions {
    return { status: 409, errors: 'all' };
  }
}

@Module({ providers: [Module_OptionsFactory], exports: [Module_OptionsFactory] })
class Module_FactoryModule {}

describe('NestZodModule', () => {
  describe('accepts', () => {
    it.each([
      ['forRoot()', NestZodModule.forRoot(), DEFAULT_OPTIONS],
      ['forRoot({})', NestZodModule.forRoot({}), DEFAULT_OPTIONS],
      [
        'forRoot(every option)',
        NestZodModule.forRoot({
          errors: 'all',
          status: 400,
          maxDepth: 8,
          messages: { locales: ['bn'] },
          onMissingSchema: 'warn',
          onMissingReturns: 'ignore',
        }),
        {
          errors: 'all',
          status: 400,
          maxDepth: 8,
          messages: { locales: ['bn'] },
          onMissingSchema: 'warn',
          onMissingReturns: 'ignore',
        },
      ],
      [
        'forRootAsync(useFactory + inject from an imported module)',
        NestZodModule.forRootAsync({
          imports: [Module_ConfigModule],
          useFactory: (config: { status: number }) => ({ status: config.status }),
          inject: [CONFIG],
        }),
        { ...DEFAULT_OPTIONS, status: 400 },
      ],
      [
        'forRootAsync(async useFactory)',
        NestZodModule.forRootAsync({ useFactory: () => Promise.resolve({ onMissingReturns: 'throw' as const }) }),
        { ...DEFAULT_OPTIONS, onMissingReturns: 'throw' },
      ],
      [
        'forRootAsync(useClass)',
        NestZodModule.forRootAsync({ useClass: Module_OptionsFactory }),
        { ...DEFAULT_OPTIONS, status: 409, errors: 'all' },
      ],
      [
        'forRootAsync(useExisting)',
        NestZodModule.forRootAsync({ imports: [Module_FactoryModule], useExisting: Module_OptionsFactory }),
        { ...DEFAULT_OPTIONS, status: 409, errors: 'all' },
      ],
    ])('%s → resolved options', async (_title, nestZod, expected) => {
      const moduleRef = await compile(rootWith(nestZod));
      expect(moduleRef.get(NEST_ZOD_OPTIONS)).toEqual(expected);
      await moduleRef.close();
    });

    it('registers the pipe, the interceptor and the filter as global enhancers of the app', () => {
      const providers = (Reflect.getMetadata('providers', NestZodModule) ?? []) as { provide?: unknown }[];
      const globals = providers
        .map((provider) => provider.provide)
        .filter((token) => token === APP_PIPE || token === APP_INTERCEPTOR || token === APP_FILTER);
      expect(globals).toStrictEqual([APP_PIPE, APP_INTERCEPTOR, APP_FILTER]);
    });

    it('keeps exceptionFactory in the resolved options', async () => {
      const exceptionFactory = () => new BadRequestException();
      const moduleRef = await compile(rootWith(NestZodModule.forRoot({ exceptionFactory })));
      expect(moduleRef.get(NEST_ZOD_OPTIONS)).toEqual({ ...DEFAULT_OPTIONS, exceptionFactory });
      await moduleRef.close();
    });

    it.each([
      ['forRoot', NestZodModule.forRoot(), 422],
      ['forRootAsync(useFactory)', NestZodModule.forRootAsync({ useFactory: () => ({ status: 400 }) }), 400],
    ])('%s registers the pipe and the filter', async (_title, nestZod, status) => {
      const app = await startApp(rootWith(nestZod));

      const created = await http(app).post('/module').send({ company: ' Acme ', contact: 'a@b.co', tags: [] });
      expect([created.status, created.body]).toEqual([201, { id: 'm1', company: 'Acme', status: 'applied' }]);

      const rejected = await http(app).post('/module').send(invalidJob);
      expect([rejected.status, rejected.body]).toEqual([
        status,
        { error: { code: 'VALIDATION_FAILED', details: [{ field: 'company', code: 'REQUIRED' }] } },
      ]);
      await app.close();
    });
  });

  describe('rejects', () => {
    const TWICE =
      'nest-zod-kit: NestZodModule is imported 2 times in this app (forRoot() / forRootAsync()). ' +
      'Import it once, in the root module: it is global, so every module already gets its pipe, filter and options.';

    @Module({ imports: [NestZodModule.forRoot({ errors: 'all' })] })
    class Module_FeatureWithNestZod {}

    it.each([
      ['forRoot() twice in the root module', rootWithBoth(NestZodModule.forRoot(), NestZodModule.forRoot())],
      [
        'forRoot() and forRootAsync()',
        rootWithBoth(NestZodModule.forRoot(), NestZodModule.forRootAsync({ useFactory: () => ({}) })),
      ],
      [
        'forRoot() in the root module and in a feature module',
        rootWith(NestZodModule.forRoot(), [Module_FeatureWithNestZod]),
      ],
    ])('%s → the app does not start', async (_title, root) => {
      await expect(compile(root)).rejects.toThrow(TWICE);
    });

    it.each<[string, ReturnType<typeof NestZodModule.forRoot>]>([
      ['forRoot({ maxDepth: 0 })', NestZodModule.forRoot({ maxDepth: 0 })],
      [
        'forRootAsync() resolving { maxDepth: 300 }',
        NestZodModule.forRootAsync({ useFactory: () => ({ maxDepth: 300 }) }),
      ],
    ])('%s → the app does not start', async (_title, nestZod) => {
      await expect(compile(rootWith(nestZod))).rejects.toThrow(
        /^nest-zod-kit: NestZodModule options: maxDepth must be a whole number from 1 to 256, got \d+\.$/,
      );
    });

    it('forRootAsync without a provider for an injected token → the app does not start', async () => {
      const root = rootWith(
        NestZodModule.forRootAsync({ useFactory: (config: { status: number }) => config, inject: [CONFIG] }),
      );
      await expect(compile(root)).rejects.toThrow(/can't resolve dependencies/i);
    });

    it.each<[string, object, string]>([
      ['{}', {}, 'errors, status, maxDepth, messages, onMissingSchema, onMissingReturns'],
      ["{ errors: 'first' }", { errors: 'first' }, 'status, maxDepth, messages, onMissingSchema, onMissingReturns'],
      ['every option but status', { ...DEFAULT_OPTIONS, status: undefined }, 'status'],
    ])(
      'NEST_ZOD_OPTIONS overridden with %s → the app does not start (regression: invalid input answered 204)',
      async (_title, value, missing) => {
        const builder = Test.createTestingModule({ imports: [rootWith(NestZodModule.forRoot())] })
          .overrideProvider(NEST_ZOD_OPTIONS)
          .useValue(value)
          .setLogger(recordingLogger());
        await expect(builder.compile()).rejects.toThrow(
          `nest-zod-kit: NEST_ZOD_OPTIONS has no ${missing}: it holds the module's resolved options. ` +
            'To change them in a test, pass them to NestZodModule.forRoot({ … }) instead of overriding ' +
            'NEST_ZOD_OPTIONS with a partial value.',
        );
      },
    );
  });

  describe('edge cases', () => {
    @Controller('feature')
    class Module_FeatureController {
      constructor(@Inject(NEST_ZOD_OPTIONS) readonly options: ResolvedNestZodOptions) {}

      @Post()
      @Returns(JobResponse)
      create(@Body() body: CreateJobRequest) {
        return { id: 'f1', company: body.company, status: body.status };
      }
    }

    @Module({ controllers: [Module_FeatureController] })
    class Module_FeatureModule {}

    it.each([
      ['forRoot()', NestZodModule.forRoot()],
      ['forRoot(options)', NestZodModule.forRoot({ errors: 'all' })],
      ['forRootAsync(useFactory)', NestZodModule.forRootAsync({ useFactory: () => ({}) })],
      [
        'forRootAsync(useFactory + inject)',
        NestZodModule.forRootAsync({
          imports: [Module_ConfigModule],
          useFactory: (config: { status: number }) => ({ errors: config.status === 400 ? 'all' : 'first' }),
          inject: [CONFIG],
        }),
      ],
      ['forRootAsync(useClass)', NestZodModule.forRootAsync({ useClass: Module_OptionsFactory })],
      [
        'forRootAsync(useExisting)',
        NestZodModule.forRootAsync({ imports: [Module_FactoryModule], useExisting: Module_OptionsFactory }),
      ],
    ])('%s is global: a feature module injects NEST_ZOD_OPTIONS and is validated', async (_title, nestZod) => {
      expect(nestZod.global).toBe(true);
      const app = await startApp(rootWith(nestZod, [Module_FeatureModule]));
      const options = app.get<ResolvedNestZodOptions>(NEST_ZOD_OPTIONS);
      expect(app.get(Module_FeatureController).options).toBe(options);
      const created = await http(app).post('/feature').send({ company: 'A', contact: 'a@b.co', tags: [] });
      expect([created.status, created.body]).toEqual([201, { id: 'f1', company: 'A', status: 'applied' }]);
      expect((await http(app).post('/feature').send(invalidJob)).status).toBe(options.status);
      await app.close();
    });

    it.each([
      ['forRoot', NestZodModule.forRoot({ isGlobal: false } as NestZodModuleOptions)],
      [
        'forRootAsync',
        NestZodModule.forRootAsync({ isGlobal: false, useFactory: () => ({}) } as NestZodModuleAsyncOptions),
      ],
    ])('%s from plain JS with isGlobal: false → still global, and the key is ignored', async (_title, nestZod) => {
      expect(nestZod.global).toBe(true);
      const moduleRef = await compile(rootWith(nestZod, [Module_FeatureModule]));
      expect(moduleRef.get(Module_FeatureController).options).toEqual(DEFAULT_OPTIONS);
      await moduleRef.close();
    });

    it('without @nestjs/swagger → starts, validates, and writes no OpenAPI metadata', async () => {
      @Controller('no-swagger')
      class Module_NoSwaggerController {
        @Post()
        @Returns(JobResponse)
        create(@Body() body: CreateJobRequest) {
          return { id: 'n1', company: body.company, status: body.status };
        }
      }
      @Module({ imports: [NestZodModule.forRoot()], controllers: [Module_NoSwaggerController] })
      class Module_NoSwaggerRoot {}
      const moduleRef = await Test.createTestingModule({ imports: [Module_NoSwaggerRoot] })
        .overrideProvider(SWAGGER_MODULE)
        .useValue({ swagger: undefined })
        .setLogger(recordingLogger())
        .compile();
      const app = moduleRef.createNestApplication();
      await app.init();

      const handler: unknown = (Module_NoSwaggerController.prototype as unknown as Record<string, unknown>).create;
      expect(typeof handler).toBe('function');
      expect(Reflect.getMetadata(swaggerModule.DECORATORS.API_RESPONSE, handler as object)).toBeUndefined();
      await http(app).post('/no-swagger').send(invalidJob).expect(422);
      await http(app).post('/no-swagger').send({ company: 'A', contact: 'a@b.co', tags: [] }).expect(201);
      await app.close();
    });

    it('with @nestjs/swagger installed → the module gets it', async () => {
      const moduleRef = await compile(rootWith(NestZodModule.forRoot()));
      const holder = moduleRef.get<symbol, { swagger: unknown }>(SWAGGER_MODULE);
      expect(holder.swagger).toBe(swaggerModule);
      // A plain object: explorers such as @nestjs/graphql's read `instance.constructor` of every provider.
      expect(holder.constructor).toBe(Object);
      await moduleRef.close();
    });
  });

  describe('types', () => {
    it('isGlobal is not an option of forRoot or forRootAsync (a type error)', () => {
      // @ts-expect-error -- the module is always global
      const root = NestZodModule.forRoot({ isGlobal: false });
      // @ts-expect-error -- the module is always global
      const async = NestZodModule.forRootAsync({ isGlobal: false, useFactory: () => ({}) });
      expect([root.global, async.global]).toEqual([true, true]);
    });
  });
});

@Dto('Module_Status')
class Module_Status {
  @Int() status!: number;
}

@Controller('module-status')
class Module_StatusController {
  @Get()
  @Returns(Module_Status)
  get() {
    return { status: fieldError(null, 'X').getStatus() };
  }

  @Get('stream')
  @Returns(Module_Status)
  async *stream() {
    await new Promise((resolve) => setTimeout(resolve, 1));
    yield { status: fieldError(null, 'X').getStatus() };
  }
}

function statusApp(nestZod: ReturnType<typeof NestZodModule.forRoot>): Promise<INestApplication> {
  @Module({ imports: [nestZod], controllers: [Module_StatusController] })
  class Module_StatusRoot {}
  return startApp(Module_StatusRoot);
}

describe('NestZodModule: the status of fieldError()', () => {
  describe('accepts', () => {
    it.each<[string, ReturnType<typeof NestZodModule.forRoot>, number]>([
      ['forRoot()', NestZodModule.forRoot(), 422],
      ['forRoot({ status: 400 })', NestZodModule.forRoot({ status: 400 }), 400],
      ['forRootAsync(useClass)', NestZodModule.forRootAsync({ useClass: Module_OptionsFactory }), 409],
    ])('%s → fieldError() in a request uses status %s', async (_title, nestZod, status) => {
      const app = await statusApp(nestZod);
      const response = await http(app).get('/module-status');
      await app.close();
      expect(response.body).toEqual({ status });
    });
  });

  describe('edge cases', () => {
    it('in a streamed body (code that runs after the handler returned) → still the app’s status', async () => {
      const app = await statusApp(NestZodModule.forRoot({ status: 400 }));
      const response = await http(app).get('/module-status/stream');
      await app.close();
      expect(response.text).toBe('{"status":400}\n');
    });

    it('two apps open → each request takes its own app’s status (not the most recent app’s); outside one, 422', async () => {
      const first = await statusApp(NestZodModule.forRoot({ status: 400 }));
      const second = await statusApp(NestZodModule.forRoot({ status: 409 }));
      const answers = await Promise.all([http(first).get('/module-status'), http(second).get('/module-status')]);
      const outside = fieldError(null, 'X').getStatus();
      await Promise.all([first.close(), second.close()]);
      expect([...answers.map((answer) => answer.body as unknown), outside]).toEqual([
        { status: 400 },
        { status: 409 },
        422,
      ]);
    });

    it('an app whose compile fails after the module was set up → nothing of its status is kept', async () => {
      @Module({
        imports: [NestZodModule.forRoot({ status: 497 })],
        controllers: [Module_StatusController],
        providers: [
          {
            provide: 'Module_Late',
            useFactory: async () => {
              await new Promise((resolve) => setTimeout(resolve, 5));
              throw new Error('late boom');
            },
          },
        ],
      })
      class Module_LateRoot {}
      await expect(compile(Module_LateRoot)).rejects.toThrow('late boom');
      expect(fieldError(null, 'X').getStatus()).toBe(422);
    });

    it('an app open but not handling the request → its status does not leak into code outside a request', async () => {
      const app = await statusApp(NestZodModule.forRoot({ status: 418 }));
      const outside = fieldError(null, 'X').getStatus();
      await app.close();
      expect(outside).toBe(422);
    });
  });
});
