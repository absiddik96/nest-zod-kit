/**
 * nest-zod-kit/nest: the NestJS integration. Import decorators and `parseDto` from
 * `nest-zod-kit/core`; this entry has only what wires them into a Nest app.
 *
 * HTTP first: the pipe fails closed on HTTP routes only. A microservice `@Payload()`, a gateway
 * `@MessageBody()` or a resolver `@Args()` typed with a `@Dto` class is validated; without one it
 * passes through: call `parseDto` / `safeParseDto` from `nest-zod-kit/core` and map `details` to
 * your transport's error format.
 */
export { NestZodModule, type NestZodModuleAsyncOptions } from './module.js';
export type { NestZodMessagesOptions, NestZodModuleOptions, ResolvedNestZodOptions } from './options.js';
export { ZodValidationPipe } from './pipe.js';
export { DtoValidationFilter, validationFilter } from './filter.js';
export { DtoValidationHttpException, fieldError } from './validation-exception.js';
export type { ValidationErrorBody } from '../core/types.js';
export { Returns, type ReturnsSpec } from './returns.js';
export { MissingReturnsError, MissingSchemaError, ReturnsMismatchError } from './errors.js';
export { type BinderReport, NEST_ZOD_BINDER, NEST_ZOD_OPTIONS, type RouteViolation } from './tokens.js';
export {
  createOpenApiDocument,
  type OpenApiConfig,
  type OpenApiDocument,
  type OpenApiDocumentOptions,
} from './openapi-document.js';
