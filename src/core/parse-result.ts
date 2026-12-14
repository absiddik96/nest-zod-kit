import type { z } from 'zod';
import { type ToDetailsOptions, toIssueDetails } from './errors.js';
import type { IssueDetail } from './types.js';

/** The parsed value, or the details of why the input was rejected. */
export type SafeParseResult<T> =
  { readonly success: true; readonly data: T } | { readonly success: false; readonly details: readonly IssueDetail[] };

/**
 * A zod `safeParse` result (parsed with `{ reportInput: true }`) as a `SafeParseResult`: the
 * data, or the issues turned into `details` (see `toIssueDetails` for `options`).
 */
export function toParseResult<T>(result: z.ZodSafeParseResult<T>, options: ToDetailsOptions): SafeParseResult<T> {
  if (result.success) return { success: true, data: result.data };
  return { success: false, details: toIssueDetails(result.error.issues, options) };
}
