import 'reflect-metadata';
import {
  type ArgumentsHost,
  BadRequestException,
  Body,
  Catch,
  Controller,
  type ExceptionFilter,
  Get,
  HttpException,
  type INestApplication,
  Logger,
  Module,
  Post,
  Query,
  type Type,
} from '@nestjs/common';
import { type AbstractHttpAdapter, APP_FILTER, BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Dto, DtoValidationError, type IssueDetail, parseDto, Str } from '../../src/core/index.js';
import {
  DtoValidationFilter,
  DtoValidationHttpException,
  fieldError,
  NestZodModule,
  type NestZodModuleOptions,
  Returns,
  validationFilter,
} from '../../src/nest/index.js';
import { resolveOptions } from '../../src/nest/options.js';
import { buildWithFactory } from '../../src/nest/exception-factory.js';
import { compile, createApp, CreateJobRequest, http, jobsController, MeResponse, startApp } from './fixtures.js';

const REQUIRED: readonly IssueDetail[] = [{ field: 'company', code: 'REQUIRED' }];
const exception = new DtoValidationError(REQUIRED, 'Nest_CreateJob');
const codesOnly = { error: { code: 'VALIDATION_FAILED', details: [{ field: 'company', code: 'REQUIRED' }] } };

/** A filter whose HTTP adapter records `reply()` and `end()`; `sent`: the headers went out already. */
function filterWith(options = resolveOptions(), sent = false) {
  const reply = vi.fn();
  const end = vi.fn(() => 'ended');
  const adapterHost = new HttpAdapterHost();
  adapterHost.httpAdapter = { reply, end, isHeadersSent: () => sent } as unknown as AbstractHttpAdapter;
  return { filter: new DtoValidationFilter(options, adapterHost), reply, end };
}

/** An ArgumentsHost of the given transport. */
function hostOf(type: string, request: unknown = { headers: {} }, response: unknown = { id: 'response' }) {
  return {
    getType: () => type,
    getArgByIndex: (index: number): unknown => [request, response][index],
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
  } as unknown as ArgumentsHost;
}

/** Nest's generic 500 body, as its `BaseExceptionFilter` sends it. */
const internalError = { statusCode: 500, message: 'Internal server error' };

const withHeader = (value: string | string[]) => ({ headers: { 'accept-language': value } });

/** An application's own exception with a fixed status, as the docs show it. */
class Filter_EmailTaken extends DtoValidationHttpException {
  constructor() {
    super(REQUIRED, undefined, 409);
  }
}

describe('DtoValidationFilter', () => {
  describe('accepts', () => {
    it('http → replies with the envelope and the configured status', () => {
      const response = { id: 'res' };
      const { filter, reply } = filterWith(resolveOptions({ status: 400 }));
      filter.catch(exception, hostOf('http', { headers: {} }, response));
      expect(reply).toHaveBeenCalledTimes(1);
      expect(reply).toHaveBeenCalledWith(
        response,
        { error: { code: 'VALIDATION_FAILED', details: [{ field: 'company', code: 'REQUIRED' }] } },
        400,
      );
    });

    it.each([
      ['without a status', () => new DtoValidationHttpException(REQUIRED, 'Nest_CreateJob')],
      ['from fieldError()', () => fieldError('company', 'REQUIRED')],
    ])('http, DtoValidationHttpException %s → the same reply, with options.status', (_title, error) => {
      const response = { id: 'res' };
      const { filter, reply } = filterWith(resolveOptions({ status: 400 }));
      filter.catch(error(), hostOf('http', { headers: {} }, response));
      expect(reply.mock.calls).toStrictEqual([[response, codesOnly, 400]]);
    });

    it.each([409, 400, 422])(
      'http, DtoValidationHttpException given status %s → that status, not options.status',
      (status) => {
        const response = { id: 'res' };
        const { filter, reply } = filterWith(resolveOptions({ status: 418 }));
        filter.catch(
          new DtoValidationHttpException(REQUIRED, undefined, status),
          hostOf('http', { headers: {} }, response),
        );
        expect(reply.mock.calls).toStrictEqual([[response, codesOnly, status]]);
      },
    );

    it('http with messages → the reply is translated for the request', () => {
      const { filter, reply } = filterWith(resolveOptions({ messages: {} }));
      filter.catch(exception, hostOf('http', withHeader('bn')));
      expect(reply.mock.calls[0]?.[1]).toEqual({
        error: {
          code: 'VALIDATION_FAILED',
          message: 'কিছু তথ্য সঠিক নয়।',
          details: [{ field: 'company', code: 'REQUIRED', message: 'এই তথ্য দিতে হবে।' }],
        },
      });
    });
  });

  describe('rejects', () => {
    it.each(['ws', 'rpc', 'graphql', 'other'])(
      '%s → rethrows the same exception (HTTP only: Nest’s own handling of that transport applies)',
      (type) => {
        const { filter, reply } = filterWith();
        expect(() => {
          filter.catch(exception, hostOf(type));
        }).toThrow(exception);
        expect(reply).not.toHaveBeenCalled();
      },
    );
  });

  describe('edge cases', () => {
    it('http, headers already sent (the handler wrote to @Res()) → ends the response, no second reply', () => {
      const response = { id: 'res' };
      const { filter, reply, end } = filterWith(resolveOptions(), true);
      filter.catch(exception, hostOf('http', { headers: {} }, response));
      expect(end.mock.calls).toEqual([[response]]);
      expect(reply).not.toHaveBeenCalled();
    });
  });
});

describe('DtoValidationFilter: exceptionFactory', () => {
  const custom = (details: readonly IssueDetail[], dto: string | undefined) =>
    new BadRequestException({ dto, fields: details.map((detail) => detail.field) });

  describe('accepts', () => {
    it.each<[string, () => DtoValidationError | DtoValidationHttpException, string | undefined]>([
      ['fieldError()', () => fieldError('company', 'REQUIRED'), undefined],
      ['parseDto() (DtoValidationError)', () => new DtoValidationError(REQUIRED, 'Nest_CreateJob'), 'Nest_CreateJob'],
      ['a DtoValidationHttpException with a DTO', () => new DtoValidationHttpException(REQUIRED, 'Nest_X'), 'Nest_X'],
    ])('%s → the HttpException the factory builds: its status and body', (_title, error, dto) => {
      const exceptionFactory = vi.fn(custom);
      const response = { id: 'res' };
      const { filter, reply } = filterWith(resolveOptions({ exceptionFactory }));
      filter.catch(error(), hostOf('http', { headers: {} }, response));
      expect(reply.mock.calls).toStrictEqual([[response, { dto, fields: ['company'] }, 400]]);
      expect(exceptionFactory.mock.calls).toStrictEqual([[REQUIRED, dto]]);
    });

    it('the factory returns an HttpException with a string body → wrapped like Nest does: { statusCode, message } (as for pipe errors)', () => {
      const response = { id: 'res' };
      const { filter, reply } = filterWith(
        resolveOptions({ exceptionFactory: () => new HttpException('Invalid input', 400) }),
      );
      filter.catch(fieldError('company', 'REQUIRED'), hostOf('http', { headers: {} }, response));
      expect(reply.mock.calls).toStrictEqual([[response, { statusCode: 400, message: 'Invalid input' }, 400]]);
    });

    it('the factory returns a DtoValidationHttpException with a status → its details and status, messages added', () => {
      const exceptionFactory = () => new DtoValidationHttpException([{ field: 'x', code: 'REQUIRED' }], undefined, 409);
      const { filter, reply } = filterWith(resolveOptions({ exceptionFactory, messages: {} }));
      filter.catch(fieldError('company', 'REQUIRED'), hostOf('http', withHeader('en')));
      expect(reply.mock.calls[0]?.slice(1)).toStrictEqual([
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Some fields are not valid.',
            details: [{ field: 'x', code: 'REQUIRED', message: 'This field is required.' }],
          },
        },
        409,
      ]);
    });
  });

  describe('rejects', () => {
    it.each<[string, unknown]>([
      ['undefined', undefined],
      ['null', null],
    ])('the factory returns %s → the default reply', (_title, returned) => {
      const response = { id: 'res' };
      const { filter, reply } = filterWith(resolveOptions({ exceptionFactory: () => returned, status: 400 }));
      filter.catch(fieldError('company', 'REQUIRED'), hostOf('http', { headers: {} }, response));
      expect(reply.mock.calls).toStrictEqual([[response, codesOnly, 400]]);
    });

    it.each<[string, () => unknown]>([
      ['returns a plain Error (no HTTP status to answer with)', () => new Error('custom')],
      ['returns a string', () => 'custom'],
      [
        'throws',
        () => {
          throw new Error('factory failed');
        },
      ],
    ])('the factory %s → Nest’s generic 500, logged (as for pipe errors)', (_title, exceptionFactory) => {
      const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const response = { id: 'res' };
      const { filter, reply } = filterWith(resolveOptions({ exceptionFactory }));
      filter.catch(fieldError('company', 'REQUIRED'), hostOf('http', { headers: {} }, response));
      expect([reply.mock.calls, logged.mock.calls.length]).toStrictEqual([[[response, internalError, 500]], 1]);
      logged.mockRestore();
    });

    it.each<[string, () => DtoValidationHttpException]>([
      ['given status 409', () => new DtoValidationHttpException(REQUIRED, undefined, 409)],
      ['of a subclass that passes 409', () => new Filter_EmailTaken()],
    ])('a DtoValidationHttpException %s → the factory is not run; 409 and the default body', (_title, error) => {
      const exceptionFactory = vi.fn(custom);
      const { filter, reply } = filterWith(resolveOptions({ exceptionFactory, status: 400 }));
      filter.catch(error(), hostOf('http'));
      expect([exceptionFactory.mock.calls.length, reply.mock.calls[0]?.slice(1)]).toStrictEqual([0, [codesOnly, 409]]);
    });
  });

  describe('edge cases', () => {
    it('an exception the interceptor already handed to the factory (it returned undefined) → not run again', () => {
      const exceptionFactory = vi.fn(custom);
      const handled = new DtoValidationHttpException(REQUIRED, 'Nest_CreateJob');
      expect(buildWithFactory(() => undefined, handled)).toBe(handled);
      const { filter, reply } = filterWith(resolveOptions({ exceptionFactory, status: 400 }));
      filter.catch(handled, hostOf('http'));
      expect([exceptionFactory.mock.calls.length, reply.mock.calls[0]?.slice(1)]).toStrictEqual([0, [codesOnly, 400]]);
    });

    it.each(['ws', 'rpc', 'graphql'])('%s → rethrown; the factory is not run', (type) => {
      const exceptionFactory = vi.fn(custom);
      const { filter } = filterWith(resolveOptions({ exceptionFactory }));
      const error = fieldError('company', 'REQUIRED');
      expect(() => {
        filter.catch(error, hostOf(type));
      }).toThrow(error);
      expect(exceptionFactory).not.toHaveBeenCalled();
    });
  });
});

describe('DtoValidationFilter over HTTP', () => {
  const invalid = { company: '', contact: 'a@b.co', tags: [] };
  const codesOnly = { error: { code: 'VALIDATION_FAILED', details: [{ field: 'company', code: 'REQUIRED' }] } };
  const bangla = {
    error: {
      code: 'VALIDATION_FAILED',
      message: 'কিছু তথ্য সঠিক নয়।',
      details: [{ field: 'company', code: 'REQUIRED', message: 'এই তথ্য দিতে হবে।' }],
    },
  };
  const apps: INestApplication[] = [];
  let codes: INestApplication;
  let translated: INestApplication;
  let fromUser: INestApplication;

  beforeAll(async () => {
    codes = await createApp();
    translated = await createApp({ options: { messages: { locales: ['en', 'bn'] }, status: 400 } });
    fromUser = await createApp({ options: { messages: { resolveLocale: () => 'bn' } } });
    apps.push(codes, translated, fromUser);
  });
  afterAll(() => Promise.all(apps.map((app) => app.close())));

  describe('accepts', () => {
    it('messages off → codes only, even with Accept-Language: bn', async () => {
      const res = await http(codes).post('/jobs').set('Accept-Language', 'bn').send(invalid).expect(422);
      expect(res.body).toEqual(codesOnly);
    });

    it('messages on, Accept-Language bn-BD → Bangla, with the custom status 400', async () => {
      const res = await http(translated)
        .post('/jobs')
        .set('Accept-Language', 'bn-BD,bn;q=0.9')
        .send(invalid)
        .expect(400);
      expect(res.body).toEqual(bangla);
    });

    it('messages on, no header → English', async () => {
      const res = await http(translated).post('/jobs').send(invalid).expect(400);
      expect(res.body).toEqual({
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Some fields are not valid.',
          details: [{ field: 'company', code: 'REQUIRED', message: 'This field is required.' }],
        },
      });
    });

    it('resolveLocale wins over Accept-Language', async () => {
      const res = await http(fromUser).post('/jobs').set('Accept-Language', 'en').send(invalid).expect(422);
      expect(res.body).toEqual(bangla);
    });
  });

  describe('rejects', () => {
    it('answers with JSON', async () => {
      const res = await http(codes).post('/jobs').send(invalid).expect(422);
      expect(res.headers['content-type']).toMatch(/^application\/json/);
    });
  });
});

@Dto('Filter_Lookup')
class Filter_Lookup {
  @Str({ max: 20 }) email!: string;
}

/** Validation errors found by the handler (a service) instead of the pipe. */
@Controller('service-errors')
class Filter_ServiceController {
  @Post('taken')
  @Returns(MeResponse)
  taken(@Body() _body: CreateJobRequest) {
    throw fieldError('contact', 'EMAIL_TAKEN', { domain: 'b.co' });
  }

  @Get('root')
  @Returns(MeResponse)
  root(@Query() _query: Filter_Lookup) {
    throw fieldError(null, 'FILTER_GONE');
  }

  @Post('parse')
  @Returns(MeResponse)
  parse() {
    return parseDto(Filter_Lookup, { email: 1 });
  }

  @Post('conflict')
  @Returns(MeResponse)
  conflict() {
    throw new DtoValidationHttpException([{ field: 'contact', code: 'EMAIL_TAKEN' }], undefined, 409);
  }
}

/** A project's catch-all filter, as Nest's docs write it. */
@Catch()
class Filter_CatchAll extends BaseExceptionFilter {}

@Module({ providers: [{ provide: APP_FILTER, useClass: Filter_CatchAll }] })
class Filter_CatchAllModule {}

/** A project's filter of every HttpException, answering with its own body. */
@Catch(HttpException)
class Filter_HttpOnly implements ExceptionFilter<HttpException> {
  catch(exception: HttpException, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<{ status(code: number): { json(body: unknown): void } }>();
    response.status(exception.getStatus()).json({ handledBy: 'Filter_HttpOnly' });
  }
}

@Module({ providers: [{ provide: APP_FILTER, useClass: Filter_HttpOnly }] })
class Filter_HttpOnlyModule {}

/** A root module with `NestZodModule` between `before` and `after`. */
function rootWith(options: NestZodModuleOptions, after: Type[] = [], before: Type[] = []): Type {
  @Module({
    imports: [...before, NestZodModule.forRoot(options), ...after],
    controllers: [jobsController(), Filter_ServiceController],
  })
  class Filter_RootModule {}
  return Filter_RootModule;
}

describe('DtoValidationFilter over HTTP: errors from services and catch-all filters', () => {
  const invalidJob = { company: '', contact: 'a@b.co', tags: [] };
  const job = { company: 'A', contact: 'a@b.co', tags: [] };
  const taken = {
    error: {
      code: 'VALIDATION_FAILED',
      details: [{ field: 'contact', code: 'EMAIL_TAKEN', params: { domain: 'b.co' } }],
    },
  };
  const gone = { error: { code: 'VALIDATION_FAILED', details: [{ field: null, code: 'FILTER_GONE' }] } };
  const parsed = {
    error: {
      code: 'VALIDATION_FAILED',
      details: [{ field: 'email', code: 'INVALID_TYPE', params: { expected: 'string' } }],
    },
  };

  describe('accepts', () => {
    it.each([
      ['fieldError(field, code, params) from a handler', '/service-errors/taken', job, taken],
      ['parseDto() in a service (DtoValidationError)', '/service-errors/parse', {}, parsed],
    ])('%s → 422 like the pipe', async (_title, path, body, expected) => {
      const app = await startApp(rootWith({}));
      expect((await http(app).post(path).send(body).expect(422)).body).toEqual(expected);
      await app.close();
    });

    it('fieldError(null, code) → a root error; options.status applies', async () => {
      const app = await startApp(rootWith({ status: 400 }));
      expect((await http(app).get('/service-errors/root?email=a').expect(400)).body).toEqual(gone);
      await app.close();
    });

    it('a DtoValidationHttpException given status 409 by a service → 409, whatever options.status says', async () => {
      const app = await startApp(rootWith({ status: 400 }));
      const res = await http(app).post('/service-errors/conflict').expect(409);
      expect(res.body).toStrictEqual({
        error: { code: 'VALIDATION_FAILED', details: [{ field: 'contact', code: 'EMAIL_TAKEN' }] },
      });
      await app.close();
    });

    it('exceptionFactory → fieldError(), parseDto() and pipe errors all get the factory’s exception', async () => {
      const exceptionFactory = (details: readonly IssueDetail[]) =>
        new BadRequestException({ fields: details.map((detail) => detail.field) });
      const app = await startApp(rootWith({ exceptionFactory }));
      const answers = await Promise.all([
        http(app).post('/jobs').send(invalidJob),
        http(app).post('/service-errors/taken').send(job),
        http(app).post('/service-errors/parse').send({}),
      ]);
      expect(answers.map((res) => [res.status, res.body as unknown])).toStrictEqual([
        [400, { fields: ['company'] }],
        [400, { fields: ['contact'] }],
        [400, { fields: ['email'] }],
      ]);
      await app.close();
    });

    it('fieldError with messages on → translated like the pipe', async () => {
      const app = await startApp(rootWith({ messages: {} }));
      const res = await http(app).get('/service-errors/root?email=a').set('Accept-Language', 'bn').expect(422);
      expect(res.body).toEqual({
        error: {
          code: 'VALIDATION_FAILED',
          message: 'কিছু তথ্য সঠিক নয়।',
          details: [{ field: null, code: 'FILTER_GONE' }],
        },
      });
      await app.close();
    });
  });

  describe('edge cases', () => {
    it("a catch-all @Catch() filter in a module imported after NestZodModule → still 422, the pipe's body", async () => {
      const app = await startApp(rootWith({}, [Filter_CatchAllModule]));
      expect((await http(app).post('/jobs').send(invalidJob).expect(422)).body).toEqual(codesOnly);
      expect((await http(app).post('/service-errors/taken').send(job).expect(422)).body).toEqual(taken);
      await app.close();
    });

    it("a catch-all filter that runs first answers parseDto's DtoValidationError (not an HttpException) with 500: services use fieldError()", async () => {
      const moduleRef = await compile(rootWith({}));
      const app = moduleRef.createNestApplication();
      app.useGlobalFilters(new Filter_CatchAll(app.get(HttpAdapterHost).httpAdapter));
      await app.init();
      const res = await http(app).post('/service-errors/parse').send({}).expect(500);
      expect(res.body).toEqual({ statusCode: 500, message: 'Internal server error' });
      await app.close();
    });

    it('a catch-all filter added with useGlobalFilters() → still 422', async () => {
      const moduleRef = await compile(rootWith({ status: 400 }));
      const app = moduleRef.createNestApplication();
      app.useGlobalFilters(new Filter_CatchAll(app.get(HttpAdapterHost).httpAdapter));
      await app.init();
      expect((await http(app).post('/jobs').send(invalidJob).expect(400)).body).toEqual(codesOnly);
      await app.close();
    });
  });
});

describe('validationFilter', () => {
  const invalidJob = { company: '', contact: 'a@b.co', tags: [] };
  const translated = {
    error: {
      code: 'VALIDATION_FAILED',
      message: 'কিছু তথ্য সঠিক নয়।',
      details: [{ field: 'company', code: 'REQUIRED', message: 'এই তথ্য দিতে হবে।' }],
    },
  };
  const parsedTranslated = {
    error: {
      code: 'VALIDATION_FAILED',
      message: 'কিছু তথ্য সঠিক নয়।',
      details: [
        { field: 'email', code: 'INVALID_TYPE', params: { expected: 'string' }, message: expect.any(String) as string },
      ],
    },
  };
  const internal = { statusCode: 500, message: 'Internal server error' };
  const byHttpFilter = { handledBy: 'Filter_HttpOnly' };

  type Filters = (app: INestApplication) => ExceptionFilter[];
  const catchAll: Filters = (app) => [new Filter_CatchAll(app.get(HttpAdapterHost).httpAdapter)];

  /** An app with messages on, `NestZodModule` between `before` and `after`, and `filters` added globally. */
  async function appWith(filters: Filters, after: Type[] = [], before: Type[] = []): Promise<INestApplication> {
    const moduleRef = await compile(rootWith({ messages: {} }, after, before));
    const app = moduleRef.createNestApplication();
    app.useGlobalFilters(...filters(app));
    await app.init();
    return app;
  }

  /** What a pipe error and a parseDto error get: [status, body] of each. */
  async function answersOf(app: INestApplication): Promise<unknown[]> {
    const pipe = await http(app).post('/jobs').set('Accept-Language', 'bn').send(invalidJob);
    const parsed = await http(app).post('/service-errors/parse').set('Accept-Language', 'bn').send({});
    await app.close();
    return [
      [pipe.status, pipe.body],
      [parsed.status, parsed.body],
    ];
  }

  describe('accepts', () => {
    it.each<[string, Filters]>([
      ['useGlobalFilters(catchAll, validationFilter(app))', (app) => [...catchAll(app), validationFilter(app)]],
      ['useGlobalFilters(httpFilter, validationFilter(app))', (app) => [new Filter_HttpOnly(), validationFilter(app)]],
      ['useGlobalFilters(validationFilter(app)) alone', (app) => [validationFilter(app)]],
    ])('%s → validation errors keep their translated 422 body', async (_title, filters) => {
      expect(await answersOf(await appWith(filters))).toEqual([
        [422, translated],
        [422, parsedTranslated],
      ]);
    });

    it('an APP_FILTER for HttpException imported after NestZodModule, then useGlobalFilters(validationFilter(app)) → ours', async () => {
      const app = await appWith((created) => [validationFilter(created)], [Filter_HttpOnlyModule]);
      expect(await answersOf(app)).toEqual([
        [422, translated],
        [422, parsedTranslated],
      ]);
    });

    it('the filter it builds uses the app’s own options (status)', async () => {
      const moduleRef = await compile(rootWith({ status: 400 }));
      const app = moduleRef.createNestApplication();
      app.useGlobalFilters(new Filter_HttpOnly(), validationFilter(app));
      await app.init();
      const res = await http(app).post('/jobs').send(invalidJob).expect(400);
      expect(res.body).toStrictEqual({
        error: { code: 'VALIDATION_FAILED', details: [{ field: 'company', code: 'REQUIRED' }] },
      });
      await app.close();
    });
  });

  describe('rejects', () => {
    it.each<[string, Filters, unknown[]]>([
      [
        'useGlobalFilters(catchAll): the catch-all answers parseDto errors',
        catchAll,
        [
          [422, { error: { code: 'VALIDATION_FAILED', details: [{ field: 'company', code: 'REQUIRED' }] } }],
          [500, internal],
        ],
      ],
      [
        'useGlobalFilters(validationFilter(app), catchAll): listed first → checked last',
        (app) => [validationFilter(app), ...catchAll(app)],
        [
          [422, { error: { code: 'VALIDATION_FAILED', details: [{ field: 'company', code: 'REQUIRED' }] } }],
          [500, internal],
        ],
      ],
      [
        'useGlobalFilters(httpFilter): it takes the pipe errors',
        () => [new Filter_HttpOnly()],
        [
          [422, byHttpFilter],
          [422, parsedTranslated],
        ],
      ],
    ])('%s', async (_title, filters, expected) => {
      expect(await answersOf(await appWith(filters))).toEqual(expected);
    });

    it('an APP_FILTER for HttpException in a module imported after NestZodModule takes the pipe errors', async () => {
      expect(await answersOf(await appWith(() => [], [Filter_HttpOnlyModule]))).toEqual([
        [422, byHttpFilter],
        [422, parsedTranslated],
      ]);
    });

    it('an app without NestZodModule → a clear error', async () => {
      @Module({})
      class Filter_EmptyModule {}
      const moduleRef = await compile(Filter_EmptyModule);
      expect(() => validationFilter(moduleRef)).toThrow(
        new Error('nest-zod-kit: NestZodModule is not imported in this app.'),
      );
      await moduleRef.close();
    });
  });

  describe('edge cases', () => {
    it('an APP_FILTER for HttpException in a module imported before NestZodModule → the module’s filter wins', async () => {
      expect(await answersOf(await appWith(() => [], [], [Filter_HttpOnlyModule]))).toEqual([
        [422, translated],
        [422, parsedTranslated],
      ]);
    });
  });
});
