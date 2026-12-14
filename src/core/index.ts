/**
 * nest-zod-kit/core: decorators on top of zod, schema building, error mapping and messages.
 * Framework-free; safe to import in the browser.
 */
/** zod itself (the version this package is built on), for `@Field(z.…)` and `customField(z.…)`. */
export { z } from 'zod';

export * from './types.js';
export { type AnyClass, type ClassTarget, type DtoClass, dtoName, isDto, type SchemaMode } from './metadata.js';
export {
  customField,
  type Extend,
  Field,
  type FieldDecorator,
  type ItemSpec,
  type SchemaCarrier,
  type ValueFits,
} from './field.js';
export { schemaOf } from './schema.js';
export * from './decorators/class.js';
export * from './decorators/presence.js';
export * from './decorators/structure.js';
export * from './decorators/string.js';
export * from './decorators/formats.js';
export * from './decorators/intl.js';
export * from './decorators/number.js';
export * from './decorators/scalar.js';
export * from './decorators/date.js';
export * from './decorators/query.js';
export * from './decorators/docs.js';
export * from './decorators/object-id.js';
export * from './mapped.js';
export { describeIssues, ErrorCode, toIssueDetails, type ToDetailsOptions } from './errors.js';
export * from './parse.js';
export * from './messages/translate.js';
export * from './apply-api-errors.js';
