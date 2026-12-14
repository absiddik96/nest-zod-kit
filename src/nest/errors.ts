import { IntrinsicException, type Paramtype } from '@nestjs/common';

/**
 * An HTTP `@Body()` / `@Query()` / `@Param()` argument has neither a `@Dto` type nor a `schema`,
 * so it cannot be validated (a path param by name, `@Param('id')`, needs neither).
 * A plain `Error` on purpose: it is a bug in the server, answered with 500, never with the input.
 */
export class MissingSchemaError extends Error {
  override readonly name = 'MissingSchemaError';
  constructor(
    /** The argument, e.g. `@Body() (index 0, typed Object)`. */
    readonly arg: string,
    /** The handler, e.g. `JobsController.create`, when known. */
    readonly handler?: string,
  ) {
    super(
      `nest-zod-kit: ${handler ?? 'a route handler'} has ${arg} without a schema, so it cannot be validated. ` +
        `Type it with a class that has @Dto('Name') (an interface, 'any' or a primitive is not enough), ` +
        `or pass { schema } to the decorator. Path params by name (@Param('id')) need neither.`,
    );
  }
}

/**
 * A handler returned a value that does not match its `@Returns` DTO: a bug in the server.
 * Its message names the handler, the paths and the codes, never the values.
 *
 * Nest answers it like any unknown error, with its default 500 body
 * `{"statusCode":500,"message":"Internal server error"}`. It extends `IntrinsicException`
 * so Nest does not log it a second time: the `@Returns` check already has.
 */
export class ReturnsMismatchError extends IntrinsicException {
  override readonly name = 'ReturnsMismatchError';
  constructor(
    /** The handler, e.g. `JobsController.create`. */
    readonly handler: string,
    /** The DTO `@Returns` was given, e.g. `JobResponse` or `[JobResponse]`. */
    readonly expected: string,
    /**
     * Each issue as its path and code, e.g. `company REQUIRED, tags.0 TOO_LONG`: control
     * characters escaped, paths cut at 100 characters, at most 10 issues (`… and N more`).
     */
    readonly issues: string,
  ) {
    super(`nest-zod-kit: ${handler} returned a value that does not match @Returns(${expected}): ${issues}`);
  }
}

/**
 * A route without `@Returns` that declares a body other than JSON (`@Header('Content-Type',
 * 'text/csv')`, or a declared `: StreamableFile` / `: Response` return type) returned a value that
 * carries fields (an object, or an array holding one), or streamed one: nothing checks those fields,
 * and an interceptor that serializes them (to CSV, …) or Nest's JSON would send every one of them.
 * Thrown with `onMissingReturns: 'throw'` (Nest's default 500 body); with `'warn'` its message is
 * logged once per route and the value is sent. Like `ReturnsMismatchError`, it is logged by the
 * check, not by Nest.
 */
export class MissingReturnsError extends IntrinsicException {
  override readonly name = 'MissingReturnsError';
  constructor(
    /** The handler, e.g. `ReportsController.csv`. */
    readonly handler: string,
    /** What the route declares, e.g. `Content-Type text/csv` or `return type StreamableFile`. */
    readonly declared: string,
  ) {
    super(
      `nest-zod-kit: ${handler} has no @Returns and returned an object, but its route declares ${declared}: ` +
        `the object's fields are not checked and may leak. Add @Returns(Dto) or @Returns([Dto]) (it checks what ` +
        `the handler returns, before any interceptor turns it into the response), or return only strings, ` +
        `binary data or a StreamableFile.`,
    );
  }
}

/** A route argument, as far as an error message needs it. */
interface ArgDescription {
  readonly type: Paramtype;
  /** What was passed to the decorator: `'page'` in `@Query('page')`. */
  readonly data?: unknown;
  /** The type TypeScript emitted for the argument; `undefined` without `emitDecoratorMetadata`. */
  readonly metatype?: unknown;
  /** The argument's position, when known. */
  readonly index?: number;
  /** The decorator's name when it is not that of `type`: `'Cookies'` for `@Cookies()`. */
  readonly decorator?: string;
}

const DECORATOR: Readonly<Record<Paramtype, string>> = {
  body: 'Body',
  query: 'Query',
  param: 'Param',
  custom: 'custom',
};

/** `@Query('page') (index 0, typed Number)`, for error messages. */
export function describeArg(arg: ArgDescription): string {
  const data = typeof arg.data === 'string' ? `'${arg.data}'` : '';
  const index = arg.index === undefined ? '' : `index ${String(arg.index)}, `;
  return `@${arg.decorator ?? DECORATOR[arg.type]}(${data}) (${index}${describeType(arg.metatype)})`;
}

function describeType(metatype: unknown): string {
  if (typeof metatype !== 'function') return 'with no type information (compile with emitDecoratorMetadata)';
  return `typed ${metatype.name || 'anonymous class'}`;
}
