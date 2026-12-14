import 'reflect-metadata';
import { Controller, Get, StreamableFile } from '@nestjs/common';
import { toResponseChunk } from '@nestjs/core/router/streaming-body.js';
import fc from 'fast-check';
import { Readable, Transform } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { Dto, Str } from '../../src/core/index.js';
import { Returns } from '../../src/nest/index.js';
import { checkedStream, streamWithErrors } from '../../src/nest/checked-stream.js';
import { createApp } from './fixtures.js';

/** Marks each chunk it checks, so a test sees which ones were checked. */
const check = (chunk: unknown) => ({ checked: chunk });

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

async function* generate(...chunks: unknown[]) {
  await Promise.resolve();
  yield* chunks;
}

/** The wrapped stream, read to its end (it must have been wrapped). */
function read(stream: unknown): Promise<unknown[]> {
  if (stream === undefined) throw new Error('not wrapped');
  return collect(stream as AsyncIterable<unknown>);
}

/** The async iterator of a wrapped stream. */
function iteratorOf(stream: unknown): AsyncIterator<unknown> {
  return (stream as AsyncIterable<unknown>)[Symbol.asyncIterator]();
}

/** A stream that is never done: it yields `{ n }` objects on demand. */
function endless(): Readable {
  let n = 0;
  return new Readable({
    objectMode: true,
    read() {
      n += 1;
      this.push({ n });
    },
  });
}

class Checked_Failure extends Error {}

/** A generator that throws `message` before its first chunk. */
async function* failing(message: string) {
  await Promise.resolve();
  if (message !== '') throw new Error(message);
  yield 'never';
}

const failOn = (bad: string) => (chunk: unknown) => {
  if ((chunk as Record<string, unknown>)[bad] === true) throw new Checked_Failure(bad);
  return chunk;
};

describe('checkedStream', () => {
  describe('accepts', () => {
    it.each<[string, () => unknown, (stream: unknown) => boolean]>([
      ['an async generator', () => generate({ a: 1 }, 'text'), (stream) => !(stream instanceof Readable)],
      ['an object-mode Readable', () => Readable.from([{ a: 1 }, 'text']), (stream) => stream instanceof Readable],
      ['a web ReadableStream', () => webStreamOf([{ a: 1 }, 'text']), (stream) => stream instanceof ReadableStream],
      [
        'an async iterable object',
        () => ({ [Symbol.asyncIterator]: () => generate({ a: 1 }, 'text')[Symbol.asyncIterator]() }),
        (stream) => !(stream instanceof Readable) && !(stream instanceof ReadableStream),
      ],
    ])(
      '%s → the same kind of stream, its object chunks checked, its strings as they are',
      async (_title, make, kind) => {
        const stream = checkedStream(make(), check);
        expect([kind(stream), await read(stream)]).toStrictEqual([true, [{ checked: { a: 1 } }, 'text']]);
      },
    );

    it.each<[string, unknown]>([
      ['a Buffer', Buffer.from('x')],
      ['a Uint8Array', new Uint8Array([1])],
      ['a DataView', new DataView(new ArrayBuffer(1))],
      ['an ArrayBuffer', new ArrayBuffer(1)],
      ['a SharedArrayBuffer', new SharedArrayBuffer(1)],
    ])('%s chunk → as it is (binary)', async (_title, chunk) => {
      const [sent] = await read(checkedStream(generate(chunk), check));
      expect(sent).toBe(chunk);
    });

    it.each<[string, unknown]>([
      ['a number', 1],
      ['null', null],
      ['a boolean', true],
      ['an array', [{ a: 1 }]],
    ])('%s chunk → checked (Nest would send it as JSON)', async (_title, chunk) => {
      expect(await read(checkedStream(generate(chunk), check))).toStrictEqual([{ checked: chunk }]);
    });

    it('an async iterable that says readableObjectMode: false but is no Readable → checked (regression: sent unchecked)', async () => {
      const fake = {
        readableObjectMode: false,
        [Symbol.asyncIterator]: () => generate({ a: 1 })[Symbol.asyncIterator](),
      };
      expect(await read(checkedStream(fake, check))).toStrictEqual([{ checked: { a: 1 } }]);
    });

    it('with mapError → the error of the source is mapped; a failed check is not', async () => {
      const mapError = (error: unknown) => new Checked_Failure(`mapped: ${(error as Error).message}`);
      await expect(read(checkedStream(failing('first'), check, mapError))).rejects.toThrow('mapped: first');
      const failingCheck = () => {
        throw new Error('check');
      };
      await expect(read(checkedStream(generate({ a: 1 }), failingCheck, mapError))).rejects.toThrow(/^check$/);
    });

    it('an empty stream → no chunks', async () => {
      expect(await read(checkedStream(generate(), check))).toStrictEqual([]);
    });

    it('a checked Readable can still be piped (regression: an interceptor piping it got a TypeError)', async () => {
      const stream = checkedStream(Readable.from([{ email: 'a@x.io' }, { email: 'b@x.io' }]), (chunk) => chunk);
      const csv = (stream as Readable).pipe(
        new Transform({
          writableObjectMode: true,
          transform(row: { email: string }, _encoding, callback) {
            callback(null, `${row.email}\n`);
          },
        }),
      );
      expect((await collect(csv)).join('')).toBe('a@x.io\nb@x.io\n');
    });

    it('a checked ReadableStream can still be piped through a TransformStream', async () => {
      const stream = checkedStream(webStreamOf([{ email: 'a@x.io' }]), (chunk) => chunk) as ReadableStream<unknown>;
      const lines = stream.pipeThrough(
        new TransformStream<unknown, string>({
          transform(row, controller) {
            controller.enqueue(`${(row as { email: string }).email}\n`);
          },
        }),
      );
      expect(await collect(lines)).toStrictEqual(['a@x.io\n']);
    });
  });

  describe('rejects', () => {
    it.each<[string, () => unknown]>([
      ['a plain object', () => ({ a: 1 })],
      ['a string', () => 'text'],
      ['a StreamableFile', () => new StreamableFile(Buffer.from('x'))],
      ['a web Response', () => new Response('x')],
      ['a Readable not in object mode (bytes)', () => Readable.from(Buffer.from('x'), { objectMode: false })],
      [
        'a Mongoose-like query (a thenable)',
        () => Object.assign(Promise.resolve([]), { [Symbol.asyncIterator]: generate }),
      ],
      [
        'a ReadableStream that is locked',
        () => {
          const stream = webStreamOf([{ a: 1 }]);
          stream.getReader();
          return stream;
        },
      ],
      [
        'a Readable read already',
        () => {
          const stream = Readable.from([{ a: 1 }, { a: 2 }]);
          stream.read();
          return stream;
        },
      ],
    ])('%s → not wrapped (undefined)', (_title, make) => {
      expect([checkedStream(make(), check), streamWithErrors(make(), () => undefined)]).toStrictEqual([
        undefined,
        undefined,
      ]);
    });

    it('a chunk that fails its check → the read rejects with its error, and the generator is stopped', async () => {
      const stopped = vi.fn();
      async function* source() {
        await Promise.resolve();
        try {
          yield { a: 1 };
          yield { bad: true };
          yield { a: 3 };
        } finally {
          stopped();
        }
      }
      const iterator = iteratorOf(checkedStream(source(), failOn('bad')));
      expect(await iterator.next()).toStrictEqual({ done: false, value: { a: 1 } });
      await expect(iterator.next()).rejects.toThrow(Checked_Failure);
      await vi.waitFor(() => {
        expect(stopped).toHaveBeenCalledOnce();
      });
    });

    it('a chunk of a Readable that fails its check → the read rejects, the Readable is destroyed', async () => {
      const source = endless();
      const stream = checkedStream(source, () => {
        throw new Checked_Failure('mismatch');
      });
      await expect(read(stream)).rejects.toThrow(Checked_Failure);
      await vi.waitFor(() => {
        expect(source.destroyed).toBe(true);
      });
    });

    it('a chunk of a ReadableStream that fails its check → the read rejects, the source is cancelled', async () => {
      const cancel = vi.fn();
      const source = new ReadableStream({
        pull: (controller) => {
          controller.enqueue({ bad: true });
        },
        cancel,
      });
      await expect(read(checkedStream(source, failOn('bad')))).rejects.toThrow(Checked_Failure);
      await vi.waitFor(() => {
        expect(cancel).toHaveBeenCalledOnce();
      });
    });
  });

  describe('edge cases', () => {
    it('return() (Nest stops an async iterable) → the source is stopped and the iterator is done', async () => {
      const source = endless();
      const custom = { [Symbol.asyncIterator]: () => source[Symbol.asyncIterator]() };
      const iterator = iteratorOf(checkedStream(custom, check));
      await iterator.next();
      expect(await iterator.return?.()).toStrictEqual({ done: true, value: undefined });
      await vi.waitFor(() => {
        expect(source.destroyed).toBe(true);
      });
    });

    it('destroy() of the checked Readable before any read (Nest drops the body) → the source is destroyed', async () => {
      const source = endless();
      (checkedStream(source, check) as Readable).destroy();
      await vi.waitFor(() => {
        expect(source.destroyed).toBe(true);
      });
    });

    it('cancel() of the checked ReadableStream → the source is cancelled', async () => {
      const cancel = vi.fn();
      const source = new ReadableStream({ pull: () => undefined, cancel });
      await (checkedStream(source, check) as ReadableStream).cancel();
      expect(cancel).toHaveBeenCalledOnce();
    });

    it('a Readable that reports an error once destroyed → it is listened for, nothing is thrown', async () => {
      const source = new Readable({
        objectMode: true,
        read: () => undefined,
        destroy: (_error, callback) => {
          callback(new Error('closing failed'));
        },
      });
      const stream = checkedStream(source, check) as Readable;
      stream.destroy();
      await vi.waitFor(() => {
        expect(source.destroyed).toBe(true);
      });
      expect(source.listenerCount('error')).toBeGreaterThan(0);
    });

    it.each<[string, (source: Readable) => void]>([
      [
        'at once',
        (source) => {
          source.destroy(new Error('gone'));
        },
      ],
      [
        'on the next tick',
        (source) => {
          process.nextTick(() => source.destroy(new Error('gone')));
        },
      ],
      [
        'on setImmediate',
        (source) => {
          setImmediate(() => source.destroy(new Error('gone')));
        },
      ],
    ])('a Readable that fails %s, before it is read → the read rejects, no uncaught error', async (_title, fail) => {
      const uncaught = vi.fn();
      process.on('uncaughtException', uncaught);
      const source = new Readable({ objectMode: true, read: () => undefined });
      const stream = checkedStream(source, check);
      fail(source);
      await new Promise((resolve) => setImmediate(resolve));
      await expect(read(stream)).rejects.toThrow('gone');
      process.off('uncaughtException', uncaught);
      expect(uncaught).not.toHaveBeenCalled();
    });

    it('a source whose stopping fails, or that cannot be stopped → return() still resolves', async () => {
      const failing = {
        [Symbol.asyncIterator]: () => ({
          next: () => Promise.resolve({ done: false, value: 'x' }),
          return: () => Promise.reject(new Error('cannot stop')),
        }),
      };
      const unstoppable = { [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve({ done: true }) }) };
      const results = await Promise.all(
        [failing, unstoppable].map(async (source) => iteratorOf(checkedStream(source, check)).return?.()),
      );
      expect(results).toStrictEqual([
        { done: true, value: undefined },
        { done: true, value: undefined },
      ]);
    });
  });
});

describe('streamWithErrors', () => {
  const mapped = (error: unknown) => new Checked_Failure(`mapped: ${(error as Error).message}`);

  describe('accepts', () => {
    it.each<[string, () => unknown]>([
      ['an async generator', () => generate({ a: 1 }, 'text')],
      ['an object-mode Readable', () => Readable.from([{ a: 1 }, 'text'])],
      ['a web ReadableStream', () => webStreamOf([{ a: 1 }, 'text'])],
    ])('%s → its chunks as they are, not checked', async (_title, make) => {
      expect(await read(streamWithErrors(make(), mapped))).toStrictEqual([{ a: 1 }, 'text']);
    });
  });

  describe('rejects', () => {
    it.each<[string, () => unknown]>([
      ['an async generator that throws before its first chunk', () => failing('first')],
      ['an object-mode Readable whose source throws', () => Readable.from(failing('first'))],
      [
        'a ReadableStream whose pull throws',
        () =>
          new ReadableStream({
            pull: () => {
              throw new Error('first');
            },
          }),
      ],
    ])('%s → the read rejects with the mapped error', async (_title, make) => {
      await expect(read(streamWithErrors(make(), mapped))).rejects.toThrow('mapped: first');
    });
  });

  describe('edge cases', () => {
    it('an error after some chunks → those chunks are read, then the mapped error', async () => {
      async function* source() {
        await Promise.resolve();
        yield 'a';
        throw new Error('later');
      }
      const iterator = iteratorOf(streamWithErrors(source(), mapped));
      expect(await iterator.next()).toStrictEqual({ done: false, value: 'a' });
      await expect(iterator.next()).rejects.toThrow('mapped: later');
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Property: what is checked is exactly what Nest would send as JSON, the rest passes by identity,
// and a failing check stops the source without reading far past it.
// ---------------------------------------------------------------------------------------------

const RUNS = Number(process.env.PBT_RUNS ?? 200);

const chunkArbitrary = fc.oneof(
  fc.string(),
  fc.integer(),
  fc.constant(null),
  fc.boolean(),
  fc.record({ ok: fc.boolean(), v: fc.integer() }),
  fc.array(fc.integer(), { maxLength: 3 }),
  fc.uint8Array({ maxLength: 4 }).map((bytes) => Buffer.from(bytes)),
  fc.uint8Array({ maxLength: 4 }),
  fc.uint8Array({ maxLength: 4 }).map((bytes) => bytes.buffer),
  fc.uint8Array({ maxLength: 4 }).map((bytes) => new DataView(bytes.buffer)),
  fc.string().map((text) => new String(text)),
  fc.constant(new Date(0)),
);

/** True for a chunk Nest's `toResponseChunk` sends as a line of JSON. */
const isJsonEncoded = (chunk: unknown) => typeof chunk !== 'string' && typeof toResponseChunk(chunk) === 'string';
const isBad = (chunk: unknown) => typeof chunk === 'object' && chunk !== null && 'ok' in chunk && chunk.ok === false;

type Kind = 'generator' | 'readable' | 'web' | 'custom';

interface Source {
  readonly body: unknown;
  readonly chunks: readonly unknown[];
  readonly state: { pulled: number; stopped: boolean };
}

const sources: Readonly<Record<Kind, (chunks: readonly unknown[]) => Source>> = {
  generator(chunks) {
    const state = { pulled: 0, stopped: false };
    async function* body() {
      try {
        for (const chunk of chunks) {
          state.pulled += 1;
          yield await Promise.resolve(chunk);
        }
      } finally {
        state.stopped = true;
      }
    }
    return { body: body(), chunks, state };
  },
  readable(all) {
    const state = { pulled: 0, stopped: false };
    const chunks = all.filter((chunk) => chunk !== null); // a Readable cannot push null
    let index = 0;
    const body = new Readable({
      objectMode: true,
      highWaterMark: 1,
      read() {
        state.pulled += index < chunks.length ? 1 : 0;
        this.push(index < chunks.length ? chunks[index++] : null);
      },
      destroy(error, callback) {
        state.stopped = true;
        callback(error);
      },
    });
    return { body, chunks, state };
  },
  web(chunks) {
    const state = { pulled: 0, stopped: false };
    let index = 0;
    const body = new ReadableStream(
      {
        pull(controller) {
          if (index >= chunks.length) {
            controller.close();
            return;
          }
          state.pulled += 1;
          controller.enqueue(chunks[index++]);
        },
        cancel() {
          state.stopped = true;
        },
      },
      { highWaterMark: 0 },
    );
    return { body, chunks, state };
  },
  custom(chunks) {
    const state = { pulled: 0, stopped: false };
    let index = 0;
    const iterator = {
      next: () => {
        if (index >= chunks.length) return Promise.resolve({ done: true, value: undefined });
        state.pulled += 1;
        return Promise.resolve({ done: false, value: chunks[index++] });
      },
      return: () => {
        state.stopped = true;
        return Promise.resolve({ done: true, value: undefined });
      },
    };
    return { body: { [Symbol.asyncIterator]: () => iterator }, chunks, state };
  },
};

/** What reading the checked stream must give: the chunks sent, those checked, the index that fails. */
function expectedOf(chunks: readonly unknown[]) {
  const sent: unknown[] = [];
  const checked: unknown[] = [];
  for (const [index, chunk] of chunks.entries()) {
    if (!isJsonEncoded(chunk)) {
      sent.push(chunk);
      continue;
    }
    checked.push(chunk);
    if (isBad(chunk)) return { sent, checked, failsAt: index };
    sent.push({ wrapped: chunk });
  }
  return { sent, checked, failsAt: -1 };
}

describe('checkedStream (property)', () => {
  it('checks exactly what Nest would send as JSON, passes the rest by identity, stops the source on failure', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<Kind>('generator', 'readable', 'web', 'custom'),
        fc.array(chunkArbitrary, { maxLength: 8 }),
        async (kind, raw) => {
          const source = sources[kind](raw);
          const checked: unknown[] = [];
          const stream = checkedStream(source.body, (chunk) => {
            checked.push(chunk);
            if (isBad(chunk)) throw new Checked_Failure();
            return { wrapped: chunk };
          });
          const sent: unknown[] = [];
          const failed = await (async () => {
            for await (const chunk of stream as AsyncIterable<unknown>) sent.push(chunk);
          })().then(
            () => false,
            (error: unknown) => error instanceof Checked_Failure,
          );
          const expected = expectedOf(source.chunks);
          expect({ failed, sent, checked }).toStrictEqual({
            failed: expected.failsAt >= 0,
            sent: expected.sent,
            checked: expected.checked,
          });
          for (const [index, chunk] of sent.entries()) {
            if (!isJsonEncoded(source.chunks[index])) expect(chunk).toBe(source.chunks[index]);
          }
          if (!failed) return;
          await vi.waitFor(() => {
            expect(source.state.stopped).toBe(true);
          });
          expect(source.state.pulled).toBeLessThanOrEqual(expected.failsAt + 2);
        },
      ),
      { numRuns: RUNS },
    );
  }, 60_000);
});

@Dto('Checked_Tick')
class Checked_Tick {
  @Str({ max: 5 }) n!: string;
}

const Checked_sources: Readable[] = [];

@Controller('checked')
class Checked_Controller {
  @Get('endless')
  @Returns(Checked_Tick)
  endless(): Readable {
    const source = new Readable({
      objectMode: true,
      read() {
        this.push({ n: 'tick', secret: 'x' });
      },
    });
    Checked_sources.push(source);
    return source;
  }
}

describe('checkedStream over HTTP', () => {
  describe('edge cases', () => {
    it('the client goes away → Nest stops the checked stream, which destroys the handler’s Readable', async () => {
      const app = await createApp({ controllers: [Checked_Controller] });
      await app.listen(0, '127.0.0.1');
      const controller = new AbortController();
      const response = await fetch(`${await app.getUrl()}/checked/endless`, { signal: controller.signal });
      const reader = response.body?.getReader();
      const first = await reader?.read();
      controller.abort();
      await vi.waitFor(() => {
        expect(Checked_sources.at(-1)?.destroyed).toBe(true);
      });
      expect(new TextDecoder().decode(first?.value).split('\n')[0]).toBe('{"n":"tick"}');
      await app.close();
    });
  });
});
