import 'reflect-metadata';
import {
  type CallHandler,
  Controller,
  Delete,
  type ExecutionContext,
  Get,
  HttpException,
  type INestApplication,
  Injectable,
  IntrinsicException,
  Logger,
  type MessageEvent,
  Module,
  type NestInterceptor,
  NotFoundException,
  Redirect,
  RequestMethod,
  Res,
  Sse,
  StreamableFile,
  UseInterceptors,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Readable, Transform } from 'node:stream';
import { lastValueFrom, map, type Observable, of } from 'rxjs';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ArrayOf, Dto, Nested, Optional, Str } from '../../src/core/index.js';
import { NestZodModule, Returns, ReturnsMismatchError, type ReturnsSpec } from '../../src/nest/index.js';
import { keepAllowlistInnermost, ResponseAllowlistInterceptor } from '../../src/nest/response-interceptor.js';
import { rememberRoute } from '../../src/nest/routes.js';
import { collectRouteViolations } from '../../src/testing/index.js';
import {
  appModule,
  compile,
  contextOf,
  createApp,
  handle,
  http,
  messages,
  methodOf,
  recordingLogger,
  startApp,
} from './fixtures.js';

@Dto('Interceptor_Item')
export class Interceptor_Item {
  @Str({ max: 10 }) name!: string;
}

@Dto('Interceptor_Order')
export class Interceptor_Order {
  @Str({ max: 10 }) id!: string;
  @Nested(() => Interceptor_Item) item!: Interceptor_Item;
  @ArrayOf(Nested(() => Interceptor_Item), { max: 5 }) items!: Interceptor_Item[];
  @Optional() @Nested(() => Interceptor_Item) extra?: Interceptor_Item | null;
}

/** Every chunk of an async iterable (what `Array.fromAsync` does, outside the es2023 lib). */
async function collect(iterable: AsyncIterable<unknown>): Promise<unknown[]> {
  const chunks: unknown[] = [];
  for await (const chunk of iterable) chunks.push(chunk);
  return chunks;
}

/** A web ReadableStream of `chunks` (what `ReadableStream.from` does, outside the es2023 lib). */
function webStreamOf(chunks: readonly unknown[]): ReadableStream<unknown> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

const item = (name: string) => ({ name, secret: `${name}-secret` });

interface RawResponse {
  json(body: unknown): void;
  status(code: number): void;
}

@Controller('interceptor')
export class Interceptor_Controller {
  @Get('object')
  @Returns(Interceptor_Order)
  object() {
    return { id: 'o1', passwordHash: 'x', item: item('a'), items: [item('b'), item('c')], extra: null };
  }

  @Get('array')
  @Returns([Interceptor_Item])
  array() {
    return [item('a'), item('b')];
  }

  @Get('empty-array')
  @Returns([Interceptor_Item])
  emptyArray() {
    return [];
  }

  @Delete('none')
  @Returns(null)
  none() {
    return item('dropped');
  }

  @Get('mismatch')
  @Returns(Interceptor_Order)
  mismatch() {
    return { id: 'value-not-logged', item: { name: 42 }, extra: 'also-not-logged' };
  }

  @Get('mismatch-array')
  @Returns([Interceptor_Item])
  mismatchArray() {
    return [item('ok'), { name: ['secret-array-value'] }];
  }

  @Get('mismatch-root')
  @Returns(Interceptor_Item)
  mismatchRoot() {
    return 'not-an-object';
  }

  @Get('file')
  @Returns(Interceptor_Item)
  file() {
    return new StreamableFile(Buffer.from('file-content'));
  }

  @Get('raw')
  @Returns(Interceptor_Item)
  raw(@Res() res: RawResponse) {
    res.json(item('raw'));
  }

  @Get('passthrough')
  @Returns(Interceptor_Item)
  passthrough(@Res({ passthrough: true }) res: RawResponse) {
    res.status(203);
    return item('pass');
  }

  @Sse('sse')
  sse(): Observable<MessageEvent> {
    return of({ data: item('first') }, { data: item('second') });
  }

  @Get('async')
  @Returns(Interceptor_Item)
  async later() {
    await Promise.resolve();
    return item('async');
  }

  @Get('observable')
  @Returns(Interceptor_Item)
  observable() {
    return of(item('once'));
  }

  @Get('observable-many')
  @Returns(Interceptor_Item)
  observableMany() {
    return of(item('first'), item('last'));
  }

  @Get('throws')
  @Returns(Interceptor_Item)
  throws() {
    throw new NotFoundException('Nothing here');
  }

  @Get('unchecked')
  unchecked() {
    return item('unchecked');
  }
}

class Interceptor_Plain {
  plain() {
    return item('plain');
  }

  redirect() {
    return { url: '/elsewhere' };
  }

  events() {
    return { data: item('event') };
  }
}
Sse('events')(Interceptor_Plain.prototype, 'events', { value: methodOf(Interceptor_Plain, 'events') });
Redirect('/default')(Interceptor_Plain.prototype, 'redirect', {
  value: methodOf(Interceptor_Plain, 'redirect'),
});

const plain = methodOf(Interceptor_Plain, 'plain');
const allowlist = (dto: ReturnsSpec['dto'] = Interceptor_Item, isArray = false) =>
  new ResponseAllowlistInterceptor({ dto, isArray });
const run = (interceptor: { intercept: ResponseAllowlistInterceptor['intercept'] }, value: unknown, handler = plain) =>
  lastValueFrom(interceptor.intercept(contextOf('http', Interceptor_Plain, handler), handle(of(value))));

describe('ResponseAllowlistInterceptor (@Returns, unit)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('accepts', () => {
    it.each(['rpc', 'ws', 'graphql'])('%s → the handler observable itself', (type) => {
      const source = of(item('x'));
      expect(allowlist().intercept(contextOf(type, Interceptor_Plain, plain), handle(source))).toBe(source);
    });

    it('@Returns(Dto) → the parsed value, unknown keys stripped', async () => {
      expect(await run(allowlist(), item('x'))).toEqual({ name: 'x' });
    });

    it('@Returns([Dto]) → each item parsed', async () => {
      expect(await run(allowlist(Interceptor_Item, true), [item('a'), item('b')])).toEqual([
        { name: 'a' },
        { name: 'b' },
      ]);
    });
  });

  describe('rejects', () => {
    it('a value that does not match → ReturnsMismatchError (not an HttpException), logged without values', async () => {
      const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const thrown: unknown = await run(allowlist(), { name: ['value-not-logged'] }).catch((caught: unknown) => caught);
      const message =
        'nest-zod-kit: Interceptor_Plain.plain returned a value that does not match @Returns(Interceptor_Item): name INVALID_TYPE';
      expect(thrown).toBeInstanceOf(ReturnsMismatchError);
      expect(thrown).toBeInstanceOf(IntrinsicException);
      expect(thrown).not.toBeInstanceOf(HttpException);
      expect(thrown).toMatchObject({
        handler: 'Interceptor_Plain.plain',
        expected: 'Interceptor_Item',
        issues: 'name INVALID_TYPE',
        message,
      });
      expect(log.mock.calls).toEqual([[message]]);
    });

    it('more than 10 issues → the first 10 and "… and N more"', async () => {
      vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const items = Array.from({ length: 12 }, () => ({ name: 42 }));
      const thrown = (await run(allowlist(Interceptor_Item, true), items).catch(
        (caught: unknown) => caught,
      )) as ReturnsMismatchError;
      const listed = Array.from({ length: 10 }, (_, index) => `${String(index)}.name INVALID_TYPE`).join(', ');
      expect(thrown.issues).toBe(`${listed} … and 2 more`);
    });
  });

  describe('edge cases', () => {
    it('@Returns(null) → undefined, whatever the handler returned', async () => {
      expect(await run(allowlist(null), item('x'))).toBeUndefined();
    });

    it.each<[string, () => unknown]>([
      ['a StreamableFile', () => new StreamableFile(Buffer.from('x'))],
      ['a Node Readable of bytes (not in object mode)', () => Readable.from(Buffer.from('a'), { objectMode: false })],
      ['a web Response', () => new Response('x')],
    ])('%s (bytes) → the same instance, unparsed', async (_title, make) => {
      const value = make();
      expect(await run(allowlist(), value)).toBe(value);
    });

    it.each<[string, () => AsyncIterable<unknown>]>([
      [
        'an async generator',
        () =>
          (async function* () {
            yield await Promise.resolve(item('a'));
            yield 'text';
          })(),
      ],
      ['an object-mode Readable', () => Readable.from([item('a'), 'text'])],
      [
        'a web ReadableStream',
        () =>
          new ReadableStream({
            start(controller) {
              controller.enqueue(item('a'));
              controller.enqueue('text');
              controller.close();
            },
          }),
      ],
    ])('%s → another stream, each object chunk parsed (regression: sent as it was)', async (_title, make) => {
      const value = make();
      const sent = (await run(allowlist(), value)) as AsyncIterable<unknown>;
      expect(sent).not.toBe(value);
      expect(await collect(sent)).toStrictEqual([{ name: 'a' }, 'text']);
    });

    it.each([
      ['@Returns(Dto)', false],
      ['@Returns([Dto])', true],
    ])('%s on a stream → an array chunk is parsed as Dto[], any other chunk as one Dto', async (_title, isArray) => {
      const value = Readable.from([[item('a'), item('b')], item('c')]);
      const sent = (await run(allowlist(Interceptor_Item, isArray), value)) as AsyncIterable<unknown>;
      expect(await collect(sent)).toStrictEqual([[{ name: 'a' }, { name: 'b' }], { name: 'c' }]);
    });

    it.each<[string, () => unknown, (sent: unknown) => boolean]>([
      ['an object-mode Readable', () => Readable.from([item('a')]), (sent) => sent instanceof Readable],
      ['a web ReadableStream', () => webStreamOf([item('a')]), (sent) => sent instanceof ReadableStream],
    ])('%s → still one after the check (regression: a plain async iterable)', async (_title, make, kind) => {
      expect(kind(await run(allowlist(), make()))).toBe(true);
    });

    it('an array chunk that does not match → named as [Dto] in the error', async () => {
      const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const sent = (await run(allowlist(), Readable.from([[{ name: 42 }]]))) as AsyncIterable<unknown>;
      await collect(sent).catch(() => undefined);
      expect(log.mock.calls).toStrictEqual([
        [
          'nest-zod-kit: Interceptor_Plain.plain returned a value that does not match @Returns([Interceptor_Item]): 0.name INVALID_TYPE',
        ],
      ]);
    });

    it('a chunk that does not match → the read rejects with ReturnsMismatchError, logged', async () => {
      const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const sent = (await run(allowlist(), Readable.from([item('a'), { name: 42 }]))) as AsyncIterable<unknown>;
      const thrown = await collect(sent).catch((caught: unknown) => caught);
      const message =
        'nest-zod-kit: Interceptor_Plain.plain returned a value that does not match @Returns(Interceptor_Item): name INVALID_TYPE';
      expect([thrown instanceof ReturnsMismatchError, log.mock.calls]).toStrictEqual([true, [[message]]]);
    });

    it('an async iterable that is also a thenable (a Mongoose query) → parsed like its value', async () => {
      vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const query = Object.assign(Promise.resolve(item('x')), { [Symbol.asyncIterator]: () => undefined });
      const thrown = await run(allowlist(), query).catch((caught: unknown) => caught);
      expect(thrown).toBeInstanceOf(ReturnsMismatchError);
    });

    it('a @Redirect() handler → the redirect target, unparsed', async () => {
      const value = { url: '/elsewhere', extra: 1 };
      expect(await run(allowlist(), value, methodOf(Interceptor_Plain, 'redirect'))).toBe(value);
    });

    it('an @Sse() handler → the handler observable itself (events are not parsed)', () => {
      const source = of({ data: item('x') });
      const context = contextOf('http', Interceptor_Plain, methodOf(Interceptor_Plain, 'events'));
      expect(allowlist().intercept(context, handle(source))).toBe(source);
    });

    it('a handler a decorator renamed → looked up by the method name the binder found', async () => {
      class Interceptor_Renamed {
        raw(@Res() _res: unknown) {
          return undefined;
        }
      }
      const renamed = Object.defineProperty(() => undefined, 'name', { value: 'traced' });
      Reflect.defineProperty(Interceptor_Renamed.prototype, 'raw', { value: renamed });
      const route = { controller: Interceptor_Renamed, method: 'raw', handler: renamed };
      rememberRoute({ ...route, verb: RequestMethod.GET, name: 'Interceptor_Renamed.raw', endpoint: 'GET /raw' });
      const context = contextOf('http', Interceptor_Renamed, renamed);
      expect(await lastValueFrom(allowlist().intercept(context, handle(of(undefined))))).toBeUndefined();
    });

    it('the plan is worked out once per controller class', async () => {
      const interceptor = allowlist();
      class Interceptor_Cached {
        plain() {
          return item('x');
        }
      }
      const context = contextOf('http', Interceptor_Cached, methodOf(Interceptor_Cached, 'plain'));
      expect(await lastValueFrom(interceptor.intercept(context, handle(of(item('x')))))).toEqual({ name: 'x' });
      Redirect('/now')(Interceptor_Cached.prototype, 'plain', { value: methodOf(Interceptor_Cached, 'plain') });
      expect(await lastValueFrom(interceptor.intercept(context, handle(of(item('x')))))).toEqual({ name: 'x' });
    });
  });
});

describe('keepAllowlistInnermost', () => {
  const envelope = { intercept: (_context: unknown, next: CallHandler) => next.handle() };

  /** A fresh handler with `@UseInterceptors(...)` applied in this order (bottom-up). */
  function handlerWith(...applied: unknown[][]): object {
    class Interceptor_Host {
      method() {
        return undefined;
      }
    }
    const descriptor = { value: methodOf(Interceptor_Host, 'method') };
    for (const interceptors of applied) {
      Reflect.defineMetadata(
        '__interceptors__',
        [...((Reflect.getMetadata('__interceptors__', descriptor.value) ?? []) as unknown[]), ...interceptors],
        descriptor.value,
      );
    }
    return descriptor.value;
  }

  describe('accepts', () => {
    it('@UseInterceptors() above @Returns → the allowlist moves last (innermost)', () => {
      const spec: ReturnsSpec = { dto: Interceptor_Item, isArray: false };
      const own = new ResponseAllowlistInterceptor(spec);
      const handler = handlerWith([own], [envelope]);
      keepAllowlistInnermost(handler, spec);
      expect(Reflect.getMetadata('__interceptors__', handler)).toEqual([envelope, own]);
    });

    it('already last → the metadata is not rewritten', () => {
      const spec: ReturnsSpec = { dto: Interceptor_Item, isArray: false };
      const handler = handlerWith([envelope], [new ResponseAllowlistInterceptor(spec)]);
      const before: unknown = Reflect.getMetadata('__interceptors__', handler);
      keepAllowlistInnermost(handler, spec);
      expect(Reflect.getMetadata('__interceptors__', handler)).toBe(before);
    });
  });

  describe('edge cases', () => {
    it('@Returns twice → only the allowlist of the spec in force is kept', () => {
      const first: ReturnsSpec = { dto: Interceptor_Item, isArray: false };
      const second: ReturnsSpec = { dto: Interceptor_Item, isArray: true };
      const kept = new ResponseAllowlistInterceptor(second);
      const handler = handlerWith([new ResponseAllowlistInterceptor(first)], [kept], [envelope]);
      keepAllowlistInnermost(handler, second);
      expect(Reflect.getMetadata('__interceptors__', handler)).toEqual([envelope, kept]);
    });

    it('no allowlist in the metadata (written by hand) → one is added last', () => {
      const spec: ReturnsSpec = { dto: null, isArray: false };
      const handler = handlerWith([envelope]);
      keepAllowlistInnermost(handler, spec);
      const after = Reflect.getMetadata('__interceptors__', handler) as unknown[];
      expect(after[0]).toBe(envelope);
      expect(after[1]).toBeInstanceOf(ResponseAllowlistInterceptor);
      expect((after[1] as ResponseAllowlistInterceptor).spec).toBe(spec);
    });
  });
});

describe('@Returns over HTTP', () => {
  const logger = recordingLogger();
  let app: INestApplication;

  beforeAll(async () => {
    app = await createApp({ controllers: [Interceptor_Controller], logger, options: { onMissingReturns: 'ignore' } });
  });
  afterAll(() => app.close());
  afterEach(() => {
    logger.error.mockClear();
  });

  describe('accepts', () => {
    it.each<[string, unknown]>([
      ['/interceptor/object', { id: 'o1', item: { name: 'a' }, items: [{ name: 'b' }, { name: 'c' }], extra: null }],
      ['/interceptor/array', [{ name: 'a' }, { name: 'b' }]],
      ['/interceptor/empty-array', []],
      ['/interceptor/async', { name: 'async' }],
      ['/interceptor/observable', { name: 'once' }],
      ['/interceptor/observable-many', { name: 'last' }],
    ])('GET %s → 200 %j (undeclared keys stripped at every level)', async (path, body) => {
      const res = await http(app).get(path).expect(200);
      expect(res.body).toEqual(body);
    });

    it('@Returns(null) → 204 and the result is dropped', async () => {
      const res = await http(app).delete('/interceptor/none').expect(204);
      expect(res.text).toBe('');
    });

    it('a route without @Returns → its value as it is', async () => {
      expect((await http(app).get('/interceptor/unchecked').expect(200)).body).toEqual(item('unchecked'));
    });
  });

  describe('rejects', () => {
    it.each<[string, string]>([
      [
        '/interceptor/mismatch',
        'nest-zod-kit: Interceptor_Controller.mismatch returned a value that does not match @Returns(Interceptor_Order): item.name INVALID_TYPE, items REQUIRED, extra INVALID_TYPE',
      ],
      [
        '/interceptor/mismatch-array',
        'nest-zod-kit: Interceptor_Controller.mismatchArray returned a value that does not match @Returns([Interceptor_Item]): 1.name INVALID_TYPE',
      ],
      [
        '/interceptor/mismatch-root',
        'nest-zod-kit: Interceptor_Controller.mismatchRoot returned a value that does not match @Returns(Interceptor_Item): (root) INVALID_TYPE',
      ],
    ])('GET %s → 500, logged by path and code only', async (path, logged) => {
      const res = await http(app).get(path).expect(500);
      expect(res.text).toBe('{"statusCode":500,"message":"Internal server error"}');
      expect(messages(logger.error)).toEqual([logged]);
      expect(logged).not.toMatch(/not-logged|secret-array-value|not-an-object|42/);
    });

    it('a handler that throws an HttpException → that exception, unchanged', async () => {
      const res = await http(app).get('/interceptor/throws').expect(404);
      expect(res.body).toEqual({ statusCode: 404, message: 'Nothing here', error: 'Not Found' });
      expect(new NotFoundException('Nothing here')).toBeInstanceOf(HttpException);
    });
  });

  describe('edge cases', () => {
    it('a StreamableFile passes through', async () => {
      const res = await http(app)
        .get('/interceptor/file')
        .buffer(true)
        .parse((response, callback) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => {
            callback(null, Buffer.concat(chunks).toString());
          });
        })
        .expect(200);
      expect(res.body).toBe('file-content');
      expect(res.headers['content-type']).toBe('application/octet-stream');
    });

    it('@Res() without passthrough → the handler writes the response, nothing is stripped', async () => {
      expect((await http(app).get('/interceptor/raw').expect(200)).body).toEqual(item('raw'));
    });

    it('@Res({ passthrough: true }) → still stripped, with the status the handler set', async () => {
      expect((await http(app).get('/interceptor/passthrough').expect(203)).body).toEqual({ name: 'pass' });
    });

    it('@Sse() → events are streamed unchanged', async () => {
      const res = await http(app).get('/interceptor/sse').expect(200);
      expect(res.headers['content-type']).toMatch(/^text\/event-stream/);
      expect(res.text).toContain(`data: ${JSON.stringify(item('first'))}`);
      expect(res.text).toContain(`data: ${JSON.stringify(item('second'))}`);
    });
  });
});

/** What a project's response envelope looks like. */
@Injectable()
class Interceptor_Envelope implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(map((data: unknown) => ({ data })));
  }
}

@Controller('enveloped')
class Interceptor_EnvelopedController {
  @Get('above')
  @UseInterceptors(Interceptor_Envelope)
  @Returns(Interceptor_Item)
  above() {
    return item('above');
  }

  @Get('below')
  @Returns(Interceptor_Item)
  @UseInterceptors(Interceptor_Envelope)
  below() {
    return item('below');
  }

  @Get('plain')
  @Returns(Interceptor_Item)
  plain() {
    return item('plain');
  }
}

@Controller('enveloped-class')
@UseInterceptors(Interceptor_Envelope)
class Interceptor_EnvelopedClassController {
  @Get()
  @Returns([Interceptor_Item])
  list() {
    return [item('a')];
  }
}

@Module({ providers: [{ provide: APP_INTERCEPTOR, useClass: Interceptor_Envelope }] })
class Interceptor_EnvelopeModule {}

describe('@Returns with response-wrapping interceptors', () => {
  const controllers = [Interceptor_EnvelopedController, Interceptor_EnvelopedClassController];

  describe('accepts', () => {
    it.each([
      ['@UseInterceptors(Envelope) above @Returns', '/enveloped/above', { data: { name: 'above' } }],
      ['@UseInterceptors(Envelope) below @Returns', '/enveloped/below', { data: { name: 'below' } }],
      ['@UseInterceptors(Envelope) on the controller', '/enveloped-class', { data: [{ name: 'a' }] }],
    ])('%s → the handler result is checked, then wrapped', async (_title, path, body) => {
      const app = await createApp({ controllers });
      expect((await http(app).get(path).expect(200)).body).toEqual(body);
      await app.close();
    });

    it('useGlobalInterceptors(Envelope) → checked, then wrapped', async () => {
      const moduleRef = await compile(appModule({}, controllers));
      const app = moduleRef.createNestApplication();
      app.useGlobalInterceptors(new Interceptor_Envelope());
      await app.init();
      expect((await http(app).get('/enveloped/plain').expect(200)).body).toEqual({ data: { name: 'plain' } });
      expect((await http(app).get('/enveloped/above').expect(200)).body).toEqual({ data: { data: { name: 'above' } } });
      await app.close();
    });

    it('APP_INTERCEPTOR in a module imported after NestZodModule → checked, then wrapped', async () => {
      @Module({ imports: [NestZodModule.forRoot(), Interceptor_EnvelopeModule], controllers })
      class Interceptor_RootModule {}
      const app = await startApp(Interceptor_RootModule);
      expect((await http(app).get('/enveloped/plain').expect(200)).body).toEqual({ data: { name: 'plain' } });
      await app.close();
    });
  });
});

/** Pipes a checked stream into CSV-like lines, as `csv-stringify` does: it needs the real stream. */
@Injectable()
class Interceptor_PipeLines implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      map((value: unknown) => {
        if (value instanceof Readable) {
          return value.pipe(
            new Transform({
              writableObjectMode: true,
              transform(row: Record<string, unknown>, _encoding, callback) {
                callback(null, `${Object.values(row).join(',')}\n`);
              },
            }),
          );
        }
        if (value instanceof ReadableStream) {
          return value.pipeThrough(
            new TransformStream<unknown, string>({
              transform: (row, controller) => {
                controller.enqueue(`${Object.values(row as object).join(',')}\n`);
              },
            }),
          );
        }
        return `not a stream: ${String(value)}`;
      }),
    );
  }
}

@Controller('streams')
class Interceptor_StreamsController {
  @Get('readable')
  @Returns(Interceptor_Item)
  readable(): Readable {
    return Readable.from(['a', 'b']);
  }

  @Get('generator')
  @Returns(Interceptor_Item)
  async *generator() {
    await Promise.resolve();
    yield item('a');
    yield item('b');
  }

  @Get('object-readable')
  @Returns(Interceptor_Item)
  objectReadable(): Readable {
    return Readable.from([item('a'), item('b')]);
  }

  @Get('web-stream')
  @Returns(Interceptor_Item)
  webStream(): ReadableStream {
    return webStreamOf([item('a'), item('b')]);
  }

  @Get('batches')
  @Returns([Interceptor_Item])
  async *batches() {
    await Promise.resolve();
    yield [item('a'), item('b')];
    yield [item('c')];
  }

  @Get('list-singles')
  @Returns([Interceptor_Item])
  async *listSingles() {
    await Promise.resolve();
    yield item('a');
    yield item('b');
  }

  @Get('single-batch')
  @Returns(Interceptor_Item)
  async *singleBatch() {
    await Promise.resolve();
    yield [item('a'), item('b')];
  }

  @Get('piped-readable')
  @UseInterceptors(Interceptor_PipeLines)
  @Returns(Interceptor_Item)
  pipedReadable(): Readable {
    return Readable.from([item('a'), item('b')]);
  }

  @Get('piped-web-stream')
  @UseInterceptors(Interceptor_PipeLines)
  @Returns(Interceptor_Item)
  pipedWebStream(): ReadableStream {
    return webStreamOf([item('a')]);
  }

  @Get('mismatch-first')
  @Returns(Interceptor_Item)
  async *mismatchFirst() {
    await Promise.resolve();
    yield { name: 42, secret: 'not-sent' };
  }

  @Get('mismatch-later')
  @Returns(Interceptor_Item)
  async *mismatchLater() {
    await Promise.resolve();
    try {
      yield item('a');
      yield { name: 42, secret: 'not-sent' };
      yield item('never');
    } finally {
      Interceptor_stopped.push('mismatch-later');
    }
  }

  @Get('file')
  file(): StreamableFile {
    return new StreamableFile(Buffer.from('file'));
  }

  @Get('returns-readable')
  @Returns(Interceptor_Item)
  returnsReadable() {
    return Readable.from(['raw']);
  }

  @Get('redirect')
  @Redirect('/target', 302)
  redirect() {
    return { url: '/elsewhere' };
  }

  @Get('redirect-default')
  @Redirect('/target', 301)
  redirectDefault() {
    return undefined;
  }

  @Get('redirect-returns')
  @Redirect('/target', 302)
  @Returns(Interceptor_Item)
  redirectReturns() {
    return { url: '/elsewhere' };
  }

  @Sse('events-returns')
  @Returns(Interceptor_Item)
  eventsReturns(): Observable<MessageEvent> {
    return of({ data: item('first') }, { data: item('second') });
  }
}

const NDJSON = 'application/x-ndjson';

/** The routes whose generator ran its `finally` (it was stopped or ended). */
const Interceptor_stopped: string[] = [];

describe('@Returns and streamed or redirected responses over HTTP', () => {
  const logger = recordingLogger();
  let app: INestApplication;
  beforeAll(async () => {
    app = await createApp({
      controllers: [Interceptor_StreamsController],
      options: { onMissingReturns: 'throw' },
      logger,
    });
  });
  afterAll(() => app.close());
  afterEach(() => {
    logger.error.mockClear();
  });

  describe('accepts', () => {
    it('streamed routes with @Returns, a StreamableFile and redirects: the app starts with onMissingReturns: throw', () => {
      expect(collectRouteViolations(app)).toEqual([]);
    });

    it.each([
      ['a Readable of strings', '/streams/readable', 'ab', 'text/plain; charset=utf-8'],
      ['an async generator (regression: sent unchecked)', '/streams/generator', '{"name":"a"}\n{"name":"b"}\n', NDJSON],
      ['an object-mode Readable', '/streams/object-readable', '{"name":"a"}\n{"name":"b"}\n', NDJSON],
      ['a web ReadableStream', '/streams/web-stream', '{"name":"a"}\n{"name":"b"}\n', NDJSON],
      ['@Returns([Dto]): batches', '/streams/batches', '[{"name":"a"},{"name":"b"}]\n[{"name":"c"}]\n', NDJSON],
      [
        '@Returns([Dto]): one item per chunk (regression: 500)',
        '/streams/list-singles',
        '{"name":"a"}\n{"name":"b"}\n',
        NDJSON,
      ],
      ['@Returns(Dto): a batch chunk', '/streams/single-batch', '[{"name":"a"},{"name":"b"}]\n', NDJSON],
      [
        'a Readable an interceptor pipes (regression: not a stream)',
        '/streams/piped-readable',
        'a\nb\n',
        'application/octet-stream',
      ],
      [
        'a ReadableStream an interceptor pipes through',
        '/streams/piped-web-stream',
        'a\n',
        'text/plain; charset=utf-8',
      ],
      ['a StreamableFile, no @Returns', '/streams/file', 'file', 'application/octet-stream'],
      ['a Readable of strings from a @Returns route', '/streams/returns-readable', 'raw', 'text/plain; charset=utf-8'],
    ])('%s → each chunk checked, undeclared keys stripped', async (_title, path, text, type) => {
      const res = await http(app).get(path).buffer(true).parse(textOf).expect(200);
      expect([res.body, res.headers['content-type']]).toStrictEqual([text, type]);
    });

    it('@Sse() with @Returns → every event streamed unchanged, none is parsed', async () => {
      const res = await http(app).get('/streams/events-returns').expect(200);
      expect([res.headers['content-type'], res.text]).toStrictEqual([
        'text/event-stream',
        `\nid: 1\ndata: ${JSON.stringify(item('first'))}\n\nid: 2\ndata: ${JSON.stringify(item('second'))}\n\n`,
      ]);
    });

    it.each([
      ['the URL the handler returned', '/streams/redirect', 302, '/elsewhere'],
      ['the default URL', '/streams/redirect-default', 301, '/target'],
      ['@Returns on a @Redirect() route: the result is not checked', '/streams/redirect-returns', 302, '/elsewhere'],
    ])('@Redirect(), %s', async (_title, path, status, location) => {
      const res = await http(app).get(path).redirects(0).expect(status);
      expect(res.headers.location).toBe(location);
    });
  });

  describe('rejects', () => {
    const logged =
      'nest-zod-kit: Interceptor_StreamsController.%s returned a value that does not match @Returns(Interceptor_Item): name INVALID_TYPE';

    it("the first chunk does not match → 500 with Nest's default body, logged once, nothing of the chunk sent", async () => {
      const res = await http(app).get('/streams/mismatch-first').expect(500);
      expect([res.body, messages(logger.error)]).toStrictEqual([
        { statusCode: 500, message: 'Internal server error' },
        [logged.replace('%s', 'mismatchFirst')],
      ]);
    });

    it('a later chunk does not match → the response is cut off after the chunks sent, the generator stopped', async () => {
      const listening = await createApp({ controllers: [Interceptor_StreamsController], logger });
      await listening.listen(0, '127.0.0.1');
      const response = await fetch(`${await listening.getUrl()}/streams/mismatch-later`);
      const text = await response.text().catch((error: unknown) => error);
      expect([response.status, text instanceof Error, messages(logger.error)]).toStrictEqual([
        200,
        true,
        [logged.replace('%s', 'mismatchLater')],
      ]);
      expect(Interceptor_stopped).toContain('mismatch-later');
      await listening.close();
    });
  });
});

/** Reads a response body as text (supertest leaves streams it does not know unparsed). */
function textOf(
  response: { on(event: string, listener: (chunk: Buffer) => void): unknown },
  callback: (error: Error | null, body: string) => void,
): void {
  const chunks: Buffer[] = [];
  response.on('data', (chunk: Buffer) => chunks.push(chunk));
  response.on('end', () => {
    callback(null, Buffer.concat(chunks).toString());
  });
}

/** A tracing-style decorator: it wraps the method in a function of another name. */
function Traced(): MethodDecorator {
  return (_target, _key, descriptor) => {
    const original = descriptor.value as unknown as (...args: unknown[]) => unknown;
    descriptor.value = function traced(this: unknown, ...args: unknown[]) {
      return original.apply(this, args);
    } as never;
  };
}

@Controller('traced')
class Interceptor_TracedController {
  @Get('raw')
  @Returns(Interceptor_Item)
  @Traced()
  raw(@Res() res: RawResponse) {
    res.json(item('raw'));
  }

  @Get('mismatch')
  @Returns(Interceptor_Item)
  @Traced()
  mismatch() {
    return { name: 42 };
  }
}

describe('@Returns on a handler a method-wrapping decorator renamed', () => {
  const logger = recordingLogger();
  let app: INestApplication;
  beforeAll(async () => {
    app = await createApp({ controllers: [Interceptor_TracedController], logger });
  });
  afterAll(() => app.close());
  afterEach(() => {
    logger.error.mockClear();
  });

  describe('accepts', () => {
    it('the wrapped function has another name: the route still knows its method', () => {
      expect((methodOf(Interceptor_TracedController, 'raw') as { name: string }).name).toBe('traced');
    });

    it('@Res() on the renamed method → the handler writes the response, nothing is checked or logged', async () => {
      expect((await http(app).get('/traced/raw').expect(200)).body).toStrictEqual(item('raw'));
      expect(messages(logger.error)).toStrictEqual([]);
    });
  });

  describe('rejects', () => {
    it('a mismatch → the error names the method, not the wrapper', async () => {
      await http(app).get('/traced/mismatch').expect(500);
      expect(messages(logger.error)).toStrictEqual([
        'nest-zod-kit: Interceptor_TracedController.mismatch returned a value that does not match @Returns(Interceptor_Item): name INVALID_TYPE',
      ]);
    });
  });
});
