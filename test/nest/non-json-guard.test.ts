import 'reflect-metadata';
import {
  type CallHandler,
  Controller,
  type ExecutionContext,
  Get,
  Header,
  type INestApplication,
  Injectable,
  type NestInterceptor,
  StreamableFile,
  UseInterceptors,
} from '@nestjs/common';
import { Readable, Transform } from 'node:stream';
import { lastValueFrom, map, type Observable, of } from 'rxjs';
import { afterEach, describe, expect, it } from 'vitest';
import { Dto, Str } from '../../src/core/index.js';
import { MissingReturnsError, type NestZodModuleOptions, Returns } from '../../src/nest/index.js';
import { carriesFields, guardNonJsonBody, NonJsonBodyGuard } from '../../src/nest/non-json-guard.js';
import { resolveOptions } from '../../src/nest/options.js';
import { runInRequestScope } from '../../src/nest/request-scope.js';
import { collectRouteViolations } from '../../src/testing/index.js';
import { contextOf, createApp, handle, http, messages, methodOf, recordingLogger } from './fixtures.js';

@Dto('NonJson_User')
class NonJson_User {
  @Str({ max: 20 }) email!: string;
}

/** Every chunk of an async iterable (what `Array.fromAsync` does, outside the es2023 lib). */
async function collect(iterable: AsyncIterable<unknown>): Promise<unknown[]> {
  const chunks: unknown[] = [];
  for await (const chunk of iterable) chunks.push(chunk);
  return chunks;
}

const users = [
  { email: 'a@x.io', passwordHash: '$argon2$secret' },
  { email: 'b@x.io', passwordHash: '$argon2$other' },
];

/** Serializes the handler's rows as CSV, as a project's interceptor does. */
@Injectable()
class NonJson_CsvInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      map((rows: readonly Record<string, unknown>[]) => {
        const columns = Object.keys(rows[0] ?? {});
        return [columns.join(','), ...rows.map((row) => columns.map((column) => String(row[column])).join(','))].join(
          '\n',
        );
      }),
    );
  }
}

/** Joins rows of strings (or of arrays of strings) as CSV lines. */
@Injectable()
class NonJson_JoinLines implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next
      .handle()
      .pipe(
        map((rows: readonly unknown[]) =>
          rows.map((row) => (Array.isArray(row) ? row.join(',') : String(row))).join('\n'),
        ),
      );
  }
}

/** Pipes a Readable (or a ReadableStream) into lines, as `csv-stringify` does: it needs the real stream. */
@Injectable()
class NonJson_PipeLines implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      map((value: unknown) => {
        if (value instanceof Readable) {
          return value.pipe(
            new Transform({
              writableObjectMode: true,
              transform(line: string, _encoding, callback) {
                callback(null, `${line}\n`);
              },
            }),
          );
        }
        if (value instanceof ReadableStream) {
          return value.pipeThrough(
            new TransformStream<unknown, string>({
              transform: (line, controller) => {
                controller.enqueue(`${String(line)}\n`);
              },
            }),
          );
        }
        return `not a stream: ${String(value)}`;
      }),
    );
  }
}

@Controller('non-json')
class NonJson_Controller {
  @Get('csv-strings')
  @Header('Content-Type', 'text/csv')
  @UseInterceptors(NonJson_JoinLines)
  csvStrings() {
    return ['email', 'a@x.io'];
  }

  @Get('csv-rows')
  @Header('Content-Type', 'text/csv')
  @UseInterceptors(NonJson_JoinLines)
  csvRows() {
    return [
      ['email', 'name'],
      ['a@x.io', 'A'],
    ];
  }

  @Get('date')
  @Header('Content-Type', 'text/plain')
  date() {
    return new Date(0);
  }

  @Get('piped-readable')
  @Header('Content-Type', 'text/csv')
  @UseInterceptors(NonJson_PipeLines)
  pipedReadable() {
    return Readable.from(['a@x.io', 'b@x.io']);
  }

  @Get('piped-web-stream')
  @Header('Content-Type', 'text/csv')
  @UseInterceptors(NonJson_PipeLines)
  pipedWebStream() {
    return new ReadableStream({
      start(controller) {
        controller.enqueue('a@x.io');
        controller.close();
      },
    });
  }

  @Get('file')
  file(): StreamableFile {
    return new StreamableFile(Buffer.from('file'));
  }

  @Get('file-lie')
  fileLie(): StreamableFile {
    // A cast, or an `any` from a service: the declared type says bytes, the value has fields.
    return users[0] as unknown as StreamableFile;
  }

  @Get('response-lie')
  responseLie(): Response {
    return users[0] as unknown as Response;
  }

  @Get('csv-file-lie')
  @Header('Content-Type', 'text/csv')
  csvFileLie(): StreamableFile {
    return users[0] as unknown as StreamableFile;
  }

  @Get('csv')
  @Header('Content-Type', 'text/csv')
  @UseInterceptors(NonJson_CsvInterceptor)
  csv() {
    return users;
  }

  @Get('csv-returns')
  @Header('Content-Type', 'text/csv')
  @UseInterceptors(NonJson_CsvInterceptor)
  @Returns([NonJson_User])
  csvReturns() {
    return users;
  }

  @Get('object')
  @Header('Content-Type', 'text/plain')
  object() {
    return users[0];
  }

  @Get('text')
  @Header('Content-Type', 'text/plain')
  text() {
    return 'ok';
  }

  @Get('nothing')
  @Header('Content-Type', 'text/plain')
  nothing() {
    return undefined;
  }

  @Get('text-stream')
  @Header('Content-Type', 'text/plain')
  async *textStream() {
    await Promise.resolve();
    yield 'a';
    yield 'b';
  }

  @Get('object-stream')
  @Header('Content-Type', 'text/plain')
  async *objectStream() {
    await Promise.resolve();
    yield users[0];
  }
}

const errorFor = (method: string, declared = 'Content-Type text/plain') =>
  new MissingReturnsError(`NonJson_Controller.${method}`, declared).message;

const CSV_ERROR = errorFor('csv', 'Content-Type text/csv');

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

describe('NonJsonBodyGuard over HTTP', () => {
  const logger = recordingLogger();
  let app: INestApplication | undefined;

  async function start(options: NestZodModuleOptions): Promise<INestApplication> {
    app = await createApp({ controllers: [NonJson_Controller], options, logger });
    return app;
  }

  afterEach(async () => {
    await app?.close();
    app = undefined;
    logger.error.mockClear();
    logger.warn.mockClear();
  });

  describe('accepts', () => {
    it('declared non-JSON routes need no @Returns at startup, with throw', async () => {
      expect(collectRouteViolations(await start({ onMissingReturns: 'throw' }))).toStrictEqual([]);
    });

    it.each([
      ['a string', '/non-json/text', 'ok'],
      ['nothing', '/non-json/nothing', ''],
      ['a stream of strings', '/non-json/text-stream', 'ab'],
    ])('%s → sent, with throw', async (_title, path, text) => {
      const res = await http(await start({ onMissingReturns: 'throw' }))
        .get(path)
        .buffer(true)
        .parse(textOf)
        .expect(200);
      expect([res.body, messages(logger.error)]).toStrictEqual([text, []]);
    });

    it.each([
      ['strings, joined by an interceptor (regression: 500)', '/non-json/csv-strings', 'email\na@x.io'],
      ['rows of strings', '/non-json/csv-rows', 'email,name\na@x.io,A'],
      ['a Date (regression: 500)', '/non-json/date', '"1970-01-01T00:00:00.000Z"'],
      ['a Readable an interceptor pipes (regression: not a Readable)', '/non-json/piped-readable', 'a@x.io\nb@x.io\n'],
      ['a ReadableStream an interceptor pipes through', '/non-json/piped-web-stream', 'a@x.io\n'],
      ['a StreamableFile from a `: StreamableFile` route', '/non-json/file', 'file'],
    ])('%s → sent, with throw, nothing logged', async (_title, path, text) => {
      const res = await http(await start({ onMissingReturns: 'throw' }))
        .get(path)
        .buffer(true)
        .parse(textOf)
        .expect(200);
      expect([res.body, messages(logger.error)]).toStrictEqual([text, []]);
    });

    it('warn: values without fields → no warning (regression: "Add @Returns([Dto])" for a string[])', async () => {
      const agent = http(await start({ onMissingReturns: 'warn' }));
      for (const path of [
        '/non-json/csv-strings',
        '/non-json/csv-rows',
        '/non-json/date',
        '/non-json/piped-readable',
      ]) {
        await agent.get(path).expect(200);
      }
      expect(messages(logger.warn)).toStrictEqual([]);
    });

    it('@Returns([Dto]) under a CSV interceptor → the rows are checked before they become CSV', async () => {
      const res = await http(await start({ onMissingReturns: 'throw' }))
        .get('/non-json/csv-returns')
        .expect(200);
      expect([res.headers['content-type'], res.text]).toStrictEqual([
        'text/csv; charset=utf-8',
        'email\na@x.io\nb@x.io',
      ]);
    });

    it('ignore → an object is sent, nothing logged', async () => {
      const res = await http(await start({ onMissingReturns: 'ignore' }))
        .get('/non-json/csv')
        .expect(200);
      expect([res.text.includes('$argon2$secret'), messages(logger.warn)]).toStrictEqual([true, []]);
    });
  });

  describe('rejects', () => {
    it('throw: a CSV interceptor serializing the returned rows → 500, logged (regression: every column sent)', async () => {
      const res = await http(await start({ onMissingReturns: 'throw' }))
        .get('/non-json/csv')
        .expect(500);
      expect([res.body, messages(logger.error)]).toStrictEqual([
        { statusCode: 500, message: 'Internal server error' },
        [CSV_ERROR],
      ]);
    });

    it.each([
      ['an object for a text/plain route (regression: sent as JSON)', '/non-json/object', 'object'],
      ['a stream of objects', '/non-json/object-stream', 'objectStream'],
    ])('throw: %s → 500, logged', async (_title, path, method) => {
      const res = await http(await start({ onMissingReturns: 'throw' }))
        .get(path)
        .expect(500);
      expect([res.body, messages(logger.error)]).toStrictEqual([
        { statusCode: 500, message: 'Internal server error' },
        [errorFor(method)],
      ]);
    });

    it.each([
      [
        'a `: StreamableFile` route (regression: sent as JSON)',
        '/non-json/file-lie',
        'fileLie',
        'return type StreamableFile',
      ],
      ['a `: Response` route', '/non-json/response-lie', 'responseLie', 'return type Response'],
      [
        'a text/csv `: StreamableFile` route: the content type is named',
        '/non-json/csv-file-lie',
        'csvFileLie',
        'Content-Type text/csv',
      ],
    ])('throw: an object from %s → 500, logged', async (_title, path, method, declared) => {
      const res = await http(await start({ onMissingReturns: 'throw' }))
        .get(path)
        .expect(500);
      expect([res.body, messages(logger.error)]).toStrictEqual([
        { statusCode: 500, message: 'Internal server error' },
        [errorFor(method, declared)],
      ]);
    });

    it('warn: an object from a `: StreamableFile` route → sent, one warning', async () => {
      const agent = http(await start({ onMissingReturns: 'warn' }));
      await agent.get('/non-json/file-lie').expect(200);
      await agent.get('/non-json/file-lie').expect(200);
      expect(messages(logger.warn)).toStrictEqual([errorFor('fileLie', 'return type StreamableFile')]);
    });

    it('warn: an object → sent, one warning per route however many requests', async () => {
      const agent = http(await start({ onMissingReturns: 'warn' }));
      await agent.get('/non-json/csv').expect(200);
      await agent.get('/non-json/csv').expect(200);
      await agent.get('/non-json/object').expect(200);
      expect(messages(logger.warn)).toStrictEqual([CSV_ERROR, errorFor('object')]);
    });
  });

  describe('edge cases', () => {
    it('two apps with one controller → each reports by its own onMissingReturns', async () => {
      const throwing = await createApp({ controllers: [NonJson_Controller], options: { onMissingReturns: 'throw' } });
      const warning = await start({ onMissingReturns: 'warn' });
      await http(throwing).get('/non-json/object').expect(500);
      await http(warning).get('/non-json/object').expect(200);
      await throwing.close();
    });
  });
});

describe('NonJsonBodyGuard (unit)', () => {
  const guard = new NonJsonBodyGuard('text/plain');
  const context = (type = 'http') => contextOf(type, NonJson_Controller, methodOf(NonJson_Controller, 'object'));
  const run = (type: string, scoped: boolean) => {
    const observe = () => lastValueFrom(guard.intercept(context(type), handle(of(users[0]))));
    return scoped ? runInRequestScope({ options: resolveOptions({ onMissingReturns: 'throw' }) }, observe) : observe();
  };

  describe('accepts', () => {
    it.each<[string, string, boolean]>([
      ['outside a request of NestZodModule', 'http', false],
      ['in a gateway', 'ws', true],
      ['in a microservice', 'rpc', true],
    ])('%s → the result as it is', async (_title, type, scoped) => {
      expect(await run(type, scoped)).toBe(users[0]);
    });
  });

  describe('edge cases', () => {
    it.each<[string, unknown]>([
      ['a web Response', new Response('x')],
      ['a Uint8Array', new Uint8Array([1])],
      ['an ArrayBuffer', new ArrayBuffer(1)],
      ['a Buffer', Buffer.from('x')],
      ['a number', 1],
    ])('%s → passed on as it is, with throw', async (_title, value) => {
      const observe = () => lastValueFrom(guard.intercept(context(), handle(of(value))));
      const options = resolveOptions({ onMissingReturns: 'throw' });
      expect(await runInRequestScope({ options }, observe)).toBe(value);
    });

    it('a stream of numbers and strings → sent as it is, with throw (no fields to leak)', async () => {
      const options = resolveOptions({ onMissingReturns: 'throw' });
      const stream = runInRequestScope({ options }, () =>
        lastValueFrom(guard.intercept(context(), handle(of(Readable.from([1, 'a']))))),
      );
      expect(await collect((await stream) as AsyncIterable<unknown>)).toStrictEqual([1, 'a']);
    });
  });
});

describe('carriesFields', () => {
  class NonJson_Row {
    readonly email = 'a@x.io';
  }
  const cyclic: unknown[] = ['a'];
  cyclic.push(cyclic);
  const deep = Array.from({ length: 100_000 }).reduce<unknown[]>((inner) => [inner], ['a']);

  describe('accepts', () => {
    it.each<[string, unknown]>([
      ['an object', { email: 'a@x.io' }],
      ['an empty object', {}],
      ['a null-prototype object', Object.create(null) as object],
      ['a class instance', new NonJson_Row()],
      ['a Map', new Map([['email', 'a@x.io']])],
      ['an array holding an object', ['a', { email: 'a@x.io' }]],
      ['an object deep in arrays', [['a', [{ email: 'a@x.io' }]]]],
      // Regression (VERIFY6-security L4): serialized with their own keys or through their own toJSON.
      ['a Date with a key of its own', Object.assign(new Date(0), { password: 'x' })],
      ['an ArrayBuffer with a key of its own', Object.assign(new ArrayBuffer(1), { password: 'x' })],
      ['a DataView with a key of its own', Object.assign(new DataView(new ArrayBuffer(1)), { password: 'x' })],
      ['a boxed Number with a key of its own', Object.assign(new Number(1), { password: 'x' })],
      ['a Date with a toJSON of its own', Object.assign(new Date(0), { toJSON: () => ({ password: 'x' }) })],
      [
        'a boxed String with a toJSON of its own',
        Object.assign(new String('a'), { toJSON: () => ({ password: 'x' }) }),
      ],
      [
        'a Uint8Array with a toJSON of its own',
        Object.assign(new Uint8Array([1]), { toJSON: () => ({ password: 'x' }) }),
      ],
      ['an array with a toJSON of its own', Object.assign(['a'], { toJSON: () => ({ password: 'x' }) })],
    ])('%s → true', (_title, value) => {
      expect(carriesFields(value)).toBe(true);
    });
  });

  describe('rejects', () => {
    it.each<[string, unknown]>([
      ['a string', 'a'],
      ['a number', 1],
      ['null', null],
      ['undefined', undefined],
      ['a function', () => undefined],
      ['a Buffer', Buffer.from('x')],
      ['a Uint8Array', new Uint8Array([1])],
      ['an ArrayBuffer', new ArrayBuffer(1)],
      ['a Date', new Date(0)],
      ['a DataView', new DataView(new ArrayBuffer(1))],
      ['a boxed String', new String('a')],
      ['a boxed Number', new Number(1)],
      ['a boxed Boolean', new Boolean(true)],
      ['a StreamableFile', new StreamableFile(Buffer.from('x'))],
      ['a web Response', new Response('x')],
      ['an empty array', []],
      ['an array of strings', ['email', 'a@x.io']],
      ['rows of strings', [['email'], ['a@x.io', new Date(0)]]],
      ['a sparse array', [, 'a']], // eslint-disable-line no-sparse-arrays -- a hole is not a field
      ['an array that holds itself', cyclic],
      ['arrays 100 000 deep (no recursion)', deep],
    ])('%s → false', (_title, value) => {
      expect(carriesFields(value)).toBe(false);
    });
  });
});

describe('guardNonJsonBody', () => {
  const other = { intercept: (_context: unknown, next: CallHandler) => next.handle() };

  function handlerWith(interceptors: unknown[]): object {
    const handler = () => undefined;
    Reflect.defineMetadata('__interceptors__', interceptors, handler);
    return handler;
  }

  describe('accepts', () => {
    it('adds the guard last (innermost)', () => {
      const handler = handlerWith([other]);
      guardNonJsonBody(handler, 'text/csv');
      const after = Reflect.getMetadata('__interceptors__', handler) as unknown[];
      expect([after.length, after[0], after[1] instanceof NonJsonBodyGuard]).toStrictEqual([2, other, true]);
      expect((after[1] as NonJsonBodyGuard).declared).toBe('text/csv');
    });
  });

  describe('edge cases', () => {
    it('already guarded and last → the metadata is not rewritten', () => {
      const handler = handlerWith([other, new NonJsonBodyGuard('text/csv')]);
      const before: unknown = Reflect.getMetadata('__interceptors__', handler);
      guardNonJsonBody(handler, 'text/csv');
      expect(Reflect.getMetadata('__interceptors__', handler)).toBe(before);
    });

    it('guarded, then another interceptor added below → the guard moves last, once', () => {
      const guard = new NonJsonBodyGuard('text/csv');
      const handler = handlerWith([guard, other]);
      guardNonJsonBody(handler, 'text/csv');
      expect(Reflect.getMetadata('__interceptors__', handler)).toStrictEqual([other, guard]);
    });

    it('no interceptors at all → the guard alone', () => {
      const handler = () => undefined;
      guardNonJsonBody(handler, 'text/csv');
      expect(Reflect.getMetadata('__interceptors__', handler)).toStrictEqual([new NonJsonBodyGuard('text/csv')]);
    });
  });
});
