import 'reflect-metadata';
import { Readable } from 'node:stream';
import { type CallHandler, HttpException } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import type { IssueDetail } from '../../src/core/index.js';
import { fieldError, type NestZodModuleOptions } from '../../src/nest/index.js';
import { resolveOptions } from '../../src/nest/options.js';
import { runInRequestScope } from '../../src/nest/request-scope.js';
import { mapStreamErrorsInnermost, StreamErrorMapper } from '../../src/nest/stream-errors.js';
import { contextOf, handle } from './fixtures.js';

class Streams_ApiError extends HttpException {
  constructor(readonly details: readonly IssueDetail[]) {
    super({ details }, 400);
  }
}

const mapper = new StreamErrorMapper();
const context = (type = 'http') => contextOf(type, Object, () => undefined);

/** The mapper's result for `value`, in a request of an app with `options`. */
function mapped(value: unknown, options: NestZodModuleOptions, type = 'http'): Promise<unknown> {
  return runInRequestScope({ options: resolveOptions(options) }, () =>
    lastValueFrom(mapper.intercept(context(type), handle(of(value)))),
  );
}

/** A `Readable` whose source throws `fieldError('s', 'BAD')` before its first chunk. */
function failing(): Readable {
  return Readable.from(
    (async function* () {
      await Promise.resolve();
      throw fieldError('s', 'BAD');
      yield 'never';
    })(),
  );
}

describe('StreamErrorMapper', () => {
  const exceptionFactory = (details: readonly IssueDetail[]) => new Streams_ApiError(details);

  describe('accepts', () => {
    it("http + exceptionFactory: a stream's error → what the factory builds; the stream keeps its kind", async () => {
      const sent = await mapped(failing(), { exceptionFactory });
      expect(sent).toBeInstanceOf(Readable);
      await expect((sent as Readable).toArray()).rejects.toMatchObject({ details: [{ field: 's', code: 'BAD' }] });
    });
  });

  describe('edge cases', () => {
    it.each<[string, unknown, NestZodModuleOptions, string]>([
      ['no exceptionFactory', failing(), {}, 'http'],
      ['not http', failing(), { exceptionFactory }, 'rpc'],
      ['not a stream', { a: 1 }, { exceptionFactory }, 'http'],
    ])('%s → the value passes on as it is', async (_title, value, options, type) => {
      expect(await mapped(value, options, type)).toBe(value);
    });
  });
});

describe('mapStreamErrorsInnermost', () => {
  const other = { intercept: (_context: unknown, next: CallHandler) => next.handle() };

  function handlerWith(interceptors: unknown[]): object {
    const handler = () => undefined;
    Reflect.defineMetadata('__interceptors__', interceptors, handler);
    return handler;
  }

  describe('accepts', () => {
    it('adds the mapper last (innermost)', () => {
      const handler = handlerWith([other]);
      mapStreamErrorsInnermost(handler);
      const after = Reflect.getMetadata('__interceptors__', handler) as unknown[];
      expect([after.length, after[0], after[1] instanceof StreamErrorMapper]).toStrictEqual([2, other, true]);
    });
  });

  describe('edge cases', () => {
    it('already last → the metadata is not rewritten', () => {
      const handler = handlerWith([other]);
      mapStreamErrorsInnermost(handler);
      const before: unknown = Reflect.getMetadata('__interceptors__', handler);
      mapStreamErrorsInnermost(handler);
      expect(Reflect.getMetadata('__interceptors__', handler)).toBe(before);
    });

    it('another interceptor added below → the mapper moves last, once', () => {
      const handler = handlerWith([]);
      mapStreamErrorsInnermost(handler);
      const [own] = Reflect.getMetadata('__interceptors__', handler) as unknown[];
      Reflect.defineMetadata('__interceptors__', [own, other], handler);
      mapStreamErrorsInnermost(handler);
      expect(Reflect.getMetadata('__interceptors__', handler)).toStrictEqual([other, own]);
    });
  });
});
