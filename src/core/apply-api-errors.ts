import { ErrorCode } from './errors.js';
import type { IssueDetail } from './types.js';
import { isRecord } from './values.js';

/** Options of `applyApiErrors`. */
export interface ApplyApiErrorsOptions {
  /** Message for a detail the server sent without one (codes-only mode), e.g. from i18next. */
  readonly translate?: (detail: IssueDetail) => string | undefined;
  /** Field name for errors that belong to no field (`field: null`). Default `'root.serverError'`. */
  readonly rootName?: string;
}

/** The shape `setError` gets for each field; matches react-hook-form's `setError`. */
export interface ApiFieldError {
  /** The detail's code, e.g. `TOO_LONG` (react-hook-form shows it as the error type). */
  type: string;
  /** The detail's message, or what `translate` gives; left out when there is neither. */
  message?: string;
}

/**
 * The `setError` callback. Declared as a method so its parameters are checked bivariantly:
 * react-hook-form's typed `UseFormSetError<T>` (whose `name` is a union of the form's paths,
 * narrower than `string`) is accepted as it is.
 */
export type SetApiError = {
  setError(name: string, error: ApiFieldError): void;
}['setError'];

/**
 * Puts the field errors of a `VALIDATION_FAILED` response on a form.
 * Works with react-hook-form (`applyApiErrors(body, form.setError)`) or any similar API.
 *
 * Calls `setError(field, { type: code, message })` once per field, with the first detail
 * for that field. The message is `detail.message` (server-side messages), else
 * `options.translate(detail)`, else left out. Malformed details are skipped.
 *
 * Root errors (`field` null, missing or `""`) go to `rootName`, and so does a field that names
 * no form field: one with a client-sent key the server wrote in brackets (`meta["a.b"]`, `[""]`),
 * with an escape (`\u000a`), or cut short (`…`). Each still carries its own `type` and message.
 *
 * @param body the parsed JSON body of the error response
 * @returns `true` when `body` is a validation error, `false` otherwise (nothing is set)
 *
 * @example
 * if (!applyApiErrors(await res.json(), form.setError)) showToast('Something went wrong');
 */
export function applyApiErrors(body: unknown, setError: SetApiError, options: ApplyApiErrorsOptions = {}): boolean {
  const details = validationDetails(body);
  if (!details) return false;
  const rootName = options.rootName ?? 'root.serverError';
  const done = new Set<string>();
  for (const detail of details) {
    const name = detail.field === null || !FORM_PATH.test(detail.field) ? rootName : detail.field;
    if (done.has(name)) continue;
    done.add(name);
    setError(name, toFieldError(detail, options.translate));
  }
  return true;
}

/**
 * A field a form can hold: no bracketed key, escape or cut (see `fieldPath`), which only
 * client-sent keys get. `""` is not one either.
 */
const FORM_PATH = /^[^[\]"\\…]+$/;

/** The well-formed details of a `VALIDATION_FAILED` body, or `undefined` for any other body. */
function validationDetails(body: unknown): IssueDetail[] | undefined {
  if (!isRecord(body) || !isRecord(body.error)) return undefined;
  const { code, details } = body.error;
  if (code !== ErrorCode.VALIDATION_FAILED || !Array.isArray(details)) return undefined;
  return (details as unknown[]).map(toDetail).filter((detail) => detail !== undefined);
}

function toFieldError(detail: IssueDetail, translate: ApplyApiErrorsOptions['translate']): ApiFieldError {
  const message = detail.message ?? translate?.(detail);
  return typeof message === 'string' ? { type: detail.code, message } : { type: detail.code };
}

/** A clean `IssueDetail` from untrusted JSON, or `undefined` when it is malformed. */
function toDetail(raw: unknown): IssueDetail | undefined {
  if (!isRecord(raw) || typeof raw.code !== 'string' || raw.code === '' || !isFieldValue(raw.field)) return undefined;
  return {
    field: raw.field === undefined || raw.field === '' ? null : raw.field,
    code: raw.code,
    ...(isRecord(raw.params) ? { params: raw.params } : {}),
    ...(typeof raw.message === 'string' ? { message: raw.message } : {}),
  };
}

/** A field as the server may send it: a path, `null` or missing (root), or `""` (treated as root). */
function isFieldValue(value: unknown): value is string | null | undefined {
  return value === null || value === undefined || typeof value === 'string';
}
