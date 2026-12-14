import { registerCodeMessage } from '../code-messages.js';
import { assertMaxDepth } from '../depth.js';
import { ErrorCode, isErrorCode } from '../errors.js';
import { isComponentName, isProduction, registerDtoName, RESERVED_DTO_NAMES } from '../dto-names.js';
import { type ClassTarget, ownMeta } from '../metadata.js';
import type { DocOptions, LocalizedMessage } from '../types.js';

/** A class name this short was most likely shortened by a minifier, so it is no stable DTO name. */
const MINIFIED_NAME_LENGTH = 2;

/** Options of `@Dto`: its OpenAPI documentation, and the depth limit of input parsed with it as the root. */
export interface DtoOptions extends DocOptions {
  /**
   * How many levels of objects input parsed against this DTO may hold, the root included: a whole
   * number from 1 to 256. It replaces the module's `maxDepth` (and the default of 32) when this DTO is
   * the root of the parse (`safeParseDto(Dto, …)`, a `@Body() body: Dto`), not when it is nested in another.
   */
  readonly maxDepth?: number;
}

/**
 * Marks a class as a DTO. `name` is its OpenAPI component name and must be unique; left out,
 * the class name is used (keep it explicit when the code is minified: class names change).
 * The global pipe only accepts parameters whose type carries `@Dto` itself.
 * A name holds only ASCII letters, digits, `.`, `_` and `-` (what OpenAPI allows), and
 * `ValidationFailedResponse` is the package's own: anything else throws when the class is declared.
 *
 * @example
 * @Dto('CreateJobRequest', { description: 'A job application the user is tracking.' })
 * export class CreateJobRequest { … }
 *
 * @Dto('Category', { maxDepth: 8 }) // a tree: input deeper than 8 levels is TOO_DEEP
 * export class Category { … }
 *
 * @Dto() // named 'SalaryRange'
 * export class SalaryRange { … }
 */
export function Dto(name?: string, options?: DtoOptions) {
  assertMaxDepth(`@Dto(${name === undefined ? '' : `'${name}'`})`, options?.maxDepth);
  // `ClassTarget`: any class, one with a protected or private constructor too.
  return (target: ClassTarget): void => {
    const dtoName = name ?? classNameOf(target);
    assertDtoName(dtoName);
    registerDtoName(dtoName, target);
    const meta = ownMeta(target);
    meta.name = dtoName;
    const { maxDepth, ...doc } = options ?? {};
    if (Object.keys(doc).length > 0) meta.doc = doc;
    if (maxDepth !== undefined) meta.maxDepth = maxDepth;
  };
}

/** A DTO name must be a valid OpenAPI component name that the package does not use itself. */
function assertDtoName(name: string): void {
  if (name === '') throw new Error("nest-zod-kit: @Dto('') needs a name.");
  if (!isComponentName(name)) {
    throw new Error(
      `nest-zod-kit: @Dto('${name}'): a DTO name is an OpenAPI component name and may hold only letters, digits, '.', '_' and '-'.`,
    );
  }
  if (RESERVED_DTO_NAMES.has(name)) {
    throw new Error(
      `nest-zod-kit: @Dto('${name}'): the package documents its own component under this name. Choose another.`,
    );
  }
}

/** The class name `@Dto()` falls back to; a name that looks minified is warned about outside production. */
function classNameOf(target: ClassTarget): string {
  const { name } = target;
  if (name === '') {
    throw new Error("nest-zod-kit: @Dto() needs a name for an anonymous class: @Dto('CreateJobRequest').");
  }
  if (name.length <= MINIFIED_NAME_LENGTH && !isProduction()) {
    console.warn(
      `nest-zod-kit: @Dto() named the DTO '${name}' after its class, which looks minified. Give it a name: @Dto('CreateJobRequest').`,
    );
  }
  return name;
}

/** The package's own codes: their messages are app-wide, so a `@Check` cannot give one a message. */
const BUILT_IN_CODES: ReadonlySet<string> = new Set(Object.values(ErrorCode));

/** Options of `@Check`. */
export interface CheckOptions<T> {
  /** Code reported when the check fails, UPPER_SNAKE_CASE, e.g. `SALARY_RANGE`. */
  readonly error: string;
  /**
   * Field the error belongs to, relative to this DTO, e.g. `['maxPaisa']`, or inside a nested
   * one, e.g. `['salary', 'max']` (the first key is one of this DTO's). Root when left out.
   */
  readonly path?: readonly [] | readonly [Extract<keyof T, string> | number, ...(string | number)[]];
  /** Params reported with the code (`details[].params`), for its message: `{ max: 5 }` fills `{max}`. */
  readonly params?: Readonly<Record<string, unknown>>;
  /** Message for `error` when server-side messages are on. */
  readonly message?: LocalizedMessage;
}

/**
 * A rule across fields of one DTO. It runs after the fields are valid.
 * Inside a nested DTO, the path is prefixed with where the DTO sits (`salary.maxPaisa`).
 * A code that is not UPPER_SNAKE_CASE, or a `message` for a built-in code, throws when the
 * decorator is created. Several `@Check`s run (and report) in source order, top to bottom.
 *
 * @example
 * @Check((s: SalaryRange) => s.maxPaisa >= s.minPaisa, { error: 'SALARY_RANGE', path: ['maxPaisa'] })
 */
export function Check<T>(fn: (obj: T) => boolean, options: CheckOptions<T>): (target: ClassTarget<T>) => void {
  if (!isErrorCode(options.error)) {
    throw new Error(
      `nest-zod-kit: @Check error '${options.error}' must be an UPPER_SNAKE_CASE code, e.g. 'SALARY_RANGE'.`,
    );
  }
  if (options.message !== undefined) {
    if (BUILT_IN_CODES.has(options.error)) {
      throw new Error(
        `nest-zod-kit: @Check: 'message' needs a code of your own: '${options.error}' is built in and its message is app-wide. Reword built-in codes in messages.catalog.`,
      );
    }
    registerCodeMessage(options.error, options.message);
  }
  // `ClassTarget<T>`: the check's parameter type must be what the class makes, so `@Check((a: A) => …)` on another
  // class fails to compile; a class with a protected or private constructor is accepted.
  return (target: ClassTarget<T>): void => {
    // Class decorators run bottom-up: `unshift` keeps the checks (and their issues) in source order.
    ownMeta(target).checks.unshift({
      fn,
      error: options.error,
      ...(options.path ? { path: options.path } : {}),
      ...(options.params ? { params: options.params } : {}),
    });
  };
}
