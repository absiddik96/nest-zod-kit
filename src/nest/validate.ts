import type { ArgumentMetadata } from '@nestjs/common';
import { DEFAULT_MAX_DEPTH, parseWithDepth } from '../core/depth.js';
import { ErrorCode, isErrorCode } from '../core/error-codes.js';
import { firstPerField } from '../core/errors.js';
import { fieldPath } from '../core/field-path.js';
import { capIssues, capUnknownFields } from '../core/issue-caps.js';
import { type SafeParseResult, toParseResult } from '../core/parse-result.js';
import { adaptRawSchema } from '../core/raw-schema.js';
import type { ErrorsMode, IssueDetail } from '../core/types.js';
import { standardValidate } from '../core/standard-schema-internals.js';
import { isClassicZodSchema } from '../core/zod-internals.js';

/** A Standard Schema (zod, valibot, arktype, …), as Nest types it. */
export type StandardSchema = NonNullable<ArgumentMetadata['schema']>;
type StandardResult = Awaited<ReturnType<StandardSchema['~standard']['validate']>>;
type StandardIssue = NonNullable<StandardResult['issues']>[number];

interface SchemaValidateOptions {
  readonly errors: ErrorsMode;
  /** How many levels of objects a zod schema accepts (the module's `maxDepth`); default `DEFAULT_MAX_DEPTH`. */
  readonly maxDepth?: number | undefined;
}

/**
 * Validates `value` against a Standard Schema. Zod schemas give the package's own codes and are
 * adapted like the raw zod of `@Field` (objects reject unknown keys: `UNKNOWN_FIELD`), with input nested deeper than
 * `options.maxDepth` levels of objects reported as `TOO_DEEP`; other libraries give `INVALID`
 * (or their message, when it is written as a code).
 */
export function validateWithSchema(
  schema: StandardSchema,
  value: unknown,
  options: SchemaValidateOptions,
): SafeParseResult<unknown> | Promise<SafeParseResult<unknown>> {
  if (isClassicZodSchema(schema)) {
    const result = parseWithDepth(adaptRawSchema(schema, 'request'), value, options.maxDepth ?? DEFAULT_MAX_DEPTH);
    return toParseResult(result, { input: value, errors: options.errors });
  }
  const result = standardValidate(schema, value);
  return result instanceof Promise
    ? result.then((settled) => fromStandard(settled, options.errors))
    : fromStandard(result, options.errors);
}

/** Capped like zod's issues: at most 20 unknown fields, then at most 100 details in all. */
function fromStandard(result: StandardResult, errors: ErrorsMode): SafeParseResult<unknown> {
  if (!result.issues) return { success: true, data: result.value };
  const details = result.issues.map(toDetail);
  return { success: false, details: capIssues(capUnknownFields(errors === 'all' ? details : firstPerField(details))) };
}

/**
 * A message that is already a code (`'INVALID_PHONE'`) is reported as that code. The path may
 * hold keys the client sent, so it is escaped and cut like every other `field`.
 */
function toDetail(issue: StandardIssue): IssueDetail {
  const path = (issue.path ?? []).map((segment) => (typeof segment === 'object' ? segment.key : segment));
  return {
    field: fieldPath(path),
    code: isErrorCode(issue.message) ? issue.message : ErrorCode.INVALID,
  };
}
