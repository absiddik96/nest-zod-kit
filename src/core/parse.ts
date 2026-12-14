import { assertMaxDepth, DEFAULT_MAX_DEPTH, parseWithDepth } from './depth.js';
import { type ClassTarget, collectMeta, dtoName } from './metadata.js';
import { type SafeParseResult, toParseResult } from './parse-result.js';
import { schemaOf } from './schema.js';
import type { ErrorsMode } from './types.js';
import { DtoValidationError } from './validation-error.js';

export type { SafeParseResult } from './parse-result.js';
export { DtoValidationError } from './validation-error.js';

/** Options of `parseDto` / `safeParseDto`. */
export interface ParseOptions {
  /** `'first'` (default): the first detail of each field. `'all'`: every detail. */
  readonly errors?: ErrorsMode;
  /**
   * How many levels of objects the input may hold, the root included (a whole number from 1 to
   * 256). Used when the DTO declares none (`@Dto(name, { maxDepth })`); default 32.
   */
  readonly maxDepth?: number;
}

/**
 * Validates `input` against a DTO without throwing. Input nested deeper than the limit (see
 * `ParseOptions.maxDepth`) is one `TOO_DEEP` (`{ max }`), found before the input is parsed.
 *
 * @example
 * const result = safeParseDto(SendEmailJob, payload, { errors: 'all' });
 * if (!result.success) logger.warn({ details: result.details }, 'bad job payload');
 */
export function safeParseDto<T>(dto: ClassTarget<T>, input: unknown, options: ParseOptions = {}): SafeParseResult<T> {
  const result = parseWithDepth(schemaOf(dto), input, depthLimit(dto, options.maxDepth));
  return toParseResult(result, { input, errors: options.errors ?? 'first' });
}

/**
 * Validates `input` against a DTO and returns the parsed value (plain object, typed as the DTO).
 * For job payloads, CLI input, events and WebSocket messages.
 *
 * @throws DtoValidationError
 *
 * @example
 * const job = parseDto(SendEmailJob, payload);
 */
export function parseDto<T>(dto: ClassTarget<T>, input: unknown, options: ParseOptions = {}): T {
  const result = safeParseDto(dto, input, options);
  if (!result.success) throw new DtoValidationError(result.details, dtoName(dto));
  return result.data;
}

/** The depth limit of a parse: the root DTO's own, else the one given, else `DEFAULT_MAX_DEPTH`. */
function depthLimit(dto: ClassTarget, maxDepth: number | undefined): number {
  assertMaxDepth('parse options', maxDepth);
  return collectMeta(dto).maxDepth ?? maxDepth ?? DEFAULT_MAX_DEPTH;
}
