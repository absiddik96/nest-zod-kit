import 'reflect-metadata';
import {
  BadRequestException,
  Body,
  Controller,
  createParamDecorator,
  type ExecutionContext,
  Get,
  Header,
  type INestApplication,
  Param,
  Post,
  Module,
  type Provider,
  Query,
  RawBody,
  type Type,
  UsePipes,
} from '@nestjs/common';
import { APP_PIPE } from '@nestjs/core';
import { MESSAGES } from '@nestjs/core/constants.js';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Dto, schemaOf, Str, z } from '../../src/core/index.js';
import { NEST_ZOD_OPTIONS, NestZodModule, Returns, ZodValidationPipe } from '../../src/nest/index.js';
import { collectRouteViolations } from '../../src/testing/index.js';
import {
  appModule,
  type AppSetup,
  badController,
  compile,
  createApp,
  CreateJobRequest,
  echoMissingSchema,
  http,
  IdParams,
  jobsController,
  MeResponse,
  messages,
  missingSchemaMessage,
  recordingLogger,
  startApp,
  usersController,
  validJob,
} from './fixtures.js';

type Agent = ReturnType<typeof http>;
type Detail = Readonly<Record<string, unknown>>;

const failed = (details: readonly Detail[]) => ({ error: { code: 'VALIDATION_FAILED', details } });
const badRequest = (message: string) => ({ message, error: 'Bad Request', statusCode: 400 });
const internalError = { statusCode: 500, message: 'Internal server error' };
const required = (...fields: string[]) => fields.map((field) => ({ field, code: 'REQUIRED' }));

@Controller('items')
class Http_ItemsController {
  @Get(':id')
  @Returns(MeResponse)
  get(@Param() params: IdParams) {
    return { id: params.id };
  }
}

abstract class Http_CrudBase {
  @Post()
  @Returns(MeResponse, 200)
  create(@Body() body: CreateJobRequest) {
    return { id: body.company };
  }
}

@Controller('first')
class Http_FirstController extends Http_CrudBase {}

@Controller('second')
class Http_SecondController extends Http_CrudBase {}

describe('NestZodModule over HTTP', () => {
  let app: INestApplication;
  const logger = recordingLogger();
  beforeAll(async () => {
    app = await createApp({ controllers: [jobsController(), usersController(), Http_ItemsController], logger });
  });
  afterAll(() => app.close());
  const agent = (): Agent => http(app);

  describe('accepts', () => {
    it.each([
      [
        'trimmed, blank link → null, default status, undeclared response keys stripped',
        { ...validJob, link: '  ' },
        { id: 'j1', company: 'Acme', status: 'applied', link: null },
      ],
      ['no optional fields', validJob, { id: 'j1', company: 'Acme', status: 'applied' }],
      [
        'every field',
        { ...validJob, status: 'offer', link: 'x', salary: { min: 1, max: 2 }, code: '12345' },
        { id: 'j1', company: 'Acme', status: 'offer', link: 'x' },
      ],
    ])('POST /jobs, %s → 201', async (_title, body, expected) => {
      expect((await agent().post('/jobs').send(body).expect(201)).body).toEqual(expected);
    });

    it.each([
      ['{} → nothing set, no defaults', {}, { keys: [], received: {} }],
      [
        'null and blank → null, kept apart from missing',
        { link: null, company: '  ' },
        { keys: ['company', 'link'], received: { company: null, link: null } },
      ],
    ])('PATCH /jobs/1 with a PartialDto, %s', async (_title, body, expected) => {
      expect((await agent().patch('/jobs/1').send(body).expect(200)).body).toEqual(expected);
    });

    it.each([
      [
        '/jobs?page=2&q=go',
        [
          { id: 'p2', company: 'Acme', status: 'applied' },
          { id: 'qgo', company: 'Acme', status: 'applied' },
        ],
      ],
      [
        '/jobs',
        [
          { id: 'p1', company: 'Acme', status: 'applied' },
          { id: 'q', company: 'Acme', status: 'applied' },
        ],
      ],
      [
        '/jobs?page=%207%20&q=',
        [
          { id: 'p7', company: 'Acme', status: 'applied' },
          { id: 'q', company: 'Acme', status: 'applied' },
        ],
      ],
    ])('GET %s → coerced, defaults applied', async (url, expected) => {
      expect((await agent().get(url).expect(200)).body).toEqual(expected);
    });

    it.each([
      ["@Param('id') passes through", '/jobs/42', { id: '42', company: 'Acme', status: 'applied' }],
      ['a custom param decorator passes through', '/users/me', { id: 'u1' }],
      ['a whole @Param() DTO is validated', '/items/123', { id: '123' }],
    ])('%s → 200', async (_title, url, expected) => {
      expect((await agent().get(url).expect(200)).body).toEqual(expected);
    });

    it('validates an explicit { schema } (no DTO)', async () => {
      expect((await agent().post('/jobs/schema').send({ n: 7 }).expect(200)).body).toEqual({ id: '7' });
    });
  });

  describe('rejects', () => {
    it.each([
      [
        'invalid fields, with dot paths',
        { company: '', contact: 'nope', salary: { min: 5, max: 1 }, tags: ['ok', ''] },
        [
          { field: 'company', code: 'REQUIRED' },
          { field: 'contact', code: 'INVALID_EMAIL', params: { format: 'email' } },
          { field: 'salary.max', code: 'SALARY_RANGE' },
          { field: 'tags.1', code: 'REQUIRED' },
        ],
      ],
      [
        'unknown keys at every level',
        { ...validJob, extra: 1, salary: { min: 1, max: 2, x: 1 } },
        [
          { field: 'salary.x', code: 'UNKNOWN_FIELD' },
          { field: 'extra', code: 'UNKNOWN_FIELD' },
        ],
      ],
      [
        'one issue per field by default',
        { ...validJob, code: 'ab' },
        [{ field: 'code', code: 'TOO_SHORT', params: { min: 5 } }],
      ],
      ['{}', {}, required('company', 'contact', 'tags')],
      ['an array body', [], [{ field: null, code: 'INVALID_TYPE', params: { expected: 'object' } }]],
      [
        'tags over max',
        { ...validJob, tags: ['a', 'b', 'c', 'd'] },
        [{ field: 'tags', code: 'TOO_MANY', params: { max: 3 } }],
      ],
      [
        'company over max',
        { ...validJob, company: 'x'.repeat(51) },
        [{ field: 'company', code: 'TOO_LONG', params: { max: 50 } }],
      ],
      [
        'a 50 kB company (under the body limit)',
        { ...validJob, company: 'x'.repeat(50_000) },
        [{ field: 'company', code: 'TOO_LONG', params: { max: 50 } }],
      ],
      [
        'a wrong type',
        { ...validJob, tags: 'x' },
        [{ field: 'tags', code: 'INVALID_TYPE', params: { expected: 'array' } }],
      ],
    ])('POST /jobs, %s → 422', async (_title, body, details) => {
      expect((await agent().post('/jobs').send(body).expect(422)).body).toEqual(failed(details));
    });

    it.each([
      ['__proto__', '{"company":"A","contact":"a@b.co","tags":[],"__proto__":{"polluted":1}}', 'polluted'],
      [
        'constructor',
        '{"company":"A","contact":"a@b.co","tags":[],"constructor":{"prototype":{"polluted":1}}}',
        'polluted',
      ],
      [
        'salary.__proto__',
        '{"company":"A","contact":"a@b.co","tags":[],"salary":{"min":1,"max":2,"__proto__":{"x":1}}}',
        'x',
      ],
    ])('POST /jobs with a %s key → UNKNOWN_FIELD, prototype untouched', async (field, raw, key) => {
      const res = await agent().post('/jobs').set('content-type', 'application/json').send(raw).expect(422);
      expect(res.body).toEqual(failed([{ field, code: 'UNKNOWN_FIELD' }]));
      expect(Object.prototype).not.toHaveProperty(key);
      expect(({} as Record<string, unknown>)[key]).toBeUndefined();
      expect(Object.keys(Object.prototype)).toEqual([]);
    });

    it.each([
      ['text/plain', 'text/plain', 'hello', [{ field: null, code: 'REQUIRED' }]],
      [
        'urlencoded',
        'application/x-www-form-urlencoded',
        'a=1',
        [...required('company', 'contact', 'tags'), { field: 'a', code: 'UNKNOWN_FIELD' }],
      ],
    ])('POST /jobs with a %s body → 422', async (_title, type, raw, details) => {
      const res = await agent().post('/jobs').set('content-type', type).send(raw).expect(422);
      expect(res.body).toEqual(failed(details));
    });

    it('POST /jobs with no body → 422 REQUIRED at the root', async () => {
      expect((await agent().post('/jobs').expect(422)).body).toEqual(failed([{ field: null, code: 'REQUIRED' }]));
    });

    it.each([
      ['malformed JSON', '{"a":', 'Unexpected end of JSON input'],
      ['null', 'null', `Unexpected token 'n', "null" is not valid JSON`],
      ['a JSON string', '"x"', `Unexpected token '"', ""x"" is not valid JSON`],
      ['a JSON number', '1', `Unexpected token '1', "1" is not valid JSON`],
    ])('POST /jobs with %s → 400 from the body parser, before the pipe', async (_title, raw, message) => {
      const res = await agent().post('/jobs').set('content-type', 'application/json').send(raw).expect(400);
      expect(res.body).toEqual(badRequest(message));
    });

    it('POST /jobs with a body over the 100 kB limit → 413 from the body parser', async () => {
      const res = await agent()
        .post('/jobs')
        .send({ ...validJob, company: 'x'.repeat(200 * 1024) })
        .expect(413);
      expect(res.body).toEqual({ statusCode: 413, message: 'request entity too large' });
    });

    it.each([
      [
        '/jobs?page=0&sort=x',
        [
          { field: 'page', code: 'TOO_SMALL', params: { min: 1 } },
          { field: 'sort', code: 'UNKNOWN_FIELD' },
        ],
      ],
      ['/jobs?page=abc', [{ field: 'page', code: 'INVALID_TYPE', params: { expected: 'number' } }]],
      ['/jobs?page=1&page=2', [{ field: 'page', code: 'INVALID_TYPE', params: { expected: 'number' } }]],
      // A key that is not a plain name is written in brackets (see fieldPath).
      ['/jobs?q[]=x', [{ field: '["q[]"]', code: 'UNKNOWN_FIELD' }]],
      ['/jobs?q[a]=1', [{ field: '["q[a]"]', code: 'UNKNOWN_FIELD' }]],
      ['/jobs?__proto__[x]=1', [{ field: '["__proto__[x]"]', code: 'UNKNOWN_FIELD' }]],
      ['/jobs?constructor=1', [{ field: 'constructor', code: 'UNKNOWN_FIELD' }]],
      ['/jobs?q=' + 'x'.repeat(21), [{ field: 'q', code: 'TOO_LONG', params: { max: 20 } }]],
      ['/items/abc', [{ field: 'id', code: 'INVALID_FORMAT' }]],
      ['/items/12345678901', [{ field: 'id', code: 'TOO_LONG', params: { max: 10 } }]],
    ])('GET %s → 422', async (url, details) => {
      expect((await agent().get(url).expect(422)).body).toEqual(failed(details));
    });

    it('an explicit { schema } reports its own issues', async () => {
      const res = await agent().post('/jobs/schema').send({ n: 'x' }).expect(422);
      expect(res.body).toEqual(failed([{ field: 'n', code: 'INVALID_TYPE', params: { expected: 'number' } }]));
    });

    it('PATCH with an unknown key → 422', async () => {
      const res = await agent().patch('/jobs/1').send({ nope: 1 }).expect(422);
      expect(res.body).toEqual(failed([{ field: 'nope', code: 'UNKNOWN_FIELD' }]));
    });

    it('a response that does not match @Returns → 500, logged without values', async () => {
      const res = await agent().get('/jobs/bad').expect(500);
      expect(res.body).toEqual(internalError);
      expect(messages(logger.error)).toContain(
        'nest-zod-kit: JobsController.get returned a value that does not match @Returns(JobResponse): company REQUIRED',
      );
    });
  });

  describe('edge cases', () => {
    it('the pipe receives the bound schema in ArgumentMetadata.schema', async () => {
      const spy = vi.spyOn(ZodValidationPipe.prototype, 'transform');
      try {
        await agent().post('/jobs').send(validJob).expect(201);
        const body = spy.mock.calls.find(([, metadata]) => metadata.type === 'body');
        expect(body?.[1].schema).toBe(schemaOf(CreateJobRequest));
      } finally {
        spy.mockRestore();
      }
    });

    it('@Returns(null): 204 and the result is dropped', async () => {
      expect((await agent().delete('/jobs/1').expect(204)).text).toBe('');
    });

    it('leaves @Res() routes alone', async () => {
      expect((await agent().get('/jobs/raw').expect(200)).body).toEqual({ raw: true });
    });

    it('has no messages unless they are turned on, whatever Accept-Language says', async () => {
      const res = await agent()
        .post('/jobs')
        .set('Accept-Language', 'bn')
        .send({ ...validJob, company: '' })
        .expect(422);
      expect(res.body).toEqual(failed(required('company')));
    });

    it('reports routes without @Returns (warn by default)', () => {
      expect(collectRouteViolations(app)).toEqual([
        {
          kind: 'missing-returns',
          handler: 'JobsController.health',
          route: 'GET /jobs/health',
          message:
            'GET /jobs/health (JobsController.health) has no @Returns, so its response is not checked and may leak fields. Add @Returns(Dto), @Returns([Dto]) or @Returns(null).',
        },
      ]);
    });
  });
});

describe('options over HTTP', () => {
  const invalid = { company: '', contact: 'a@b.co', tags: [] };

  describe('accepts', () => {
    it("errors: 'all' reports every issue", async () => {
      const app = await createApp({ options: { errors: 'all' } });
      const res = await http(app)
        .post('/jobs')
        .send({ company: 'A', contact: 'a@b.co', tags: [], code: 'ab' })
        .expect(422);
      expect(res.body).toEqual(
        failed([
          { field: 'code', code: 'TOO_SHORT', params: { min: 5 } },
          { field: 'code', code: 'INVALID_FORMAT' },
        ]),
      );
      await app.close();
    });

    it('two apps in one process keep their own options', async () => {
      const strict = await createApp({ options: { status: 400 } });
      const lenient = await createApp();
      expect((await http(strict).post('/jobs').send(invalid).expect(400)).body).toEqual(failed(required('company')));
      expect((await http(lenient).post('/jobs').send(invalid).expect(422)).body).toEqual(failed(required('company')));
      await strict.close();
      await lenient.close();
    });
  });

  describe('rejects', () => {
    it('exceptionFactory returning an HttpException: that exception answers', async () => {
      const app = await createApp({
        options: {
          exceptionFactory: (details, dto) =>
            new BadRequestException({ problem: 'invalid', dto, fields: details.map((detail) => detail.field) }),
        },
      });
      const res = await http(app).post('/jobs').send(invalid).expect(400);
      expect(res.body).toEqual({ problem: 'invalid', dto: 'Nest_CreateJob', fields: ['company'] });
      await app.close();
    });

    it('exceptionFactory returning a plain Error: Nest answers 500', async () => {
      const app = await createApp({ options: { exceptionFactory: () => new Error('nope') } });
      expect((await http(app).post('/jobs').send(invalid).expect(500)).body).toEqual(internalError);
      await app.close();
    });

    it("onMissingSchema: 'warn' starts, and the request still fails closed naming the handler", async () => {
      const app = await createApp({
        options: { onMissingSchema: 'warn', onMissingReturns: 'ignore' },
        controllers: [badController()],
        providers: echoMissingSchema,
      });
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
});

@Controller('server-errors')
class Http_ServerErrorsController {
  @Get('mismatch-array')
  @Returns([MeResponse])
  mismatchArray() {
    return [{ id: 'ok' }, { id: 42 }];
  }

  @Get('async-mismatch')
  @Returns(MeResponse)
  asyncMismatch() {
    return Promise.resolve({ id: null });
  }

  @Get('throws')
  @Returns(MeResponse)
  throws() {
    throw new Error('a bug in the handler');
  }
}

describe('500 responses over HTTP', () => {
  // Nest's own body for an unknown error, byte for byte. Every 500 path answers exactly this.
  const NEST_DEFAULT_500 = '{"statusCode":500,"message":"Internal server error"}';
  const send = {
    get: (path: string) => (agent: Agent) => agent.get(path),
    post: (path: string, body: object) => (agent: Agent) => agent.post(path).send(body),
  };
  const invalidJob = { company: '', contact: 'a@b.co', tags: [] };
  const lenient: AppSetup = {
    options: { onMissingSchema: 'warn', onMissingReturns: 'ignore' },
    controllers: [jobsController(), badController(), Http_ServerErrorsController],
  };

  describe('rejects', () => {
    it.each<[string, AppSetup, (agent: Agent) => PromiseLike<{ status: number; text: string }>]>([
      ['@Returns(Dto) mismatch', lenient, send.get('/jobs/bad')],
      ['@Returns([Dto]) mismatch', lenient, send.get('/server-errors/mismatch-array')],
      ['@Returns mismatch of an async handler', lenient, send.get('/server-errors/async-mismatch')],
      ["MissingSchemaError on @Body() (onMissingSchema: 'warn')", lenient, send.post('/bad', { any: 'thing' })],
      ["MissingSchemaError on @Query('page') (onMissingSchema: 'warn')", lenient, send.get('/bad?page=1')],
      [
        'exceptionFactory returning a plain Error',
        { options: { exceptionFactory: () => new Error('nope') } },
        send.post('/jobs', invalidJob),
      ],
      [
        'exceptionFactory returning a string',
        { options: { exceptionFactory: () => 'nope' } },
        send.post('/jobs', invalidJob),
      ],
      ['a handler throwing a plain Error (Nest itself)', lenient, send.get('/server-errors/throws')],
    ])("%s → 500 with Nest's default body", async (_title, setup, request) => {
      const app = await createApp(setup);
      const res = await request(http(app));
      expect([res.status, res.text]).toEqual([500, NEST_DEFAULT_500]);
      expect(JSON.parse(res.text)).toEqual({ statusCode: 500, message: MESSAGES.UNKNOWN_EXCEPTION_MESSAGE });
      await app.close();
    });
  });
});

describe('inherited controller methods', () => {
  let app: INestApplication;
  beforeAll(async () => {
    app = await createApp({ controllers: [Http_FirstController, Http_SecondController] });
  });
  afterAll(() => app.close());

  describe('accepts', () => {
    it.each(['/first', '/second'])('POST %s → validated by the base class DTO', async (path) => {
      expect((await http(app).post(path).send(validJob).expect(200)).body).toEqual({ id: 'Acme' });
    });
  });

  describe('rejects', () => {
    it.each(['/first', '/second'])('POST %s with an invalid body → 422', async (path) => {
      const res = await http(app).post(path).send({ company: 'X' }).expect(422);
      expect(res.body).toEqual(failed(required('contact', 'tags')));
    });
  });
});

describe('messages.resolveLocale over HTTP', () => {
  describe('edge cases', () => {
    it('a resolveLocale that throws → still 422, in the Accept-Language locale', async () => {
      const app = await createApp({
        options: {
          messages: {
            resolveLocale: () => {
              throw new Error('no session');
            },
          },
        },
      });
      const res = await http(app)
        .post('/jobs')
        .set('Accept-Language', 'bn')
        .send({ company: '', contact: 'a@b.co', tags: [] })
        .expect(422);
      expect(res.body).toEqual({
        error: {
          code: 'VALIDATION_FAILED',
          message: 'কিছু তথ্য সঠিক নয়।',
          details: [{ field: 'company', code: 'REQUIRED', message: 'এই তথ্য দিতে হবে।' }],
        },
      });
      await app.close();
    });
  });
});

/** The `x-count` header, through a custom param decorator. */
const Http_Count = createParamDecorator(
  (_data: unknown, context: ExecutionContext): unknown =>
    context.switchToHttp().getRequest<{ headers: Record<string, unknown> }>().headers['x-count'],
);

@Controller('custom-args')
class Http_CustomArgsController {
  @Get('count')
  @Returns(MeResponse)
  count(@Http_Count({ schema: z.coerce.number().int().min(1) }) count: number) {
    return { id: String(count) };
  }

  @Post('raw')
  @Returns(MeResponse, 200)
  raw(@RawBody({ schema: z.instanceof(Buffer).refine((body) => body.length <= 12, 'BODY_TOO_BIG') }) body: Buffer) {
    return { id: String(body.length) };
  }
}

describe('custom arguments with { schema } over HTTP', () => {
  let app: INestApplication;
  beforeAll(async () => {
    const moduleRef = await compile(appModule({}, [Http_CustomArgsController]));
    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- Nest types its options as a class; a literal is how its docs pass them
    app = moduleRef.createNestApplication({ rawBody: true });
    await app.init();
  });
  afterAll(() => app.close());

  describe('accepts', () => {
    it('createParamDecorator(…)({ schema }) → validated and parsed', async () => {
      expect((await http(app).get('/custom-args/count').set('x-count', '3').expect(200)).body).toEqual({ id: '3' });
    });

    it('@RawBody({ schema }) → validated', async () => {
      const res = await http(app).post('/custom-args/raw').set('content-type', 'application/json').send('{"a":1}');
      expect([res.status, res.body]).toEqual([200, { id: '7' }]);
    });
  });

  describe('rejects', () => {
    it.each([
      ['missing', undefined, [{ field: null, code: 'INVALID_TYPE', params: { expected: 'number' } }]],
      ['zero', '0', [{ field: null, code: 'TOO_SMALL', params: { min: 1 } }]],
      ['not a number', 'x', [{ field: null, code: 'INVALID_TYPE', params: { expected: 'number' } }]],
    ])('createParamDecorator(…)({ schema }), x-count %s → 422', async (_title, header, details) => {
      const request = http(app).get('/custom-args/count');
      const res = await (header === undefined ? request : request.set('x-count', header)).expect(422);
      expect(res.body).toEqual(failed(details));
    });

    it('@RawBody({ schema }) with a body it rejects → 422', async () => {
      const res = await http(app)
        .post('/custom-args/raw')
        .set('content-type', 'application/json')
        .send('{"a":"long enough"}')
        .expect(422);
      expect(res.body).toEqual(failed([{ field: null, code: 'BODY_TOO_BIG' }]));
    });
  });
});

@Dto('Http_ABody')
class Http_ABody {
  @Str({ max: 5 }) a!: string;
}

@Dto('Http_BBody')
class Http_BBody {
  @Str({ max: 5 }) b!: string;
}

/** A generic base: each subclass overrides `create` with its own body type. */
abstract class Http_OverrideBase {
  @Post()
  @Returns(MeResponse, 200)
  create(@Body() body: unknown) {
    return { id: JSON.stringify(body) };
  }
}

@Controller('override-a')
class Http_OverrideA extends Http_OverrideBase {
  @Post()
  @Returns(MeResponse, 200)
  override create(body: Http_ABody) {
    return { id: body.a };
  }
}

@Controller('override-b')
class Http_OverrideB extends Http_OverrideBase {
  @Post()
  @Returns(MeResponse, 200)
  override create(body: Http_BBody) {
    return { id: body.b };
  }
}

/** A controller that is also the base of another one. */
@Controller('concrete-base')
class Http_ConcreteBase {
  @Post()
  @Returns(MeResponse, 200)
  create(@Body() body: Http_ABody) {
    return { id: body.a };
  }
}

@Dto('Http_ABBody')
class Http_ABBody extends Http_ABody {
  @Str({ max: 5 }) b!: string;
}

@Controller('concrete-child')
class Http_ConcreteChild extends Http_ConcreteBase {
  @Post()
  @Returns(MeResponse, 200)
  override create(body: Http_ABBody) {
    return { id: `${body.b}!` };
  }
}

describe('controllers that override an inherited @Body() method', () => {
  const unknownA = failed([
    { field: 'b', code: 'REQUIRED' },
    { field: 'a', code: 'UNKNOWN_FIELD' },
  ]);
  const unknownB = failed([
    { field: 'a', code: 'REQUIRED' },
    { field: 'b', code: 'UNKNOWN_FIELD' },
  ]);

  describe('accepts', () => {
    it.each([
      ['A first', [Http_OverrideA, Http_OverrideB]],
      ['B first', [Http_OverrideB, Http_OverrideA]],
    ])('sibling subclasses (%s) → each validated with its own DTO', async (_title, controllers) => {
      const app = await createApp({ controllers });
      expect((await http(app).post('/override-a').send({ a: 'x' }).expect(200)).body).toEqual({ id: 'x' });
      expect((await http(app).post('/override-b').send({ b: 'y' }).expect(200)).body).toEqual({ id: 'y' });
      await app.close();
    });

    it.each([
      ['base first', [Http_ConcreteBase, Http_ConcreteChild]],
      ['child first', [Http_ConcreteChild, Http_ConcreteBase]],
    ])('a controller and its subclass (%s) → each validated with its own DTO', async (_title, controllers) => {
      const app = await createApp({ controllers });
      expect((await http(app).post('/concrete-base').send({ a: 'x' }).expect(200)).body).toEqual({ id: 'x' });
      const child = await http(app).post('/concrete-child').send({ a: 'x', b: 'y' }).expect(200);
      expect(child.body).toEqual({ id: 'y!' });
      await app.close();
    });
  });

  describe('rejects', () => {
    it.each([
      ['/override-a', { b: 'y' }, unknownB],
      ['/override-b', { a: 'x' }, unknownA],
      ['/concrete-base', { b: 'y' }, unknownB],
      ['/concrete-child', { a: 'x' }, failed([{ field: 'b', code: 'REQUIRED' }])],
    ])("POST %s with the other DTO's body → 422", async (path, body, expected) => {
      const app = await createApp({
        controllers: [Http_OverrideA, Http_OverrideB, Http_ConcreteBase, Http_ConcreteChild],
      });
      expect((await http(app).post(path).send(body).expect(422)).body).toEqual(expected);
      await app.close();
    });
  });
});

const Http_Length = z.string().transform((text) => text.length);

@Controller('pipes-twice')
@UsePipes(ZodValidationPipe)
class Http_PipesTwiceController {
  @Get('echo')
  @UsePipes(ZodValidationPipe)
  @Header('content-type', 'text/plain')
  echo(@Query('n', { schema: Http_Length }) n: number, @Query('m', { schema: Http_Length }) m: number) {
    return `${String(n)},${String(m)}`;
  }
}

describe('ZodValidationPipe twice on one argument over HTTP', () => {
  describe('accepts', () => {
    it('the module’s pipe + @UsePipes(ZodValidationPipe) on class and method → a number output is not parsed again', async () => {
      const app = await createApp({ controllers: [Http_PipesTwiceController] });
      const res = await http(app).get('/pipes-twice/echo?n=abc&m=3').expect(200);
      expect(res.text).toBe('3,1');
      await app.close();
    });

    it('useGlobalPipes(new ZodValidationPipe(options)) next to the module’s → not parsed again either', async () => {
      const moduleRef = await compile(appModule({}, [Http_PipesTwiceController]));
      const app = moduleRef.createNestApplication();
      app.useGlobalPipes(new ZodValidationPipe(app.get(NEST_ZOD_OPTIONS)));
      await app.init();
      expect((await http(app).get('/pipes-twice/echo?n=abcd&m=ab').expect(200)).text).toBe('4,2');
      await app.close();
    });
  });

  describe('accepts (an APP_PIPE of the project)', () => {
    it.each<[string, (pipe: Provider) => Type]>([
      [
        'in the root module, which Nest runs before the module’s (regression: 422)',
        (pipe) => {
          @Module({ imports: [NestZodModule.forRoot()], controllers: [Http_PipesTwiceController], providers: [pipe] })
          class Http_RootPipeModule {}
          return Http_RootPipeModule;
        },
      ],
      [
        'in a module imported after NestZodModule',
        (pipe) => {
          @Module({ providers: [pipe] })
          class Http_FeaturePipeModule {}
          @Module({
            imports: [NestZodModule.forRoot(), Http_FeaturePipeModule],
            controllers: [Http_PipesTwiceController],
          })
          class Http_FeatureRootModule {}
          return Http_FeatureRootModule;
        },
      ],
    ])('%s → a number output is not parsed again', async (_title, rootModule) => {
      const app = await startApp(rootModule({ provide: APP_PIPE, useClass: ZodValidationPipe }));
      expect((await http(app).get('/pipes-twice/echo?n=abc&m=ab').expect(200)).text).toBe('3,2');
      await http(app).get('/pipes-twice/echo?n=abc&m=a&m=b').expect(422);
      await app.close();
    });
  });

  describe('accepts (every setup at once)', () => {
    it('APP_PIPEs in the root module and in feature modules before and after NestZodModule, useGlobalPipes and @UsePipes → parsed once', async () => {
      const pipe = { provide: APP_PIPE, useClass: ZodValidationPipe };
      @Module({ providers: [pipe] })
      class Http_BeforeModule {}
      @Module({ providers: [pipe] })
      class Http_AfterModule {}
      @Module({
        imports: [Http_BeforeModule, NestZodModule.forRoot(), Http_AfterModule],
        controllers: [Http_PipesTwiceController],
        providers: [pipe],
      })
      class Http_AllPipesModule {}
      const moduleRef = await compile(Http_AllPipesModule);
      const app = moduleRef.createNestApplication();
      app.useGlobalPipes(new ZodValidationPipe(app.get(NEST_ZOD_OPTIONS)));
      await app.init();
      const answers = await Promise.all([
        http(app).get('/pipes-twice/echo?n=abc&m=ab'),
        http(app).get('/pipes-twice/echo?n=abc&m=a&m=b'),
      ]);
      await app.close();
      expect(answers.map((res) => [res.status, res.status === 200 ? res.text : res.body])).toStrictEqual([
        [200, '3,2'],
        [422, failed([{ field: null, code: 'INVALID_TYPE', params: { expected: 'string' } }])],
      ]);
    });
  });

  describe('rejects', () => {
    it('invalid input → still rejected, once', async () => {
      const app = await createApp({ controllers: [Http_PipesTwiceController] });
      const res = await http(app).get('/pipes-twice/echo?n=abc&m=a&m=b').expect(422);
      expect(res.body).toStrictEqual(failed([{ field: null, code: 'INVALID_TYPE', params: { expected: 'string' } }]));
      await app.close();
    });
  });
});

const Http_bodies: WeakRef<object>[] = [];
let Http_timer: ReturnType<typeof setInterval> | undefined;

@Controller('retained')
@UsePipes(ZodValidationPipe)
class Http_RetainedController {
  @Post()
  @Returns(null)
  create(@Body() body: CreateJobRequest) {
    Http_bodies.push(new WeakRef(body));
    // A long-lived timer started by a request (a keep-alive socket, a cache TTL) keeps the
    // request's async context, and so its AsyncLocalStorage store, alive.
    Http_timer ??= setInterval(() => undefined, 1_000_000);
  }
}

describe('the request scope over HTTP', () => {
  describe('edge cases', () => {
    it('keeps no parsed body alive after the request, even with a timer the request started (regression: kept)', async () => {
      setFlagsFromString('--expose-gc');
      const gc = runInNewContext('gc') as () => void;
      const app = await createApp({ controllers: [Http_RetainedController] });
      for (let index = 0; index < 3; index += 1) await http(app).post('/retained').send(validJob).expect(204);
      await app.close();
      for (let round = 0; round < 3; round += 1) {
        await new Promise((resolve) => setImmediate(resolve));
        gc();
      }
      clearInterval(Http_timer);
      expect(Http_bodies.map((body) => body.deref() !== undefined)).toStrictEqual([false, false, false]);
    });
  });
});
