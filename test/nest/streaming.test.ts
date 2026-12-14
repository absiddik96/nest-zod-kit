import 'reflect-metadata';
import { Readable } from 'node:stream';
import { StreamableFile } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { byteStreamTypeOf, isStreamingBody, isWebResponse } from '../../src/nest/streaming.js';

class Streaming_Methods {
  async *generated() {
    yield await Promise.resolve(1);
  }

  *syncGenerated() {
    yield 1;
  }
}

describe('isStreamingBody', () => {
  describe('accepts', () => {
    it.each<[string, () => unknown]>([
      ['a Node Readable', () => Readable.from(['a'])],
      ['an async generator', () => new Streaming_Methods().generated()],
      ['a web ReadableStream', () => new ReadableStream()],
      ['a web Response', () => new Response('x')],
      ['a StreamableFile', () => new StreamableFile(Buffer.from('x'))],
      ['an object with an async iterator', () => ({ [Symbol.asyncIterator]: () => undefined })],
    ])('%s → true', (_title, make) => {
      expect(isStreamingBody(make())).toBe(true);
    });
  });

  describe('rejects', () => {
    it.each<[string, unknown]>([
      ['a plain object', { a: 1 }],
      ['an array', [1, 2]],
      ['a string', 'text'],
      ['null', null],
      ['undefined', undefined],
      ['a promise', Promise.resolve(1)],
      ['a sync generator', new Streaming_Methods().syncGenerated()],
      [
        'an async iterable that is also a thenable (a Mongoose query)',
        Object.assign(Promise.resolve([]), { [Symbol.asyncIterator]: () => undefined }),
      ],
      ['an asyncIterator that is not a function', { [Symbol.asyncIterator]: 1 }],
    ])('%s → false', (_title, value) => {
      expect(isStreamingBody(value)).toBe(false);
    });
  });

  describe('edge cases', () => {
    it.each<[string, unknown, boolean]>([
      [
        'an object without a prototype, with an async iterator',
        Object.assign(Object.create(null) as object, { [Symbol.asyncIterator]: () => undefined }),
        true,
      ],
      [
        'a function with an async iterator (not an object)',
        Object.assign(() => undefined, { [Symbol.asyncIterator]: () => undefined }),
        false,
      ],
      ['an async iterator whose then is not a function', { [Symbol.asyncIterator]: () => undefined, then: 1 }, true],
    ])('%s → %s', (_title, value, expected) => {
      expect(isStreamingBody(value)).toBe(expected);
    });
  });
});

describe('byteStreamTypeOf', () => {
  class Streaming_OwnResponse extends Response {}

  describe('accepts', () => {
    it.each<[string, unknown, string]>([
      ['StreamableFile', StreamableFile, 'StreamableFile'],
      ['Response', Response, 'Response'],
      ['a subclass of Response', Streaming_OwnResponse, 'Response'],
    ])('declared to return %s → %s', (_title, returnType, expected) => {
      expect(byteStreamTypeOf(returnType)).toBe(expected);
    });
  });

  describe('rejects', () => {
    it.each<[string, unknown]>([
      ['Readable (it may yield objects: regression, was exempt)', Readable],
      ['ReadableStream (it may yield objects)', ReadableStream],
      ['no return type (an async generator method has none)', undefined],
      ['Object (an interface, any)', Object],
      ['Promise (an async method)', Promise],
      ['Array', Array],
      ['String', String],
      ['a string, not a class', 'Response'],
      ['an arrow function (no prototype)', () => undefined],
    ])('declared to return %s → undefined', (_title, returnType) => {
      expect(byteStreamTypeOf(returnType)).toBeUndefined();
    });
  });
});

describe('isWebResponse', () => {
  describe('accepts', () => {
    it('a web Response → true', () => {
      expect(isWebResponse(new Response('x'))).toBe(true);
    });
  });

  describe('rejects', () => {
    it.each<[string, unknown]>([
      ['a plain object', {}],
      ['null', null],
      ['a StreamableFile', new StreamableFile(Buffer.from('x'))],
    ])('%s → false', (_title, value) => {
      expect(isWebResponse(value)).toBe(false);
    });
  });
});
