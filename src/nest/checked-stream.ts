import { StreamableFile } from '@nestjs/common';
import { AsyncResource } from 'node:async_hooks';
import { Readable } from 'node:stream';
import { types } from 'node:util';
import { isStreamingBody } from './streaming.js';

/** Checks one chunk that Nest would send as a line of JSON: returns what to send, or throws. */
export type ChunkCheck = (chunk: unknown) => unknown;

/** What happens to a stream's chunks and to the error its source fails with. */
interface StreamMapping {
  readonly check?: ChunkCheck;
  readonly mapError?: (error: unknown) => unknown;
}

interface StreamLike {
  readonly [Symbol.asyncIterator]: () => AsyncIterator<unknown>;
  readonly getReader?: unknown;
  readonly destroy?: unknown;
  readonly on?: unknown;
  readonly pipe?: unknown;
  readonly locked?: unknown;
  readonly readableObjectMode?: unknown;
}

interface Reader {
  read(): Promise<IteratorResult<unknown>>;
  cancel(): Promise<unknown>;
}

/** A body's chunks, read the way Nest reads them (`openStreamingBody` in `@nestjs/core`). */
interface ChunkSource {
  readonly next: () => Promise<IteratorResult<unknown>>;
  readonly stop: () => Promise<unknown>;
}

/**
 * The body to send in place of `value` when Nest would send its chunks as NDJSON: an async
 * generator or iterable, an object-mode `Readable` or a web `ReadableStream`. Every chunk that is
 * not a string or binary data goes through `check` before it is sent. The body keeps its kind (a
 * `Readable` stays a `Readable`, a `ReadableStream` a `ReadableStream`), so an interceptor that
 * pipes it (`value.pipe(csvStringify())`) still can.
 *
 * The error its source fails with is replaced by `mapError(error)`, when given.
 *
 * `undefined` when there is nothing to check: see `streamOf`.
 */
export function checkedStream(value: unknown, check: ChunkCheck, mapError?: (error: unknown) => unknown): unknown {
  return streamOf(value, { check, mapError });
}

/**
 * The body to send in place of `value`, a stream as for `checkedStream`, with the error its source
 * fails with (a generator that throws before or between its chunks) replaced by `mapError(error)`.
 * `undefined` when `value` is not such a stream.
 */
export function streamWithErrors(value: unknown, mapError: (error: unknown) => unknown): unknown {
  return streamOf(value, { mapError });
}

/**
 * `undefined` for what is not a stream of chunks Nest sends as NDJSON: not a stream, a
 * `StreamableFile` or a web `Response` (bytes), a `Readable` that is not in object mode (strings
 * and buffers only), or a body that was read already (Nest refuses to send it).
 */
function streamOf(value: unknown, mapping: StreamMapping): unknown {
  if (!isStreamingBody(value) || value instanceof StreamableFile) return undefined;
  const body = value as StreamLike;
  if (typeof body[Symbol.asyncIterator] !== 'function' || isByteReadable(body)) return undefined;
  if (body.locked === true || Readable.isDisturbed(body as unknown as Readable)) return undefined;
  const chunks = new MappedChunks(body, mapping);
  if (typeof body.getReader === 'function') return webStreamOf(chunks);
  if (typeof body.pipe !== 'function' || typeof body.on !== 'function') return chunks;
  // As Nest does for a stream it holds before reading it: an 'error' with no listener ends the process.
  body.on.call(body, 'error', ignore);
  return Readable.from(chunks, { objectMode: true, highWaterMark: 1 });
}

/** A `Readable` not in object mode: it sends strings and buffers only. Any other value's chunks are checked. */
function isByteReadable(body: StreamLike): boolean {
  return body instanceof Readable && !body.readableObjectMode;
}

/** A web `ReadableStream` that reads `chunks` one at a time, as its reader asks for them. */
function webStreamOf(chunks: MappedChunks): ReadableStream<unknown> {
  return new ReadableStream<unknown>(
    {
      async pull(controller) {
        const result = await chunks.next();
        if (result.done === true) controller.close();
        else controller.enqueue(result.value);
      },
      cancel: async () => {
        await chunks.return();
      },
    },
    { highWaterMark: 0 },
  );
}

/**
 * The chunks of `body`, each checked, as an async iterator (its own iterable). `return()` stops
 * `body` at once. A chunk that fails its check stops `body` too, and the read rejects with the
 * check's error; an error of `body` itself is passed through `mapError`. `body` is read in the
 * async context the stream was made in (the request's, see `request-scope.ts`), not in that of
 * the code that reads it after the handler returned, so a generator's `fieldError()` still knows
 * the app that handles the request.
 */
class MappedChunks implements AsyncIterableIterator<unknown> {
  private source?: ChunkSource;
  private readonly context = new AsyncResource('nest-zod-kit.stream');

  constructor(
    private readonly body: StreamLike,
    private readonly mapping: StreamMapping,
  ) {}

  [Symbol.asyncIterator](): this {
    return this;
  }

  async next(): Promise<IteratorResult<unknown>> {
    const result = await this.read();
    if (result.done === true) return result;
    try {
      return { done: false, value: checkChunk(result.value, this.mapping.check) };
    } catch (error) {
      void this.return();
      throw error;
    }
  }

  /** Stops the body. Called by Nest when the client leaves, so it must not reject. */
  async return(): Promise<IteratorResult<unknown>> {
    await this.open().stop().catch(ignore);
    return { done: true, value: undefined };
  }

  private async read(): Promise<IteratorResult<unknown>> {
    try {
      return await this.context.runInAsyncScope(() => this.open().next());
    } catch (error) {
      throw this.mapping.mapError ? this.mapping.mapError(error) : error;
    }
  }

  private open(): ChunkSource {
    this.source ??= openSource(this.body);
    return this.source;
  }
}

/** Strings and binary data are sent as they are; anything else is checked. */
function checkChunk(chunk: unknown, check: ChunkCheck | undefined): unknown {
  if (!check || typeof chunk === 'string' || ArrayBuffer.isView(chunk) || types.isAnyArrayBuffer(chunk)) return chunk;
  return check(chunk);
}

/**
 * A web `ReadableStream` is read with its reader, which `cancel()` stops even while a read is
 * pending; anything else with its async iterator, a `Readable` being destroyed first for the
 * same reason.
 */
function openSource(body: StreamLike): ChunkSource {
  if (typeof body.getReader === 'function') {
    const reader = body.getReader.call(body) as Reader;
    return { next: () => reader.read(), stop: () => reader.cancel() };
  }
  const iterator = body[Symbol.asyncIterator]();
  return {
    next: () => iterator.next(),
    stop: async () => {
      if (typeof body.destroy === 'function') body.destroy.call(body);
      return iterator.return?.();
    },
  };
}

function ignore(): undefined {
  // An error of a stream that is being stopped, or one its reader gets anyway: nothing else needs it.
  return undefined;
}
