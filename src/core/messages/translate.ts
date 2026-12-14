import { ErrorCode } from '../error-codes.js';
import { decoratorMessages } from '../code-messages.js';
import type { IssueDetail, LocalizedMessage } from '../types.js';
import { isObject } from '../values.js';
import { bn, en, EXCLUSIVE, PLURAL_PARAMS } from './catalog.js';
import { formatValue, pluralCategory } from './format.js';
import { attributeOf, forLocale, GENERIC_LABEL, genericLabel, labelLocales, own } from './labels.js';
import { DEFAULT_LOCALE, DEFAULT_LOCALES, localeFallbacks } from './locale.js';

// Locale negotiation lives in locale.ts; re-exported so the public entry keeps `resolveLocale`.
export { resolveLocale } from './locale.js';

/** Message settings shared by the server (pipe, filter) and the client. */
export interface MessagesOptions {
  /** Locales the app answers in, e.g. `['bn', 'en']`. Default `['en', 'bn']`. */
  readonly locales?: readonly string[];
  /** Locale used when the request asks for none of `locales`, and when a template is missing. Default `'en'`. */
  readonly defaultLocale?: string;
  /**
   * Extra or replacement templates: locale → code → template, e.g.
   * `{ bn: { INVALID_PHONE: '{attribute} সঠিক মোবাইল নম্বর নয়।' } }`.
   * Placeholders: `{attribute}` and any param of the code (`{min}`, `{max}`, `{options}`, …).
   */
  readonly catalog?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /**
   * Human labels for fields (like Laravel's validation attributes): locale → field → label,
   * e.g. `{ bn: { email: 'ইমেইল' } }`. A label is looked up by the full field path
   * (`salary.max`), then by its last non-numeric segment (`max`).
   * The key `'*'` replaces the generic label ("This field"); a locale other than `en` and `bn`
   * needs one (`{ fr: { '*': 'Ce champ' } }`), or every template with `{attribute}` is skipped.
   */
  readonly attributes?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

/** Built-in templates: locale → code → template, for every code in `ErrorCode` (`en`, `bn`). */
export const defaultCatalog: Readonly<Record<string, Readonly<Record<string, string>>>> = { en, bn };

const SUMMARY = ErrorCode.VALIDATION_FAILED;

/**
 * Adds a human `message` to each detail, in `locale`.
 *
 * Locales tried in order: `locale`, its shorter prefixes (`bn-BD` → `bn`), then `defaultLocale`
 * and its prefixes. Template lookup per locale: message registered by a decorator
 * (`{ error, message }`) → `options.catalog[locale]` → `defaultCatalog[locale]`.
 * An exclusive bound (`params.inclusive === false`, e.g. `TOO_SMALL` from `.positive()`) looks for
 * `'<CODE>.exclusive'` ("must be greater than {min}") in both catalogs first. A built-in code with
 * a count looks for `'<CODE>.<plural category>'` (`'TOO_LONG.one'`: "at most 1 character";
 * categories from `Intl.PluralRules`) before the plain code, in `catalog` (variant, then code), then
 * in `defaultCatalog`: your own `TOO_LONG` also covers a count of 1. A template whose placeholders
 * cannot all be filled is skipped. When nothing fits, the detail is returned as it is (without `message`).
 * Locale keys of `catalog` and `attributes` match case-insensitively (`BN` finds `bn`).
 *
 * `{attribute}` is the field's label from `options.attributes` (in the template's locale or a
 * shorter prefix of it), else the `'*'` label, else the built-in generic one ("This field", `en` and `bn` only).
 * Numbers are formatted for the locale (`৩০০` in `bn`), `options` lists are joined with
 * "or" (`Intl.ListFormat`), and dates (`2024-01-31`) are written out for the locale.
 */
export function translateDetails(
  details: readonly IssueDetail[],
  locale: string,
  options: MessagesOptions = {},
): IssueDetail[] {
  const chain = localeChain(locale, options);
  return details.map((detail) => {
    const message = firstMessage(chain, detail, options);
    return message === undefined ? detail : { ...detail, message };
  });
}

/** The top-level `VALIDATION_FAILED` message in `locale` (falls back to `defaultLocale`). */
export function summaryMessage(locale: string, options: MessagesOptions = {}): string | undefined {
  return firstMessage(localeChain(locale, options), { field: null, code: SUMMARY }, options);
}

/**
 * For a CI check: every `{ locale, code }` of the configured locales (`options.locales`)
 * that has no template in any source (decorator message, `options.catalog`, `defaultCatalog`),
 * looked up in the locale and its shorter prefixes (`bn-BD` → `bn`). A locale with no generic
 * label (`attributes[locale]['*']`, built in for `en` and `bn`) is reported as `{ locale, code: '*' }`.
 * The fallback to `defaultLocale` is not counted, so each locale is checked on its own.
 *
 * @example
 * expect(missingMessages([...Object.values(ErrorCode), 'INVALID_PHONE'], messages)).toEqual([]);
 */
export function missingMessages(
  codes: Iterable<string>,
  options: MessagesOptions = {},
): { locale: string; code: string }[] {
  const unique = [...new Set(codes)];
  return (options.locales ?? DEFAULT_LOCALES).flatMap((locale) => {
    const fallbacks = localeFallbacks(locale);
    const missing = unique.filter((code) => fallbacks.every((tag) => candidates({ code }, tag, options).length === 0));
    if (genericLabel(fallbacks, options.attributes) === undefined) missing.push(GENERIC_LABEL);
    return missing.map((code) => ({ locale, code }));
  });
}

/** What filling a template needs: the detail, the locale it is written in, where labels are looked up, and the options. */
interface RenderContext {
  readonly detail: IssueDetail;
  readonly locale: string;
  /** The locales whose labels fit the template's locale, most specific first (`bn-BD`, `bn`). */
  readonly labelLocales: readonly string[];
  readonly options: MessagesOptions;
}

/**
 * `locale` and its prefixes, then `defaultLocale` and its prefixes, each once. A `defaultLocale`
 * that is not a string (plain JavaScript) counts as `'en'`: `assertMessagesOptions` reports it at
 * setup, and a request must never fail on it.
 */
function localeChain(locale: string, options: MessagesOptions): string[] {
  const fallback = typeof options.defaultLocale === 'string' ? options.defaultLocale : DEFAULT_LOCALE;
  return [...new Set([...localeFallbacks(locale), ...localeFallbacks(fallback)])];
}

/** The message of `detail` in the first locale of `chain` that has a template that fits. */
function firstMessage(chain: readonly string[], detail: IssueDetail, options: MessagesOptions): string | undefined {
  for (const locale of chain) {
    const message = render({ detail, locale, labelLocales: labelLocales(locale, chain), options });
    if (message !== undefined) return message;
  }
  return undefined;
}

/**
 * Templates of the detail's code in `locale`, in lookup order. An exclusive variant comes first in
 * both catalogs: "at least {min}" would be wrong for an exclusive bound. A plural variant only
 * refines wording ("1 characters"), so your own template for the code wins over a built-in variant.
 */
function candidates(detail: Pick<IssueDetail, 'code' | 'params'>, locale: string, options: MessagesOptions): string[] {
  const { code } = detail;
  const [catalog, builtIn] = [forLocale(options.catalog, locale), forLocale(defaultCatalog, locale)];
  const exclusive = paramOf(detail, 'inclusive') === false ? `${code}${EXCLUSIVE}` : undefined;
  const plural = pluralKey(detail, locale);
  return [
    fromLocalized(decoratorMessages().get(code), locale),
    ...[catalog, builtIn].map((templates) => (exclusive === undefined ? undefined : own(templates, exclusive))),
    ...[catalog, builtIn].flatMap((templates) => [
      plural === undefined ? undefined : own(templates, plural),
      own(templates, code),
    ]),
  ].filter((t): t is string => typeof t === 'string');
}

/** `'<CODE>.<plural category>'` for a built-in code with a count (`'TOO_LONG.one'`), else `undefined`. */
function pluralKey(detail: Pick<IssueDetail, 'code' | 'params'>, locale: string): string | undefined {
  const { code } = detail;
  const countParam = Object.hasOwn(PLURAL_PARAMS, code) ? PLURAL_PARAMS[code] : undefined;
  const category = countParam === undefined ? undefined : pluralCategory(paramOf(detail, countParam), locale);
  return category === undefined ? undefined : `${code}.${category}`;
}

/** A decorator message: a plain string serves every locale, a record only its own. */
function fromLocalized(message: LocalizedMessage | undefined, locale: string): string | undefined {
  const template = typeof message === 'string' ? message : forLocale(message, locale);
  return typeof template === 'string' ? template : undefined;
}

/** The first template of the detail's code whose placeholders can all be filled. */
function render(context: RenderContext): string | undefined {
  for (const template of candidates(context.detail, context.locale, context.options)) {
    const message = fill(compile(template), context);
    if (message !== undefined) return message;
  }
  return undefined;
}

/** Splitting on a capturing group puts the placeholder names at the odd indexes. */
const PLACEHOLDER_SPLIT = /\{(\w+)\}/;

/** Most compiled templates kept; templates come from catalogs and decorators, so this is rarely reached. */
const TEMPLATE_CACHE_LIMIT = 1000;
const compiled = new Map<string, readonly string[]>();

/** A template split once into text (even indexes) and placeholder names (odd indexes). */
function compile(template: string): readonly string[] {
  let pieces = compiled.get(template);
  if (pieces === undefined) {
    pieces = template.split(PLACEHOLDER_SPLIT);
    if (compiled.size >= TEMPLATE_CACHE_LIMIT) compiled.clear();
    compiled.set(template, pieces);
  }
  return pieces;
}

/** The template with every placeholder filled, or `undefined` when one has no value. */
function fill(pieces: readonly string[], context: RenderContext): string | undefined {
  let out = '';
  for (const [index, piece] of pieces.entries()) {
    const text = index % 2 === 0 ? piece : placeholderValue(piece, context);
    if (text === undefined) return undefined;
    out += text;
  }
  return out;
}

function placeholderValue(name: string, context: RenderContext): string | undefined {
  if (name === 'attribute') return attributeOf(context.detail.field, context.labelLocales, context.options.attributes);
  const value = paramOf(context.detail, name);
  return value === undefined ? undefined : formatValue(value, name, context.locale);
}

/**
 * A param of the detail; `null` counts as missing. Params may come from the developer's own code,
 * so one that cannot be read (a throwing getter or Proxy trap) counts as missing too: the template
 * is skipped instead of turning a 422 into a 500.
 */
function paramOf(detail: Pick<IssueDetail, 'params'>, name: string): unknown {
  try {
    const params: unknown = detail.params;
    if (!isObject(params) || !Object.hasOwn(params, name)) return undefined;
    return params[name] ?? undefined;
  } catch {
    return undefined;
  }
}
