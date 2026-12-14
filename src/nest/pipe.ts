import { type ArgumentMetadata, Inject, Injectable, type PipeTransform } from '@nestjs/common';
import { type DtoClass, dtoName, isDto } from '../core/metadata.js';
import { type SafeParseResult, safeParseDto } from '../core/parse.js';
import { dtoOfRequestSchema, schemaOf } from '../core/schema.js';
import { missingSchemaErrorOf } from './fail-closed.js';
import { flatSchemaOwner } from './flat-schema.js';
import type { ResolvedNestZodOptions } from './options.js';
import { currentRequest } from './request-scope.js';
import { NEST_ZOD_OPTIONS } from './tokens.js';
import { type StandardSchema, validateWithSchema } from './validate.js';
import { DtoValidationHttpException } from './validation-exception.js';

type Validation = SafeParseResult<unknown> | Promise<SafeParseResult<unknown>>;

/**
 * The global, fail-closed validation pipe (registered by `NestZodModule`).
 *
 * - An argument with a `schema` (`@Body({ schema })`, `@RawBody({ schema })`, a custom param
 *   decorator given `{ schema }`, or the schema the binder wrote for a `@Dto` type) is
 *   validated against it, whatever its kind.
 * - Other `custom` arguments (`@CurrentUser()`, `@UploadedFile()`, `@Headers()`…) pass through.
 * - An argument typed with a `@Dto` class is validated against the class.
 * - An HTTP body/query/param argument with neither was marked by the binder at startup: it
 *   throws `MissingSchemaError` (500), so input is never let through unvalidated.
 * - Anything else passes through: `@Param('id')` (path params are strings; `ParseIntPipe` etc.
 *   run after), and arguments the binder never saw (a microservice `@Payload()`, a gateway
 *   `@MessageBody()`, a resolver `@Args()`), which the handler parses with `parseDto` itself.
 *
 * Invalid input throws `DtoValidationHttpException`; the module's interceptor, which runs around
 * the pipes, turns it into what `exceptionFactory` builds. The value passed on is the parsed
 * value: a plain object, unknown keys rejected, blanks normalized, defaults applied. Input nested
 * deeper than `options.maxDepth` (or the DTO's own `maxDepth`) is `TOO_DEEP`.
 *
 * In a request that `NestZodModule` handles, only the module's own pipe validates: any other
 * `ZodValidationPipe` (`@UsePipes(ZodValidationPipe)`, `useGlobalPipes(new ZodValidationPipe(…))`,
 * an `APP_PIPE` of the project, `@Body(ZodValidationPipe)`) passes values through untouched, so an
 * argument is parsed once. Such a pipe validates only where the module does not run: a hybrid
 * microservice without `inheritAppConfig`, or an app that does not import the module.
 */
@Injectable()
export class ZodValidationPipe implements PipeTransform<unknown, unknown> {
  constructor(@Inject(NEST_ZOD_OPTIONS) private readonly options: ResolvedNestZodOptions) {}

  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    // In a request of the module, its own pipe validates every argument.
    if (!(this instanceof ModuleValidationPipe) && currentRequest() !== undefined) return value;
    // The DTO the schema belongs to wins over the argument's type (`@Body({ schema: schemaOf(A) }) b: B`).
    const dto = dtoOfSchema(metadata.schema) ?? (isDto(metadata.metatype) ? metadata.metatype : undefined);
    const validation = this.validate(value, metadata, dto);
    if (validation === undefined) return value;
    const name = dto ? dtoName(dto) : undefined;
    return validation instanceof Promise
      ? validation.then((result) => this.unwrap(result, name))
      : this.unwrap(validation, name);
  }

  /** `undefined`: the value passes through unvalidated. */
  private validate(value: unknown, metadata: ArgumentMetadata, dto: DtoClass | undefined): Validation | undefined {
    const { schema } = metadata;
    const { errors, maxDepth } = this.options;
    const missing = missingSchemaErrorOf(schema);
    if (missing) throw missing;
    if (schema && !isOwnSchema(schema, dto)) return validateWithSchema(schema, value, { errors, maxDepth });
    if (!dto || (metadata.type === 'custom' && !schema)) return undefined;
    return safeParseDto(dto, value, { errors, maxDepth });
  }

  private unwrap(result: SafeParseResult<unknown>, name: string | undefined): unknown {
    if (result.success) return result.data;
    // In a request of the module, the exception takes the app's status; outside one, this pipe's.
    const status = currentRequest() === undefined ? this.options.status : undefined;
    throw new DtoValidationHttpException(result.details, name, status);
  }
}

/** The pipe `NestZodModule` registers: the one that validates in the requests the module handles. */
class ModuleValidationPipe extends ZodValidationPipe {}

/** The pipe `NestZodModule` registers as `APP_PIPE`. */
export function modulePipe(options: ResolvedNestZodOptions): ZodValidationPipe {
  return new ModuleValidationPipe(options);
}

/**
 * The DTO whose request schema `schema` is (`@Body({ schema: schemaOf(Dto) }) body: unknown`): the
 * value is then parsed as that DTO, with its own `maxDepth` and name.
 */
function dtoOfSchema(schema: unknown): DtoClass | undefined {
  const cls = dtoOfRequestSchema(schema);
  return isDto(cls) ? cls : undefined;
}

/** True when `schema` is the one the binder wrote for `dto`: then the value is parsed as the DTO. */
function isOwnSchema(schema: StandardSchema, dto: DtoClass | undefined): boolean {
  return dto !== undefined && (schema === (schemaOf(dto) as unknown) || flatSchemaOwner(schema) === dto);
}
