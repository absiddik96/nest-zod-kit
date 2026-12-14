/** Locale negotiation: which supported locale an `Accept-Language` header (or a list of tags) asks for. */

/** Locales answered in when `MessagesOptions.locales` is not given. */
export const DEFAULT_LOCALES: readonly string[] = ['en', 'bn'];

/** Locale used when the request asks for none of the locales (`MessagesOptions.defaultLocale`). */
export const DEFAULT_LOCALE = 'en';

/**
 * Checks the locale settings of `MessagesOptions` once, at setup (`NestZodModule.forRoot`), so a
 * plain-JavaScript misconfiguration fails at startup and never as a 500 on a request.
 *
 * @throws Error when `locales` is not a list of non-empty strings or `defaultLocale` is not a non-empty string
 */
export function assertMessagesOptions(options: { readonly locales?: unknown; readonly defaultLocale?: unknown }): void {
  const { locales, defaultLocale } = options;
  if (locales !== undefined && !(Array.isArray(locales) && locales.every(isLocaleTag))) {
    throw new Error("nest-zod-kit: messages.locales must be a list of locale strings, such as ['en', 'bn'].");
  }
  if (defaultLocale !== undefined && !isLocaleTag(defaultLocale)) {
    throw new Error("nest-zod-kit: messages.defaultLocale must be a locale string, such as 'en'.");
  }
}

function isLocaleTag(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * Picks the locale to answer in.
 *
 * `input` is an `Accept-Language` header (`bn-BD,bn;q=0.9,en;q=0.8`), a plain locale (`bn`),
 * or a list of either (`navigator.languages`). Tags are tried by quality (`q`), then in order.
 * A `q` must be `0` to `1` with at most three decimals (RFC 9110); a tag with any other `q` is
 * ignored. Matching is case-insensitive (`_` = `-`): the tag, then each shorter prefix of it
 * (`zh-Hant-TW` → `zh-Hant` → `zh`), each matched exactly or as the start of a supported locale
 * (`bn` → `bn-BD`). `q=0` refuses a range: no tag and no `*` picks a locale it covers
 * (`en;q=0` refuses `en` and `en-GB`). `*` picks `defaultLocale`, or, when that is refused, the
 * first supported locale that is not. When nothing matches, `defaultLocale` is returned.
 *
 * @example
 * resolveLocale('bn-BD,bn;q=0.9,en;q=0.8', ['en', 'bn'], 'en'); // 'bn'
 */
export function resolveLocale(
  input: string | readonly string[] | undefined | null,
  locales: readonly string[],
  defaultLocale: string,
): string {
  if (typeof input !== 'string' && !Array.isArray(input)) return defaultLocale;
  const header = typeof input === 'string' ? input : input.filter((v: unknown) => typeof v === 'string').join(',');
  const { wanted, refused } = parseAcceptLanguage(header);
  const allowed = (tag: string): boolean => !refused.some((range) => covers(range, tag));
  const supported = locales.map((locale) => ({ locale, tag: normalizeTag(locale) })).filter((s) => allowed(s.tag));
  for (const tag of wanted) {
    if (tag !== '*') {
      const match = matchLocale(tag, supported);
      if (match !== undefined) return match;
    } else if (allowed(normalizeTag(defaultLocale))) {
      return defaultLocale;
    } else if (supported[0] !== undefined) {
      return supported[0].locale;
    }
  }
  return defaultLocale;
}

/**
 * The locale and each shorter prefix of it, longest first: `zh-Hant-TW` → `zh-Hant`, `zh`.
 * A prefix that would end in a one-letter subtag is skipped (RFC 4647 lookup): `de-x-foo` → `de`.
 *
 * @example
 * localeFallbacks('bn-BD'); // ['bn-BD', 'bn']
 */
export function localeFallbacks(locale: string): string[] {
  const parts = locale.split(/[-_]/);
  const chain = [locale];
  for (let length = parts.length - 1; length > 0; length--) {
    if (parts[length - 1]?.length !== 1) chain.push(parts.slice(0, length).join('-'));
  }
  return chain.filter((tag) => tag !== '');
}

/** A supported locale with its normalized tag. */
interface Supported {
  readonly locale: string;
  readonly tag: string;
}

/** One entry of an `Accept-Language` header. */
interface Entry {
  readonly tag: string;
  readonly q: number;
  readonly index: number;
}

/** The tags of an `Accept-Language` header, best first (`q` > 0), and the ranges it refuses (`q=0`). */
function parseAcceptLanguage(header: string): { wanted: string[]; refused: string[] } {
  const entries = header.split(',').flatMap((part, index): Entry[] => {
    const [rawTag = '', ...params] = part.split(';');
    const tag = normalizeTag(rawTag);
    const q = quality(params);
    return tag === '' || q === undefined ? [] : [{ tag, q, index }];
  });
  const wanted = entries.filter((entry) => entry.q > 0).sort((a, b) => b.q - a.q || a.index - b.index);
  const refused = entries.filter((entry) => entry.q === 0 && entry.tag !== '*');
  return { wanted: wanted.map((entry) => entry.tag), refused: refused.map((entry) => entry.tag) };
}

/** RFC 9110 `qvalue`: `0` to `1` with at most three decimals. */
const QVALUE = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/;

/** The `q` of a tag's parameters: `1` when absent, `undefined` (the tag is ignored) when it is not a valid `qvalue`. */
function quality(params: readonly string[]): number | undefined {
  let q: number | undefined = 1;
  for (const param of params) {
    // Split at the first `=` only: in `q=0.5=3` the value is `0.5=3`, which is not a `qvalue`.
    const equals = param.indexOf('=');
    const key = (equals === -1 ? param : param.slice(0, equals)).trim();
    const value = equals === -1 ? '' : param.slice(equals + 1).trim();
    if (key.toLowerCase() === 'q') q = QVALUE.test(value) ? Number(value) : undefined;
  }
  return q;
}

/** True when the language range `range` covers `tag`: the same, or a prefix of it (`en` covers `en-gb`). */
function covers(range: string, tag: string): boolean {
  return tag === range || tag.startsWith(`${range}-`);
}

/** The supported locale `tag` matches: it or a shorter prefix of it, exactly or as the start of a supported tag. */
function matchLocale(tag: string, supported: readonly Supported[]): string | undefined {
  for (const prefix of localeFallbacks(tag)) {
    const match = supported.find((s) => s.tag === prefix) ?? supported.find((s) => covers(prefix, s.tag));
    if (match !== undefined) return match.locale;
  }
  return undefined;
}

/** A tag as compared: trimmed, `_` → `-`, lower case (`BN_bd` → `bn-bd`). */
export function normalizeTag(tag: string): string {
  return tag.trim().replace(/_/g, '-').toLowerCase();
}
