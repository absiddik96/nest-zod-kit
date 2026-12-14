import { StreamableFile } from '@nestjs/common';
import { isObject } from '../core/values.js';

/**
 * True for a result Nest streams instead of serializing, as Nest's own `isStreamingBody` tells
 * it (`@nestjs/core/router/streaming-body.js`): an async iterable that is not also a thenable
 * (a Node `Readable`, a web `ReadableStream`, an async generator; a Mongoose query is a thenable
 * and stands for what it resolves to), or a web `Response`. `StreamableFile` as well.
 */
export function isStreamingBody(value: unknown): boolean {
  if (value instanceof StreamableFile || isWebResponse(value)) return true;
  if (!isObject(value)) return false;
  const candidate = value as { readonly [Symbol.asyncIterator]?: unknown; readonly then?: unknown };
  return typeof candidate[Symbol.asyncIterator] === 'function' && typeof candidate.then !== 'function';
}

/** True for a web `Response` (of any realm: its tag says so). */
export function isWebResponse(value: unknown): boolean {
  return Object.prototype.toString.call(value) === '[object Response]';
}

/**
 * `'StreamableFile'` or `'Response'` for a handler declared (`emitDecoratorMetadata`) to return a
 * body of bytes: a `StreamableFile` or a web `Response` (or a subclass of it); `undefined`
 * otherwise. Such a route needs no `@Returns` at startup, and is checked per request instead (a
 * cast or an `any` may still return an object). An async generator, a `Readable` or a
 * `ReadableStream` may yield objects, which Nest sends as NDJSON: those routes need
 * `@Returns(Dto)`, which checks every chunk.
 */
export function byteStreamTypeOf(returnType: unknown): string | undefined {
  if (returnType === StreamableFile) return 'StreamableFile';
  return typeof returnType === 'function' && isWebResponseClass(returnType) ? 'Response' : undefined;
}

/** `Response` or a subclass of it: its prototype is tagged `Response`. */
function isWebResponseClass(returnType: object): boolean {
  const prototype = (returnType as { readonly prototype?: unknown }).prototype;
  return isObject(prototype) && isWebResponse(prototype);
}
