import type { z } from 'zod';
import { echo } from './field-path.js';
import { capIssues, capUnknownFields } from './issue-caps.js';
import { mapIssue } from './issue-mapping.js';
import type { ErrorsMode, IssueDetail } from './types.js';

export { ErrorCode, isErrorCode } from './error-codes.js';

/** Details `describeIssues` lists before `… and N more`. */
const DESCRIBED_ISSUES = 10;

/** Options of `toIssueDetails`. */
export interface ToDetailsOptions {
  /**
   * The value that was parsed. Without `reportInput` it tells a blank literal, enum or union value
   * (`REQUIRED`) apart from a wrong one.
   */
  readonly input?: unknown;
  /** `'first'` (default): the first detail of each field. `'all'`: every detail. */
  readonly errors?: ErrorsMode;
}

/**
 * Turns zod issues into `details` entries: a dot path, a stable code and its params.
 *
 * Parse with `{ reportInput: true }`: the issues then carry the value, so a missing or `null`
 * value is told apart from a wrong one (`REQUIRED` vs `INVALID_TYPE`). Without it, zod's default
 * English message is read instead, which fails for other zod locales and custom messages
 * (those become `INVALID_TYPE`, or the message's code). Passing the parsed value as `input` also
 * makes a missing literal, enum or union of literals `REQUIRED` without `reportInput`.
 *
 * After `MAX_UNKNOWN_FIELDS` `UNKNOWN_FIELD` details, one `TOO_MANY_UNKNOWN_FIELDS`
 * (`{ max, count }`, field `null`) stands for the rest; after `MAX_ISSUES` details in all, one
 * `TOO_MANY_ISSUES` (`{ max, count }`, field `null`). Every path segment that may come from the
 * client (unknown keys, record and map keys) is escaped and cut to `MAX_ECHO_LENGTH` characters.
 *
 * @example
 * const result = schema.safeParse(input, { reportInput: true });
 * if (!result.success) return toIssueDetails(result.error.issues, { errors: 'first' });
 */
export function toIssueDetails(issues: readonly z.core.$ZodIssue[], options: ToDetailsOptions = {}): IssueDetail[] {
  const parsed = 'input' in options ? { input: options.input } : undefined;
  const details = issues.flatMap((issue) => mapIssue(issue, parsed));
  return capIssues(capUnknownFields(options.errors === 'all' ? details : firstPerField(details)));
}

/**
 * One line for logs and error messages: `"company REQUIRED, tags.0 TOO_LONG"`, codes only (never
 * input values). Fields are escaped (control characters as `\uXXXX`) and cut to 100 characters,
 * so client-sent keys cannot forge log lines; after `limit` (`DESCRIBED_ISSUES`) details, `… and N more`.
 *
 * @example
 * logger.warn(`bad job payload: ${describeIssues(result.details)}`);
 */
export function describeIssues(details: readonly IssueDetail[], limit = DESCRIBED_ISSUES): string {
  const shown = details.slice(0, Math.max(0, limit)).map((detail) => describeIssue(detail.field, detail.code));
  const rest = details.length - shown.length;
  const more = rest > 0 ? `… and ${String(rest)} more` : '';
  return [shown.join(', '), more].filter((part) => part !== '').join(' ');
}

/**
 * One issue for a log line or an error message: `"tags.0 TOO_LONG"`, `"(root) SALARY_RANGE"` for
 * a `null` field. Both parts are escaped and cut like client-sent keys (see `describeIssues`).
 */
export function describeIssue(field: string | null, code: string): string {
  return `${echo(field ?? '(root)')} ${echo(code)}`;
}

/** The first detail of each field, in order: what `errors: 'first'` reports. */
export function firstPerField(details: readonly IssueDetail[]): IssueDetail[] {
  const seen = new Set<string | null>();
  return details.filter((detail) => {
    if (seen.has(detail.field)) return false;
    seen.add(detail.field);
    return true;
  });
}
