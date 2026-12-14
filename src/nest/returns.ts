import { HttpCode, HttpStatus, UseInterceptors } from '@nestjs/common';
import { type ClassTarget, isDto, type DtoClass } from '../core/metadata.js';
import { ResponseAllowlistInterceptor } from './response-interceptor.js';
import { RETURNS_METADATA } from './tokens.js';

/** What `@Returns` recorded on a handler. */
export interface ReturnsSpec {
  /** `null`: the route sends no body. */
  readonly dto: DtoClass | null;
  /** True for `@Returns([Dto])`: the body is an array of `dto`. */
  readonly isArray: boolean;
  /** The status given to `@Returns`, if any. */
  readonly status?: number;
}

/**
 * The response body of a route: the handler's result is parsed with the DTO's response
 * schema, so keys the DTO does not declare (`passwordHash`, `__v`, …) are stripped.
 * A result that does not match is a server bug: it is logged (codes only, no values) and
 * answered with Nest's default 500 body, `{"statusCode":500,"message":"Internal server error"}`.
 *
 * - `@Returns(JobResponse)`: one object. `@Returns([JobResponse])`: an array of them.
 * - `@Returns(null)`: no body; the result is dropped. Status 204 unless `status` says otherwise.
 * - `status` also sets `@HttpCode(status)`, and is the status documented in OpenAPI.
 *
 * The check is a method-level interceptor, the innermost one: it sees what the handler
 * returned, before a project's own interceptors wrap it (an envelope, a cache). A stream of
 * objects (an async generator, an object-mode `Readable`, a `ReadableStream`), which Nest sends
 * as NDJSON, has each chunk parsed, with `@Returns(Dto)` and `@Returns([Dto])` alike: an array chunk as
 * `Dto[]` (a batch), any other chunk as one `Dto`. The stream keeps its kind. Bytes
 * (`StreamableFile`, web `Response`, strings and buffers) pass through, and so do routes that use
 * `@Res()` without `passthrough`, `@Redirect()` or `@Sse()`.
 *
 * @example
 * @Post() @Returns(JobResponse, 201) create(@Body() body: CreateJobRequest) { … }
 * @Get() @Returns([JobResponse]) list(@Query() query: ListJobsQuery) { … }
 * @Delete(':id') @Returns(null) remove(@Param('id') id: string) { … }
 * @Get('export') @Returns(JobResponse) async *export() { yield* this.jobs.stream(); }
 */
export function Returns(dto: ClassTarget | readonly [ClassTarget] | null, status?: number): MethodDecorator {
  const isArray = Array.isArray(dto);
  const cls: unknown = isArray ? (dto as readonly unknown[])[0] : dto;
  if (cls !== null && !isDto(cls)) throw notADto(cls);
  const spec: ReturnsSpec = { dto: cls, isArray, ...(status !== undefined ? { status } : {}) };
  const code = status ?? (cls === null ? HttpStatus.NO_CONTENT : undefined);
  return (target, key, descriptor) => {
    Reflect.defineMetadata(RETURNS_METADATA, spec, descriptor.value as object);
    UseInterceptors(new ResponseAllowlistInterceptor(spec))(target, key, descriptor);
    if (code !== undefined) HttpCode(code)(target, key, descriptor);
  };
}

/** A named class gets the `@Dto` hint; anything else (anonymous class, `undefined`, a string) is described. */
function notADto(value: unknown): Error {
  if (typeof value === 'function' && value.name !== '') {
    return new Error(
      `nest-zod-kit: @Returns(${value.name}): ${value.name} is not a DTO. Add @Dto('${value.name}') to it.`,
    );
  }
  return new Error(
    `nest-zod-kit: @Returns() was given ${describeValue(value)}, not a DTO class. Pass a class with @Dto('Name'), [Dto] or null.`,
  );
}

function describeValue(value: unknown): string {
  if (typeof value === 'function') return 'an anonymous class';
  if (typeof value === 'string') return `the string '${value}'`;
  return String(value);
}

/** The `@Returns` spec of a handler (internal: the binder and OpenAPI read it). */
export function getReturns(handler: object): ReturnsSpec | undefined {
  return Reflect.getMetadata(RETURNS_METADATA, handler) as ReturnsSpec | undefined;
}
