import { type CallHandler, type ExecutionContext, Logger, type NestInterceptor } from '@nestjs/common';
import { map, type Observable } from 'rxjs';
import { z } from 'zod';
import { describeIssues, toIssueDetails } from '../core/errors.js';
import type { DtoClass } from '../core/metadata.js';
import { schemaOf } from '../core/schema.js';
import { checkedStream } from './checked-stream.js';
import { ReturnsMismatchError } from './errors.js';
import { requestFactoryMapper } from './exception-factory.js';
import { interceptorsOf, isRedirect, isSse, setInterceptors } from './nest-internals.js';
import type { ReturnsSpec } from './returns.js';
import { methodNameOf, usesRawResponse } from './routes.js';
import { isStreamingBody } from './streaming.js';
import { LOGGER_CONTEXT } from './tokens.js';

/** A controller class or a handler function: both have a name. */
type Named = object & { readonly name: string };

/** How one controller's route treats its result, worked out on its first request. */
interface Plan {
  /** E.g. `JobsController.create`. */
  readonly name: string;
  /** False when Nest does not send the result as a JSON body (`@Res()`, `@Redirect()`, `@Sse()`). */
  readonly checks: boolean;
}

/** What one value is parsed as: the route, the DTO, and whether the value is an array of it. */
interface Expected {
  readonly dto: DtoClass;
  readonly name: string;
  readonly isArray: boolean;
}

const arraySchemas = new WeakMap<DtoClass, z.ZodType>();

/**
 * The response allowlist of one `@Returns` handler, applied by `@Returns` as a method-level
 * interceptor, so it is the innermost one: it parses what the handler returned, before any
 * interceptor of the project wraps it in an envelope (method, controller or global).
 * `NestZodModule` keeps it last among the handler's own `@UseInterceptors()`.
 *
 * The result is parsed with the DTO's response schema (unknown keys stripped). A mismatch is
 * logged (paths and codes, no values) and thrown as `ReturnsMismatchError`, which Nest answers
 * with its default 500 body.
 *
 * A stream whose chunks Nest sends as NDJSON (an async generator or iterable, an object-mode
 * `Readable`, a web `ReadableStream`) is sent with every chunk parsed, whether `@Returns(Dto)` or
 * `@Returns([Dto])` was given: a chunk that is an array is parsed as `Dto[]` (a batch), any other
 * chunk as one `Dto`. Strings and binary chunks pass. The stream keeps its kind, so an interceptor
 * of the project can still pipe it. A chunk that does not match stops the stream: as the first chunk it is answered
 * with the 500, later on the response is cut off (Nest's handling of a stream that fails once it
 * has started). Bytes (`StreamableFile`, web `Response`, a `Readable` not in object mode) and the
 * results of `@Res()`, `@Redirect()` and `@Sse()` routes pass through untouched.
 */
export class ResponseAllowlistInterceptor implements NestInterceptor {
  private static readonly logger = new Logger(LOGGER_CONTEXT);
  private readonly plans = new WeakMap<Named, Plan>();

  constructor(
    /** What `@Returns` was given. */
    readonly spec: ReturnsSpec,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const plan = this.planOf(context.getClass(), context.getHandler());
    if (!plan.checks) return next.handle();
    return next.handle().pipe(map((value: unknown) => this.parse(value, plan.name)));
  }

  private parse(value: unknown, name: string): unknown {
    const { dto, isArray } = this.spec;
    if (dto === null) return undefined;
    if (!isStreamingBody(value)) return this.check(value, { dto, name, isArray });
    const checkChunk = (chunk: unknown) => this.check(chunk, { dto, name, isArray: Array.isArray(chunk) });
    return checkedStream(value, checkChunk, requestFactoryMapper()) ?? value;
  }

  private check(value: unknown, { dto, name, isArray }: Expected): unknown {
    const schema: z.ZodType = isArray ? arrayOf(dto) : schemaOf(dto, 'response');
    const result = schema.safeParse(value, { reportInput: true });
    if (result.success) return result.data;
    const issues = describeIssues(toIssueDetails(result.error.issues, { errors: 'all' }));
    const mismatch = new ReturnsMismatchError(name, isArray ? `[${dto.name}]` : dto.name, issues);
    ResponseAllowlistInterceptor.logger.error(mismatch.message);
    throw mismatch;
  }

  /**
   * One plan per controller class: an inherited handler is shared by its subclasses. The method
   * is looked up by the name the binder found, not the function's: a decorator that wraps the
   * method renames it.
   */
  private planOf(controller: Named, handler: Named): Plan {
    let plan = this.plans.get(controller);
    if (!plan) {
      const method = methodNameOf(handler);
      const sendsNoJson = usesRawResponse(controller, method) || isRedirect(handler) || isSse(handler);
      plan = { name: `${controller.name}.${method}`, checks: !sendsNoJson };
      this.plans.set(controller, plan);
    }
    return plan;
  }
}

function arrayOf(dto: DtoClass): z.ZodType {
  let schema = arraySchemas.get(dto);
  if (!schema) {
    schema = z.array(schemaOf(dto, 'response'));
    arraySchemas.set(dto, schema);
  }
  return schema;
}

/**
 * Keeps the `@Returns` interceptor of `handler` last among its own interceptors, so it is the
 * innermost one whatever the order of `@Returns` and `@UseInterceptors()` above the method
 * (decorators apply bottom-up, and the first interceptor listed is the outermost). Of several
 * (`@Returns` written twice), only the one of the spec in force is kept.
 */
export function keepAllowlistInnermost(handler: object, spec: ReturnsSpec): void {
  const interceptors = interceptorsOf(handler);
  const allowlists = interceptors.filter((entry) => entry instanceof ResponseAllowlistInterceptor);
  const current = allowlists.find((entry) => entry.spec === spec) ?? new ResponseAllowlistInterceptor(spec);
  const next = [...interceptors.filter((entry) => !(entry instanceof ResponseAllowlistInterceptor)), current];
  if (next.every((entry, index) => entry === interceptors[index]) && next.length === interceptors.length) return;
  setInterceptors(handler, next);
}
