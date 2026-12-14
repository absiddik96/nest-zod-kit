import { ErrorCode } from './error-codes.js';
import type { IssueDetail } from './types.js';

/**
 * Caps on how many details one response carries, so a hostile payload cannot make a huge error body.
 * Internal: not exported from the package entries.
 */

/** `UNKNOWN_FIELD` details reported before the rest are summed up in one `TOO_MANY_UNKNOWN_FIELDS`. */
export const MAX_UNKNOWN_FIELDS = 20;

/** Details reported (after `capUnknownFields`) before the rest are summed up in one `TOO_MANY_ISSUES`. */
export const MAX_ISSUES = 100;

const isUnknown = (detail: IssueDetail): boolean => detail.code === ErrorCode.UNKNOWN_FIELD;

/**
 * Keeps the first `MAX_UNKNOWN_FIELDS` `UNKNOWN_FIELD` details and sums up the rest in one
 * `TOO_MANY_UNKNOWN_FIELDS` (`{ max, count }`, field `null`) right after the last one kept.
 */
export function capUnknownFields(details: readonly IssueDetail[]): IssueDetail[] {
  const count = details.filter(isUnknown).length;
  if (count <= MAX_UNKNOWN_FIELDS) return [...details];
  let seen = 0;
  const kept = details.filter((detail) => !isUnknown(detail) || ++seen <= MAX_UNKNOWN_FIELDS);
  const params = { max: MAX_UNKNOWN_FIELDS, count };
  kept.splice(kept.findLastIndex(isUnknown) + 1, 0, { field: null, code: ErrorCode.TOO_MANY_UNKNOWN_FIELDS, params });
  return kept;
}

/**
 * Keeps the first `MAX_ISSUES` details and appends one `TOO_MANY_ISSUES` (`{ max, count }`,
 * field `null`; `count` is how many there were). Run it after `capUnknownFields`.
 */
export function capIssues(details: readonly IssueDetail[]): IssueDetail[] {
  if (details.length <= MAX_ISSUES) return [...details];
  const params = { max: MAX_ISSUES, count: details.length };
  return [...details.slice(0, MAX_ISSUES), { field: null, code: ErrorCode.TOO_MANY_ISSUES, params }];
}
