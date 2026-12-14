import 'reflect-metadata';
import {
  type ArgumentsHost,
  BadRequestException,
  type CallHandler,
  type CanActivate,
  Catch,
  Controller,
  type ExceptionFilter,
  type ExecutionContext,
  Get,
  Header,
  HttpException,
  type INestApplication,
  Injectable,
  type NestInterceptor,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { pipeline, Readable, Transform } from 'node:stream';
import { lastValueFrom, map, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { Dto, DtoValidationError, type IssueDetail, parseDto, Str } from '../../src/core/index.js';
import { DtoValidationHttpException, fieldError, type NestZodModuleOptions, Returns } from '../../src/nest/index.js';
import { resolveOptions } from '../../src/nest/options.js';
import { awaitsFactory } from '../../src/nest/exception-factory.js';
import { currentRequest, type RequestContext } from '../../src/nest/request-scope.js';
import { ValidationInterceptor } from '../../src/nest/validation-interceptor.js';
import { appModule, contextOf, handle, http, jobsController, methodOf, startApp } from './fixtures.js';

const REQUIRED: readonly IssueDetail[] = [{ field: 'company', code: 'REQUIRED' }];

/** The project's own exception, as an `exceptionFactory` builds it. */
class Interceptor_ApiError extends HttpException {
  constructor(readonly details: readonly IssueDetail[]) {
    super({ kind: 'api', details }, 400);
  }
}

/** The project's own filter for its exception: it wraps the body in an envelope. */
@Catch(Interceptor_ApiError)
class Interceptor_ApiErrorFilter implements ExceptionFilter<Interceptor_ApiError> {
  catch(exception: Interceptor_ApiError, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<{ status: (code: number) => { json: (body: unknown) => void } }>();
    response.status(exception.getStatus()).json({ success: false, envelope: true, details: exception.details });
  }
}

/** An application's own exception with a fixed status, as the docs show it. */
class Interceptor_EmailTaken extends DtoValidationHttpException {
  constructor() {
    super([{ field: 'email', code: 'EMAIL_TAKEN' }], undefined, 409);
  }
}

@Dto('Interceptor_Lookup')
class Interceptor_Lookup {
  @Str({ max: 20 }) email!: string;
}

/** Parses the query in a guard: no interceptor runs around a guard. */
@Injectable()
class Interceptor_ParsingGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    parseDto(Interceptor_Lookup, context.switchToHttp().getRequest<{ query: unknown }>().query);
    return true;
  }
}

/** Validation errors found by the handler (a service) instead of the pipe. */
@Controller('interceptor')
class Interceptor_Controller {
  @Post('field-error')
  @Returns(null)
  fieldError() {
    throw fieldError('email', 'EMAIL_TAKEN');
  }

  @Post('parse')
  @Returns(null)
  parse() {
    return parseDto(Interceptor_Lookup, { email: 1 });
  }

  @Post('explicit')
  @Returns(null)
  explicit() {
    throw new DtoValidationHttpException([{ field: 'email', code: 'EMAIL_TAKEN' }], undefined, 409);
  }

  @Post('subclass')
  @Returns(null)
  subclass() {
    throw new Interceptor_EmailTaken();
  }

  @Post('other')
  @Returns(null)
  other() {
    throw new BadRequestException('not ours');
  }

  @Get('gen-field')
  @Returns(Interceptor_Lookup)
  async *genField() {
    await Promise.resolve();
    throw fieldError('g', 'GEN_BAD');
    yield { email: 'never' };
  }

  @Get('gen-parse')
  @Returns(Interceptor_Lookup)
  async *genParse() {
    await Promise.resolve();
    yield parseDto(Interceptor_Lookup, { email: 1 });
  }

  @Get('gen-later')
  @Returns(Interceptor_Lookup)
  async *genLater() {
    await Promise.resolve();
    yield { email: 'a@x.io' };
    throw fieldError('g', 'GEN_BAD');
  }

  @Get('readable')
  @Returns(Interceptor_Lookup)
  readable() {
    return Readable.from(
      (async function* () {
        await Promise.resolve();
        throw fieldError('r', 'READABLE_BAD');
        yield { email: 'never' };
      })(),
    );
  }

  @Get('web-stream')
  @Returns(Interceptor_Lookup)
  webStream() {
    return new ReadableStream({
      pull() {
        throw fieldError('w', 'WEB_BAD');
      },
    });
  }

  @Get('csv')
  @Header('Content-Type', 'text/csv')
  async *csv() {
    await Promise.resolve();
    throw fieldError('c', 'CSV_BAD');
    yield 'never\n';
  }

  @Get('gen-other')
  @Returns(Interceptor_Lookup)
  async *genOther() {
    await Promise.resolve();
    throw new BadRequestException('not ours');
    yield { email: 'never' };
  }

  @Get('guarded')
  @UseGuards(Interceptor_ParsingGuard)
  @Returns(null)
  guarded(@Query() _query: Interceptor_Lookup) {
    return undefined;
  }
}

/** A `{ data }` envelope, as a project adds it with `app.useGlobalInterceptors()`: inside the module's. */
class Interceptor_Envelope implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler) {
    return next.handle().pipe(map((data: unknown) => ({ data })));
  }
}

/** Pipes the stream the handler returned into a Transform that writes text (as `csv-stringify` does). */
class Interceptor_Piping implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler) {
    const toText = new Transform({
      writableObjectMode: true,
      transform(chunk: unknown, _encoding, done) {
        done(null, typeof chunk === 'string' ? chunk : `${JSON.stringify(chunk)}\n`);
      },
    });
    return next
      .handle()
      .pipe(map((value: unknown) => pipeline(Readable.from(value as AsyncIterable<unknown>), toText, () => undefined)));
  }
}

/** The same routes, each with a piping interceptor of its own (a method-level one, inside the module's). */
@Controller('interceptor-piped')
@UseInterceptors(Interceptor_Piping)
class Interceptor_PipedController {
  @Get('gen-field')
  @Returns(Interceptor_Lookup)
  async *genField() {
    await Promise.resolve();
    throw fieldError('g', 'GEN_BAD');
    yield { email: 'never' };
  }

  @Get('csv')
  @Header('Content-Type', 'text/csv')
  async *csv() {
    await Promise.resolve();
    throw fieldError('c', 'CSV_BAD');
    yield 'never\n';
  }
}

/** Streams from routes without `@Returns` (allowed under `onMissingReturns: 'warn'` or `'ignore'`). */
@Controller('no-returns')
class Interceptor_NoReturnsController {
  @Get('gen-field')
  async *genField() {
    await Promise.resolve();
    throw fieldError('g', 'GEN_BAD');
    yield { email: 'never' };
  }

  @Get('readable')
  readable() {
    return Readable.from(
      (async function* () {
        await Promise.resolve();
        throw fieldError('r', 'READABLE_BAD');
        yield { email: 'never' };
      })(),
    );
  }

  @Get('web-stream')
  webStream() {
    return new ReadableStream({
      pull() {
        throw fieldError('w', 'WEB_BAD');
      },
    });
  }

  @Get('csv')
  @Header('Content-Type', 'text/csv')
  async *csv() {
    await Promise.resolve();
    throw fieldError('c', 'CSV_BAD');
    yield 'never\n';
  }
}

const apiFactory = (details: readonly IssueDetail[]) => new Interceptor_ApiError(details);
const withApiFilter = [{ provide: APP_FILTER, useClass: Interceptor_ApiErrorFilter }];

function appWith(
  options: NestZodModuleOptions,
  providers = withApiFilter,
  configure?: (app: INestApplication) => void,
) {
  const controllers = [jobsController(), Interceptor_Controller, Interceptor_PipedController];
  return startApp(appModule(options, controllers, providers), undefined, configure);
}

/** [status, body] of each request. */
async function answers(requests: readonly PromiseLike<{ status: number; body: unknown }>[]): Promise<unknown[]> {
  return (await Promise.all(requests)).map((res) => [res.status, res.body]);
}

describe('ValidationInterceptor over HTTP', () => {
  const envelope = (details: readonly IssueDetail[]) => ({ success: false, envelope: true, details });
  const invalidJob = { company: '', contact: 'a@b.co', tags: [] };

  describe('accepts', () => {
    it('exceptionFactory + the project’s @Catch(ApiError) filter → pipe, fieldError() and parseDto() errors all reach it', async () => {
      const app = await appWith({ exceptionFactory: apiFactory });
      expect(
        await answers([
          http(app).post('/jobs').send(invalidJob),
          http(app).post('/interceptor/field-error'),
          http(app).post('/interceptor/parse'),
        ]),
      ).toStrictEqual([
        [400, envelope([{ field: 'company', code: 'REQUIRED' }])],
        [400, envelope([{ field: 'email', code: 'EMAIL_TAKEN' }])],
        [400, envelope([{ field: 'email', code: 'INVALID_TYPE', params: { expected: 'string' } }])],
      ]);
      await app.close();
    });

    it.each<[string, string, IssueDetail]>([
      [
        'an async generator throwing fieldError() before its first chunk',
        '/interceptor/gen-field',
        { field: 'g', code: 'GEN_BAD' },
      ],
      [
        'an async generator whose first chunk is a parseDto() error',
        '/interceptor/gen-parse',
        { field: 'email', code: 'INVALID_TYPE', params: { expected: 'string' } },
      ],
      ['an object Readable whose source throws', '/interceptor/readable', { field: 'r', code: 'READABLE_BAD' }],
      ['a ReadableStream whose pull() throws', '/interceptor/web-stream', { field: 'w', code: 'WEB_BAD' }],
      ['a text/csv generator (no @Returns) throwing', '/interceptor/csv', { field: 'c', code: 'CSV_BAD' }],
    ])(
      'exceptionFactory + @Catch(ApiError): %s → the project’s filter answers it, like a handler error (regression: 500)',
      async (_title, path, detail) => {
        const app = await appWith({ exceptionFactory: apiFactory });
        const res = await http(app).get(path);
        await app.close();
        // The text/csv route keeps the Content-Type of its @Header(): read the JSON from the text.
        expect([res.status, JSON.parse(res.text)]).toStrictEqual([400, envelope([detail])]);
      },
    );

    const streamErrors: [string, IssueDetail][] = [
      ['/interceptor/gen-field', { field: 'g', code: 'GEN_BAD' }],
      ['/interceptor/gen-parse', { field: 'email', code: 'INVALID_TYPE', params: { expected: 'string' } }],
      ['/interceptor/readable', { field: 'r', code: 'READABLE_BAD' }],
      ['/interceptor/web-stream', { field: 'w', code: 'WEB_BAD' }],
      ['/interceptor/csv', { field: 'c', code: 'CSV_BAD' }],
    ];
    it.each<[string, NestInterceptor, string, IssueDetail]>([
      ...streamErrors.map(([path, detail]): [string, NestInterceptor, string, IssueDetail] => [
        'a global { data } envelope',
        new Interceptor_Envelope(),
        path,
        detail,
      ]),
      ...streamErrors.map(([path, detail]): [string, NestInterceptor, string, IssueDetail] => [
        'a global piping interceptor',
        new Interceptor_Piping(),
        path,
        detail,
      ]),
    ])(
      'exceptionFactory + @Catch(ApiError), %s inside the module’s interceptor: %s → the project’s filter answers it, the factory run once (regression: 500)',
      async (_title, wrapper, path, detail) => {
        const exceptionFactory = vi.fn(apiFactory);
        const app = await appWith({ exceptionFactory }, withApiFilter, (created) =>
          created.useGlobalInterceptors(wrapper),
        );
        const res = await http(app).get(path);
        await app.close();
        expect([res.status, JSON.parse(res.text), exceptionFactory.mock.calls.length]).toStrictEqual([
          400,
          envelope([detail]),
          1,
        ]);
      },
    );

    it.each([
      ['/interceptor-piped/gen-field', { field: 'g', code: 'GEN_BAD' }],
      ['/interceptor-piped/csv', { field: 'c', code: 'CSV_BAD' }],
    ])(
      'exceptionFactory + @Catch(ApiError), a controller piping interceptor: %s → the project’s filter answers it (regression: 500)',
      async (path, detail) => {
        const exceptionFactory = vi.fn(apiFactory);
        const app = await appWith({ exceptionFactory });
        const res = await http(app).get(path);
        await app.close();
        expect([res.status, JSON.parse(res.text), exceptionFactory.mock.calls.length]).toStrictEqual([
          400,
          envelope([detail]),
          1,
        ]);
      },
    );

    const noReturnsErrors: [string, IssueDetail][] = [
      ['/no-returns/gen-field', { field: 'g', code: 'GEN_BAD' }],
      ['/no-returns/readable', { field: 'r', code: 'READABLE_BAD' }],
      ['/no-returns/web-stream', { field: 'w', code: 'WEB_BAD' }],
      ['/no-returns/csv', { field: 'c', code: 'CSV_BAD' }],
    ];
    const wrappers: [string, NestInterceptor | undefined][] = [
      ['nothing', undefined],
      ['a global { data } envelope', new Interceptor_Envelope()],
      ['a global piping interceptor', new Interceptor_Piping()],
    ];
    it.each(
      (['warn', 'ignore'] as const).flatMap((mode) =>
        wrappers.flatMap(([wrapping, wrapper]) =>
          noReturnsErrors.map(([path, detail]) => [mode, wrapping, path, wrapper, detail] as const),
        ),
      ),
    )(
      "exceptionFactory + @Catch(ApiError), onMissingReturns '%s', %s around a route without @Returns: %s → the project’s filter answers it, the factory run once (regression RECHECK7-A F4)",
      async (onMissingReturns, _wrapping, path, wrapper, detail) => {
        const exceptionFactory = vi.fn(apiFactory);
        const module = appModule(
          { exceptionFactory, onMissingReturns },
          [Interceptor_NoReturnsController],
          withApiFilter,
        );
        const app = await startApp(module, undefined, (created) => {
          if (wrapper) created.useGlobalInterceptors(wrapper);
        });
        const res = await http(app).get(path);
        await app.close();
        expect([res.status, JSON.parse(res.text), exceptionFactory.mock.calls.length]).toStrictEqual([
          400,
          envelope([detail]),
          1,
        ]);
      },
    );

    it('exceptionFactory, nothing wraps the stream → the factory is run once (inner and outer mapping)', async () => {
      const exceptionFactory = vi.fn(apiFactory);
      const app = await appWith({ exceptionFactory });
      await http(app).get('/interceptor/gen-field').expect(400);
      await app.close();
      expect(exceptionFactory).toHaveBeenCalledTimes(1);
    });

    it('a factory HttpException with a string body → the same JSON { statusCode, message } for pipe and fieldError()', async () => {
      const app = await appWith({ exceptionFactory: () => new HttpException('Invalid input', 400) }, []);
      const replies = await Promise.all([
        http(app).post('/jobs').send(invalidJob),
        http(app).post('/interceptor/field-error'),
      ]);
      expect(replies.map((res) => [res.status, res.headers['content-type'], res.body as unknown])).toStrictEqual([
        [400, 'application/json; charset=utf-8', { statusCode: 400, message: 'Invalid input' }],
        [400, 'application/json; charset=utf-8', { statusCode: 400, message: 'Invalid input' }],
      ]);
      await app.close();
    });
  });

  describe('rejects', () => {
    it.each([
      ['a DtoValidationHttpException given status 409', '/interceptor/explicit'],
      ['a subclass that passes 409 (EmailTaken)', '/interceptor/subclass'],
    ])('%s + exceptionFactory → 409 and the default body; the factory is not run', async (_title, path) => {
      const exceptionFactory = vi.fn(apiFactory);
      const app = await appWith({ exceptionFactory, status: 400 });
      const res = await http(app).post(path).expect(409);
      expect([res.body, exceptionFactory.mock.calls.length]).toStrictEqual([
        { error: { code: 'VALIDATION_FAILED', details: [{ field: 'email', code: 'EMAIL_TAKEN' }] } },
        0,
      ]);
      await app.close();
    });

    it('an error that is not a validation error → untouched, the factory is not run', async () => {
      const exceptionFactory = vi.fn(apiFactory);
      const app = await appWith({ exceptionFactory });
      const res = await http(app).post('/interceptor/other').expect(400);
      expect([res.body, exceptionFactory.mock.calls.length]).toStrictEqual([
        { statusCode: 400, message: 'not ours', error: 'Bad Request' },
        0,
      ]);
      await app.close();
    });
  });

  describe('edge cases', () => {
    it('no exceptionFactory → fieldError() and parseDto() keep the default 422 body', async () => {
      const app = await appWith({});
      expect(
        await answers([http(app).post('/interceptor/field-error'), http(app).post('/interceptor/parse')]),
      ).toStrictEqual([
        [422, { error: { code: 'VALIDATION_FAILED', details: [{ field: 'email', code: 'EMAIL_TAKEN' }] } }],
        [
          422,
          {
            error: {
              code: 'VALIDATION_FAILED',
              details: [{ field: 'email', code: 'INVALID_TYPE', params: { expected: 'string' } }],
            },
          },
        ],
      ]);
      await app.close();
    });

    it('no exceptionFactory → a generator’s fieldError() keeps the default body and the app’s status', async () => {
      const app = await appWith({ status: 409 });
      const res = await http(app).get('/interceptor/gen-field');
      await app.close();
      expect([res.status, res.body]).toStrictEqual([
        409,
        { error: { code: 'VALIDATION_FAILED', details: [{ field: 'g', code: 'GEN_BAD' }] } },
      ]);
    });

    it('exceptionFactory: a generator’s error that is not a validation error → untouched (Nest’s 400)', async () => {
      const exceptionFactory = vi.fn(apiFactory);
      const app = await appWith({ exceptionFactory });
      const res = await http(app).get('/interceptor/gen-other');
      await app.close();
      expect([res.status, res.body, exceptionFactory.mock.calls.length]).toStrictEqual([
        400,
        { statusCode: 400, message: 'not ours', error: 'Bad Request' },
        0,
      ]);
    });

    it('exceptionFactory: a generator that fails after its first chunk → the response is cut off, as without it', async () => {
      const app = await appWith({ exceptionFactory: apiFactory });
      const res = await http(app)
        .get('/interceptor/gen-later')
        .catch((error: unknown) => error);
      await app.close();
      expect(res).toBeInstanceOf(Error);
    });

    it('parseDto() in a guard (no interceptor around it) → the filter applies the factory; the project’s filter is not reached', async () => {
      const app = await appWith({ exceptionFactory: apiFactory });
      const res = await http(app).get('/interceptor/guarded?email=1&x=1').expect(400);
      expect(res.body).toStrictEqual({ kind: 'api', details: [{ field: 'x', code: 'UNKNOWN_FIELD' }] });
      await app.close();
    });

    it('two apps with different factories and statuses → each request gets its own app’s', async () => {
      const first = await appWith(
        { status: 400, exceptionFactory: () => new HttpException({ app: 'first' }, 418) },
        [],
      );
      const second = await appWith({ status: 409 }, []);
      expect(
        await answers([
          http(first).post('/interceptor/field-error'),
          http(second).post('/interceptor/field-error'),
          http(first).post('/jobs').send(invalidJob),
        ]),
      ).toStrictEqual([
        [418, { app: 'first' }],
        [409, { error: { code: 'VALIDATION_FAILED', details: [{ field: 'email', code: 'EMAIL_TAKEN' }] } }],
        [418, { app: 'first' }],
      ]);
      await Promise.all([first.close(), second.close()]);
    });
  });
});

describe('ValidationInterceptor', () => {
  const interceptorWith = (options: NestZodModuleOptions) => new ValidationInterceptor(resolveOptions(options));
  const context = (type: string) => contextOf(type, Interceptor_Controller, methodOf(Interceptor_Controller, 'parse'));

  describe('accepts', () => {
    it.each(['http', 'ws', 'rpc', 'graphql'])(
      '%s: the handler’s value is passed on, inside a request scope that knows the app’s options',
      async (type) => {
        const interceptor = interceptorWith({});
        const next = { handle: () => of(currentRequest()) };
        const seen = (await lastValueFrom(interceptor.intercept(context(type), next))) as RequestContext | undefined;
        expect([seen?.options === Reflect.get(interceptor, 'options'), currentRequest()]).toStrictEqual([
          true,
          undefined,
        ]);
      },
    );

    it.each(['http', 'graphql'])(
      '%s, a DtoValidationError → what the factory builds, which awaits nothing more',
      async (type) => {
        const built = new BadRequestException('built');
        const exceptionFactory = vi.fn(() => built);
        const error = new DtoValidationError(REQUIRED, 'Nest_CreateJob');
        const result = interceptorWith({ exceptionFactory }).intercept(context(type), handle(throwError(() => error)));
        await expect(lastValueFrom(result)).rejects.toBe(built);
        expect([exceptionFactory.mock.calls, awaitsFactory(built)]).toStrictEqual([
          [[REQUIRED, 'Nest_CreateJob']],
          false,
        ]);
      },
    );

    it('http + exceptionFactory: a streamed body keeps its kind (an outer interceptor can still pipe it)', async () => {
      const exceptionFactory = vi.fn(apiFactory);
      const body = Readable.from([{ a: 1 }]);
      const result = interceptorWith({ exceptionFactory }).intercept(context('http'), handle(of(body)));
      const sent = await lastValueFrom(result);
      expect([sent instanceof Readable, sent === body, await (sent as Readable).toArray()]).toStrictEqual([
        true,
        false,
        [{ a: 1 }],
      ]);
    });
  });

  describe('rejects', () => {
    it('the factory throws → that error', async () => {
      const failure = new Error('factory failed');
      const exceptionFactory = () => {
        throw failure;
      };
      const result = interceptorWith({ exceptionFactory }).intercept(
        context('http'),
        handle(throwError(() => fieldError('x', 'REQUIRED'))),
      );
      await expect(lastValueFrom(result)).rejects.toBe(failure);
    });
  });

  describe('edge cases', () => {
    it.each(['rpc', 'ws'])('%s → the factory is not run; the error passes on as it is', async (type) => {
      const exceptionFactory = vi.fn(apiFactory);
      const error = fieldError('x', 'REQUIRED');
      const result = interceptorWith({ exceptionFactory }).intercept(context(type), handle(throwError(() => error)));
      await expect(lastValueFrom(result)).rejects.toBe(error);
      expect(exceptionFactory).not.toHaveBeenCalled();
    });

    it('the factory returns undefined → the original error, which then awaits nothing more (the filter does not run it again)', async () => {
      const exceptionFactory = vi.fn(() => undefined);
      const error = fieldError('x', 'REQUIRED');
      const result = interceptorWith({ exceptionFactory }).intercept(context('http'), handle(throwError(() => error)));
      await expect(lastValueFrom(result)).rejects.toBe(error);
      expect([exceptionFactory.mock.calls.length, awaitsFactory(error)]).toStrictEqual([1, false]);
    });

    it('http + exceptionFactory: a value that is not a stream → passed on as it is', async () => {
      const value = { a: 1 };
      const result = interceptorWith({ exceptionFactory: apiFactory }).intercept(context('http'), handle(of(value)));
      expect(await lastValueFrom(result)).toBe(value);
    });

    it('no exceptionFactory → a streamed body is passed on as it is', async () => {
      const body = Readable.from([{ a: 1 }]);
      const result = interceptorWith({}).intercept(context('http'), handle(of(body)));
      expect(await lastValueFrom(result)).toBe(body);
    });

    it('rpc + exceptionFactory → a streamed body is passed on as it is', async () => {
      const body = Readable.from([{ a: 1 }]);
      const result = interceptorWith({ exceptionFactory: apiFactory }).intercept(context('rpc'), handle(of(body)));
      expect(await lastValueFrom(result)).toBe(body);
    });
  });
});
