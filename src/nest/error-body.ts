import { ErrorCode } from '../core/errors.js';
import { DEFAULT_LOCALE, DEFAULT_LOCALES, resolveLocale } from '../core/messages/locale.js';
import { summaryMessage, translateDetails } from '../core/messages/translate.js';
import type { IssueDetail, ValidationErrorBody } from '../core/types.js';
import type { NestZodMessagesOptions } from './options.js';

/** The error body, with messages in the request's locale when `messages` is on. */
export function buildErrorBody(
  details: readonly IssueDetail[],
  messages: false | NestZodMessagesOptions,
  request: unknown,
): ValidationErrorBody {
  if (!messages) return { error: { code: ErrorCode.VALIDATION_FAILED, details } };
  const { resolveLocale: fromRequest, ...catalog } = messages;
  const locales = catalog.locales ?? DEFAULT_LOCALES;
  const defaultLocale = catalog.defaultLocale ?? DEFAULT_LOCALE;
  const asked = localeOf(fromRequest, request) ?? headerOf(request, 'accept-language');
  const locale = resolveLocale(asked, locales, defaultLocale);
  const message = summaryMessage(locale, catalog);
  return {
    error: {
      code: ErrorCode.VALIDATION_FAILED,
      ...(message !== undefined ? { message } : {}),
      details: translateDetails(details, locale, catalog),
    },
  };
}

/**
 * The project's own locale of the request. A callback that throws or gives no usable value
 * (not a string, or `''`) leaves the choice to `Accept-Language`: picking a language must
 * never turn a 422 into a 500.
 */
function localeOf(fromRequest: NestZodMessagesOptions['resolveLocale'], request: unknown): string | undefined {
  let locale: unknown;
  try {
    locale = fromRequest?.(request);
  } catch {
    return undefined;
  }
  return typeof locale === 'string' && locale !== '' ? locale : undefined;
}

type Headers = Record<string, string | string[] | undefined>;

/** A header of the HTTP request (Express and Fastify both expose `request.headers`). */
function headerOf(request: unknown, name: string): string | undefined {
  const value = (request as { headers?: Headers } | undefined)?.headers?.[name];
  return Array.isArray(value) ? value.join(',') : value;
}
