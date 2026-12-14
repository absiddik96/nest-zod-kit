/**
 * Formatting of message params for a locale, with `Intl`. A tag `Intl` rejects falls back to plain text.
 * Formatters are built once per locale and kind, then reused: building one costs far more than using it.
 */

/** Params that hold a bound, and so may be a date: `TOO_EARLY { min }`, `TOO_LATE { max }`. */
const DATE_PARAMS = new Set(['min', 'max']);

/**
 * A param value written for `locale`: numbers with the locale's digits and grouping; lists joined
 * with "or" (for `options`, whose numbers get no grouping: they are values, not amounts) or
 * "and"; a `min`/`max` that is a date written out (`YYYY-MM-DD` as a date, an ISO date-time with
 * `Z` or an offset as a date and time in UTC). Any other `Date` as its ISO string; anything else
 * as `String()` gives it.
 *
 * Params may come from the developer's own `@Check({ params })` or `fieldError(…, params)`, so any
 * value is possible: one that cannot be written (`String()` throws for a null-prototype object)
 * gives `undefined`, and the template is skipped instead of turning a 422 into a 500.
 */
export function formatValue(value: unknown, name: string, locale: string): string | undefined {
  try {
    return write(value, name, locale);
  } catch {
    return undefined;
  }
}

function write(value: unknown, name: string, locale: string): string {
  if (typeof value === 'number' || typeof value === 'bigint') return formatNumber(value, locale, 'amount');
  if (Array.isArray(value)) return formatArray(value, name, locale);
  if (value instanceof Date) return formatDateObject(value, locale, DATE_PARAMS.has(name));
  if (typeof value === 'string' && DATE_PARAMS.has(name)) return formatDateString(value, locale) ?? value;
  return String(value);
}

/**
 * A list param: numbers with the locale's digits, nested lists flattened, anything else as
 * `String()` gives it. A hole in a sparse array is written as `''`.
 */
function formatArray(items: readonly unknown[], name: string, locale: string): string {
  const style = name === 'options' ? 'value' : 'amount';
  // `Array.from` visits holes (as `undefined`); `map` would keep them, and `Intl.ListFormat` throws on a hole.
  const written = Array.from(items, (item: unknown) => (item === undefined ? '' : formatItem(item, style, locale)));
  return formatList(written, locale, name === 'options' ? 'disjunction' : 'conjunction');
}

function formatItem(item: unknown, style: NumberStyle, locale: string): string {
  if (typeof item === 'number' || typeof item === 'bigint') return formatNumber(item, locale, style);
  if (Array.isArray(item)) return formatArray(item, '', locale);
  return String(item);
}

/**
 * The plural category (`Intl.PluralRules`) of a count in `locale`: `'one'` for 1 in English.
 * A bigint (`1n`) or a whole-number string (`'1'`) counts as its number, since it is written the
 * same way. `undefined` when `count` is no finite number or `Intl` rejects the locale.
 */
export function pluralCategory(count: unknown, locale: string): string | undefined {
  const value = countOf(count);
  if (value === undefined) return undefined;
  return cached(pluralRules, locale, () => new Intl.PluralRules(locale))?.select(value);
}

/** A whole-number string: `'1.0'` is not one ("1.0 characters" is plural in English). */
const WHOLE_NUMBER = /^-?\d+$/;

function countOf(count: unknown): number | undefined {
  const isCount =
    typeof count === 'number' || typeof count === 'bigint' || (typeof count === 'string' && WHOLE_NUMBER.test(count));
  const value = isCount ? Number(count) : Number.NaN;
  return Number.isFinite(value) ? value : undefined;
}

/** `amount`: grouped (`1,000`); `value`: an option such as `1000`, written without grouping. */
type NumberStyle = 'amount' | 'value';

function formatNumber(value: number | bigint, locale: string, style: NumberStyle): string {
  const format = cached(numberFormats, `${style}|${locale}`, () => newNumberFormat(locale, style));
  return format?.format(value) ?? String(value);
}

/** The most fraction digits `Intl.NumberFormat` shows, so a param is never rounded. */
const ALL_FRACTION_DIGITS = 20;

function newNumberFormat(locale: string, style: NumberStyle): Intl.NumberFormat {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: ALL_FRACTION_DIGITS, useGrouping: style === 'amount' });
}

function formatList(items: string[], locale: string, type: 'conjunction' | 'disjunction'): string {
  const format = cached(listFormats, `${type}|${locale}`, () => new Intl.ListFormat(locale, { type }));
  return format?.format(items) ?? items.join(', ');
}

/**
 * A `Date`: a bound is written with its time (UTC), any other param as its ISO string.
 * An invalid date stays as `String()` gives it.
 */
function formatDateObject(value: Date, locale: string, isBound: boolean): string {
  if (Number.isNaN(value.getTime())) return String(value);
  const written = isBound ? dateFormat(locale, 'dateTime')?.format(value) : undefined;
  return written ?? value.toISOString();
}

/** `YYYY-MM-DD`: a calendar date. */
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** An ISO date-time with `Z` or an offset; a local time (neither) names no single instant. */
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** A date or date-time string written out, or `undefined` when it is neither (or not a real one). */
function formatDateString(value: string, locale: string): string | undefined {
  const date = DATE_ONLY.exec(value);
  if (date) return formatCalendarDate(date, locale);
  if (!DATE_TIME.test(value)) return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : dateFormat(locale, 'dateTime')?.format(time);
}

/**
 * A `DATE_ONLY` match written out; `undefined` for a date that does not exist (`2024-02-30`) and
 * for year 0, which calendars write as 1 BC ("Jan 1, 1" would read as year 1).
 */
function formatCalendarDate(match: RegExpExecArray, locale: string): string | undefined {
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  // `setUTCFullYear`, not `Date.UTC`: `Date.UTC` reads years 0–99 as 1900–1999.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (year === 0 || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  return dateFormat(locale, 'date')?.format(date);
}

/** `date`: a calendar date; `dateTime`: a date and time of day, both in UTC. */
type DateStyle = 'date' | 'dateTime';

const DATE_STYLES: Readonly<Record<DateStyle, Intl.DateTimeFormatOptions>> = {
  date: { dateStyle: 'medium', timeZone: 'UTC' },
  dateTime: { dateStyle: 'medium', timeStyle: 'long', timeZone: 'UTC' },
};

function dateFormat(locale: string, style: DateStyle): Intl.DateTimeFormat | undefined {
  return cached(dateFormats, `${style}|${locale}`, () => new Intl.DateTimeFormat(locale, DATE_STYLES[style]));
}

/**
 * Most formatters kept per kind. Locales normally come from a short configured list; the cap
 * keeps a caller that passes arbitrary tags from growing a cache without end.
 */
const CACHE_LIMIT = 100;

const numberFormats = new Map<string, Intl.NumberFormat | null>();
const listFormats = new Map<string, Intl.ListFormat | null>();
const dateFormats = new Map<string, Intl.DateTimeFormat | null>();
const pluralRules = new Map<string, Intl.PluralRules | null>();

/** The formatter under `key`, built on first use; `undefined` when `Intl` rejects the locale (remembered too). */
function cached<F>(cache: Map<string, F | null>, key: string, create: () => F): F | undefined {
  let format = cache.get(key);
  if (format === undefined) {
    format = tryCreate(create);
    if (cache.size >= CACHE_LIMIT) cache.clear();
    cache.set(key, format);
  }
  return format ?? undefined;
}

function tryCreate<F>(create: () => F): F | null {
  try {
    return create();
  } catch {
    return null;
  }
}
