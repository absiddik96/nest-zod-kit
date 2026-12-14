import 'reflect-metadata';
import {
  type ArgumentsHost,
  Body,
  type CallHandler,
  Catch,
  Controller,
  createParamDecorator,
  Delete,
  type ExceptionFilter,
  type ExecutionContext,
  Get,
  type INestApplication,
  type LoggerService,
  Module,
  Param,
  Patch,
  Post,
  type Provider,
  Query,
  Res,
  type Type,
} from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Observable } from 'rxjs';
import request from 'supertest';
import { type Mock, vi } from 'vitest';
import { ArrayOf, Check, Default, Dto, Field, Nested, Optional, PartialDto, Str, z } from '../../src/core/index.js';
import {
  type DtoValidationHttpException,
  MissingSchemaError,
  NestZodModule,
  type NestZodModuleOptions,
  type ResolvedNestZodOptions,
  Returns,
} from '../../src/nest/index.js';

// ---------------------------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------------------------

/** What `NestZodModule.forRoot()` (no options) resolves to. */
export const DEFAULT_OPTIONS: ResolvedNestZodOptions = {
  errors: 'first',
  status: 422,
  maxDepth: 32,
  messages: false,
  onMissingSchema: 'throw',
  onMissingReturns: 'warn',
};

// ---------------------------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------------------------

/** The advice every `MissingSchemaError` message ends with. */
export const MISSING_SCHEMA_ADVICE =
  "Type it with a class that has @Dto('Name') (an interface, 'any' or a primitive is not enough), " +
  "or pass { schema } to the decorator. Path params by name (@Param('id')) need neither.";

/** The message of a `MissingSchemaError` for `arg` of `handler`. */
export function missingSchemaMessage(handler: string, arg: string): string {
  return `nest-zod-kit: ${handler} has ${arg} without a schema, so it cannot be validated. ${MISSING_SCHEMA_ADVICE}`;
}

/** What a `DtoValidationHttpException` carries (its message aside). */
export function exceptionShape(error: unknown) {
  const exception = error as DtoValidationHttpException;
  return {
    name: exception.name,
    dto: exception.dto,
    details: exception.details,
    status: exception.getStatus(),
    response: exception.getResponse(),
  };
}

/** An ExecutionContext of the given transport, for `handler` of `cls`. */
export function contextOf(type: string, cls: object, handler: object): ExecutionContext {
  return { getType: () => type, getClass: () => cls, getHandler: () => handler } as unknown as ExecutionContext;
}

/** A CallHandler whose `handle()` gives `source`. */
export const handle = (source: Observable<unknown>): CallHandler => ({ handle: () => source });

/** The method `name` of `cls` as a function object (route metadata is stored on it). */
export function methodOf(cls: { readonly prototype: unknown }, name: string): object {
  return Reflect.get(cls.prototype as object, name) as object;
}

// ---------------------------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------------------------

@Dto('Nest_Salary')
@Check((salary: Nest_Salary) => salary.max >= salary.min, { error: 'SALARY_RANGE', path: ['max'] })
export class Nest_Salary {
  @Field(z.int().nonnegative()) min!: number;
  @Field(z.int().nonnegative()) max!: number;
}

@Dto('Nest_CreateJob')
export class CreateJobRequest {
  @Str({ min: 1, max: 50 }) company!: string;
  @Field(z.email()) contact!: string;
  @Optional() @Str({ max: 200 }) link?: string | null;
  @Default('applied') @Str({ max: 20 }) status!: string;
  @Optional() @Nested(() => Nest_Salary) salary?: Nest_Salary | null;
  @ArrayOf(Str({ min: 1, max: 10 }), { max: 3 }) tags!: string[];
  /** Fails twice for `'ab'` (too short and not digits), for `errors: 'all'`. */
  @Optional() @Field(z.string().min(5).regex(/^\d+$/)) code?: string | null;
}

@Dto('Nest_UpdateJob')
export class UpdateJobRequest extends PartialDto(CreateJobRequest) {}

@Dto('Nest_ListJobs')
export class ListJobsQuery {
  @Default(1) @Field(z.coerce.number().int().min(1)) page!: number;
  @Optional() @Str({ max: 20 }) q?: string | null;
}

@Dto('Nest_IdParams')
export class IdParams {
  @Field(z.string().regex(/^\d+$/).max(10)) id!: string;
}

@Dto('Nest_Job')
export class JobResponse {
  @Str({ max: 50 }) id!: string;
  @Str({ max: 50 }) company!: string;
  @Str({ max: 20 }) status!: string;
  @Optional() @Str({ max: 200 }) link?: string | null;
  @Optional() @Nested(() => Nest_Salary) salary?: Nest_Salary | null;
}

@Dto('Nest_PatchResult')
export class PatchResult {
  @ArrayOf(Str({ max: 20 }), { max: 20 }) keys!: string[];
  @Nested(() => UpdateJobRequest) received!: UpdateJobRequest;
}

@Dto('Nest_Me')
export class MeResponse {
  @Str({ max: 20 }) id!: string;
}

/** A class that looks like a DTO but has no `@Dto`: the pipe and binder must not trust it. */
export class NotADto {
  name!: string;
}

/** A valid `CreateJobRequest` body. */
export const validJob = { company: ' Acme ', contact: 'a@b.co', tags: ['x'] } as const;

// ---------------------------------------------------------------------------------------------
// Controllers
// ---------------------------------------------------------------------------------------------

interface User {
  id: string;
}

/** A custom param decorator: its value must reach the handler untouched. */
export const CurrentUser = createParamDecorator((_data: unknown): User => ({ id: 'u1' }));

/** What a repository returns: more than any response DTO declares. */
export const stored = (id: string) => ({ id, company: 'Acme', status: 'applied', passwordHash: 'secret', __v: 3 });

/**
 * A fresh `JobsController` class. The binder writes route metadata onto the controller classes
 * of each app, so every app (and every test that inspects that metadata) gets its own class:
 * the tests do not depend on their order.
 */
export function jobsController() {
  @Controller('jobs')
  class JobsController {
    @Post()
    @Returns(JobResponse)
    create(@Body() body: CreateJobRequest, @CurrentUser() user: User) {
      return { ...stored('j1'), company: body.company, status: body.status, link: body.link, owner: user.id };
    }

    @Get()
    @Returns([JobResponse])
    list(@Query() query: ListJobsQuery) {
      return [stored(`p${String(query.page)}`), stored(`q${query.q ?? ''}`)];
    }

    @Get('health')
    health() {
      return { ok: true };
    }

    @Get('raw')
    raw(@Res() res: { json(body: unknown): void }) {
      res.json({ raw: true });
    }

    @Post('schema')
    @Returns(MeResponse, 200)
    withSchema(@Body({ schema: z.strictObject({ n: z.int() }) }) body: { n: number }) {
      return { id: String(body.n) };
    }

    @Get(':id')
    @Returns(JobResponse)
    get(@Param('id') id: string) {
      // `bad` returns a value without `company`: a server bug the interceptor must catch.
      return id === 'bad' ? { id, status: 'applied' } : stored(id);
    }

    @Patch(':id')
    @Returns(PatchResult)
    update(@Param('id') _id: string, @Body() body: UpdateJobRequest) {
      return { keys: Object.keys(body), received: body };
    }

    @Delete(':id')
    @Returns(null)
    remove(@Param('id') id: string) {
      return { deleted: id };
    }
  }
  return JobsController;
}

/** A fresh `UsersController` class (see `jobsController`). */
export function usersController() {
  @Controller('users')
  class UsersController {
    @Get('me')
    @Returns(MeResponse)
    me(@CurrentUser() user: User) {
      return { id: user.id, passwordHash: 'x' };
    }
  }
  return UsersController;
}

/**
 * A fresh `BadController` class (see `jobsController`): arguments without a schema, so the app
 * must not start (or, with `warn`, must fail closed).
 */
export function badController() {
  @Controller('bad')
  class BadController {
    @Post()
    @Returns(MeResponse)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the case under test
    create(@Body() body: any) {
      return { id: String(body) };
    }

    @Get()
    @Returns(MeResponse)
    find(@Query('page') page: number) {
      return { id: String(page) };
    }
  }
  return BadController;
}

/** A class decorator that hands Nest a `Proxy` of the class, as some tracing and DI libraries do. */
export function ProxyClass() {
  return <T extends object>(target: T): T => new Proxy(target, {});
}

/**
 * A new class named `name` with every method of `source` copied onto its prototype, `constructor`
 * included, as a mixin helper does: its parameter decorators' metadata stays on `source`.
 */
export function copyMethods(source: Type, name: string): Type {
  const copy = {
    [name]: class {
      readonly copied = true;
    },
  }[name] as Type;
  for (const key of Object.getOwnPropertyNames(source.prototype)) {
    const descriptor = Object.getOwnPropertyDescriptor(source.prototype, key);
    if (descriptor) Object.defineProperty(copy.prototype, key, descriptor);
  }
  return copy;
}

/**
 * Routes with one unvalidated argument each (`raw`, `query`) and one DTO argument (`dto`), on a
 * controller Nest reads its argument metadata elsewhere than on the class it registers.
 */
function hostedRoutes() {
  class Hosted_Routes {
    @Post('raw')
    @Returns(MeResponse)
    raw(@Body() body: Record<string, unknown>) {
      return { id: JSON.stringify(body) };
    }

    @Get('query')
    @Returns(MeResponse)
    query(@Query() query: Record<string, string>) {
      return { id: JSON.stringify(query) };
    }

    @Post('dto')
    @Returns(MeResponse, 200)
    dto(@Body() body: CreateJobRequest) {
      return { id: body.company };
    }
  }
  return Hosted_Routes;
}

/** A fresh controller (`/proxied`) a class decorator wrapped in a `Proxy`; `dtoOnly` drops the unvalidated routes. */
export function proxiedController(dtoOnly = false): Type {
  const Routes = hostedRoutes();
  if (dtoOnly) for (const method of ['raw', 'query']) Reflect.deleteProperty(Routes.prototype, method);
  const Proxied = ProxyClass()(Routes);
  Controller('proxied')(Proxied);
  return Proxied;
}

/** A fresh controller (`/mixed`) built by copying the methods of a routes class, `constructor` included. */
export function mixedController(dtoOnly = false): Type {
  const Routes = hostedRoutes();
  if (dtoOnly) for (const method of ['raw', 'query']) Reflect.deleteProperty(Routes.prototype, method);
  const Mixed = copyMethods(Routes, 'Mixed_Controller');
  Controller('mixed')(Mixed);
  return Mixed;
}

/** Answers a `MissingSchemaError` with its message, so a test can read it. */
@Catch(MissingSchemaError)
export class MissingSchemaEcho implements ExceptionFilter {
  catch(error: MissingSchemaError, host: ArgumentsHost) {
    host
      .switchToHttp()
      .getResponse<{ status(code: number): { json(body: unknown): void } }>()
      .status(500)
      .json({ message: error.message });
  }
}

export const echoMissingSchema: Provider[] = [{ provide: APP_FILTER, useClass: MissingSchemaEcho }];

// ---------------------------------------------------------------------------------------------
// Apps
// ---------------------------------------------------------------------------------------------

type LogMethod = Mock<(message: unknown, ...rest: unknown[]) => void>;

/** A Nest logger that records instead of printing. */
export interface RecordingLogger extends LoggerService {
  readonly log: LogMethod;
  readonly error: LogMethod;
  readonly warn: LogMethod;
  readonly debug: LogMethod;
  readonly verbose: LogMethod;
  readonly fatal: LogMethod;
}

export function recordingLogger(): RecordingLogger {
  return { log: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(), verbose: vi.fn(), fatal: vi.fn() };
}

/** The messages a recording logger got at one level, without Nest's context argument. */
export function messages(method: LogMethod): string[] {
  return method.mock.calls.map(([message]) => String(message));
}

/** A root module that imports `NestZodModule.forRoot(options)`; by default with fresh jobs and users controllers. */
export function appModule(
  options: NestZodModuleOptions = {},
  controllers: Type[] = [jobsController(), usersController()],
  providers: Provider[] = [],
): Type {
  @Module({ imports: [NestZodModule.forRoot(options)], controllers, providers })
  class AppModule {}
  return AppModule;
}

/** Compiles `module` with a recording logger (so nothing is printed). */
export function compile(module: Type, logger: RecordingLogger = recordingLogger()): Promise<TestingModule> {
  return Test.createTestingModule({ imports: [module] })
    .setLogger(logger)
    .compile();
}

/**
 * Compiles `module` and starts it as an HTTP app (not listening; supertest binds a port).
 * `configure` runs before `init()`, e.g. `app.useGlobalInterceptors()`.
 */
export async function startApp(
  module: Type,
  logger: RecordingLogger = recordingLogger(),
  configure?: (app: INestApplication) => void,
): Promise<INestApplication> {
  const moduleRef = await compile(module, logger);
  const app = moduleRef.createNestApplication();
  configure?.(app);
  await app.init();
  return app;
}

/** Options for `createApp`. */
export interface AppSetup {
  readonly options?: NestZodModuleOptions;
  readonly controllers?: Type[];
  readonly providers?: Provider[];
  readonly logger?: RecordingLogger;
}

/** An HTTP app with `NestZodModule.forRoot(options)` and the given controllers. */
export function createApp(setup: AppSetup = {}): Promise<INestApplication> {
  return startApp(appModule(setup.options, setup.controllers, setup.providers), setup.logger);
}

/** A supertest agent for `app`. */
export function http(app: INestApplication) {
  return request(app.getHttpServer());
}
