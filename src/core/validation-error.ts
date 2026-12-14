import { describeIssues } from './errors.js';
import type { IssueDetail } from './types.js';

/**
 * Thrown when input does not match a DTO. Transport-neutral: HTTP, WebSocket, jobs, CLI.
 *
 * @example
 * try { parseDto(SendEmailJob, payload); } catch (error) {
 *   if (error instanceof DtoValidationError) logger.warn(error.details);
 * }
 */
export class DtoValidationError extends Error {
  override readonly name = 'DtoValidationError';
  constructor(
    /** Why the input was rejected: one entry per issue (see `IssueDetail`). */
    readonly details: readonly IssueDetail[],
    /** The name of the DTO the input was checked against, when there was one. */
    readonly dto?: string,
  ) {
    super(errorMessage(details, dto));
  }
}

/**
 * `Validation failed for CreateJobRequest: company REQUIRED, tags TOO_MANY`: codes only, never
 * input values, and client-sent keys escaped (see `describeIssues`), so the message is safe to log.
 */
function errorMessage(details: readonly IssueDetail[], dto: string | undefined): string {
  const where = dto ? ` for ${dto}` : '';
  return `Validation failed${where}: ${describeIssues(details)}`;
}
