/**
 * Field labels for `{attribute}`: which locales' labels fit a template, and which key of a field
 * a label is given under. Internal: used by translate.ts.
 */
import { isObject } from '../values.js';
import { genericAttribute } from './catalog.js';
import { localeFallbacks, normalizeTag } from './locale.js';

/** Labels as `MessagesOptions.attributes` gives them: locale → field → label. Read defensively (plain JavaScript config). */
type Labels = Readonly<Record<string, Readonly<Record<string, string>>>> | undefined;

/** The key of the generic label in `MessagesOptions.attributes`, reported by `missingMessages` when a locale lacks it. */
export const GENERIC_LABEL = '*';

/**
 * Own-property lookup, so a code or field such as `constructor` never hits `Object.prototype`.
 * Options may come from plain JavaScript, so a record that is not an object is ignored.
 */
export function own(record: unknown, key: string): string | undefined {
  if (!isObject(record) || !Object.hasOwn(record, key)) return undefined;
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

/**
 * The entry of a locale-keyed record (`catalog`, `attributes`, a decorator message) for `locale`.
 * Tags match case-insensitively, `_` = `-` (`BN` finds `bn`), as `resolveLocale` matches them;
 * the exact own key wins. Options may come from plain JavaScript, so a record that is not an
 * object gives `undefined`.
 */
export function forLocale(record: unknown, locale: string): unknown {
  if (!isObject(record)) return undefined;
  if (Object.hasOwn(record, locale)) return record[locale];
  const tag = normalizeTag(locale);
  const key = Object.keys(record).find((candidate) => normalizeTag(candidate) === tag);
  return key === undefined ? undefined : record[key];
}

/**
 * Where the labels of a template in `locale` are looked up: the more specific locales of the
 * request's chain in that language first (a `bn` template for a `bn-BD` request uses `bn-BD`
 * labels), then `locale` and its prefixes.
 *
 * @example
 * labelLocales('bn', ['bn-BD', 'bn', 'en']); // ['bn-BD', 'bn']
 */
export function labelLocales(locale: string, chain: readonly string[]): string[] {
  const prefix = `${normalizeTag(locale)}-`;
  const narrower = chain.filter((tag) => normalizeTag(tag).startsWith(prefix));
  return [...new Set([...narrower, ...localeFallbacks(locale)])];
}

/**
 * The label of `field` (`null` for the root) in the first of `locales` that has one: by full
 * path, then by last segment that is not an array index; else the generic label.
 */
export function attributeOf(field: string | null, locales: readonly string[], attributes: Labels): string | undefined {
  const keys = field === null ? [] : labelKeys(field);
  for (const key of keys) {
    const label = firstOwn(
      locales.map((tag) => forLocale(attributes, tag)),
      key,
    );
    if (label !== undefined) return label;
  }
  return genericLabel(locales, attributes);
}

/** The `'*'` label of the first of `locales` that has one, else the first built-in generic label ("This field"). */
export function genericLabel(locales: readonly string[], attributes: Labels): string | undefined {
  const given = firstOwn(
    locales.map((tag) => forLocale(attributes, tag)),
    GENERIC_LABEL,
  );
  return given ?? locales.map((tag) => own(genericAttribute, normalizeTag(tag))).find((label) => label !== undefined);
}

/** The value under `key` in the first of `records` that has one. */
function firstOwn(records: readonly unknown[], key: string): string | undefined {
  for (const record of records) {
    const value = own(record, key);
    if (value !== undefined) return value;
  }
  return undefined;
}

/** Trailing array indexes of a field (`.0.1`), skipped to find the segment a label is given for. */
const TRAILING_INDEXES = /(?:\.\d+)+$/;

/**
 * A key a label can be given under: not empty, not an array index, and none of what a field path
 * writes around a key that is not plain (`["b.c"]`, an escape `\u000a`) or for a cut (`…`); see `fieldPath`.
 */
const PLAIN_KEY = /^(?!\d+$)[^"[\]\\…]+$/;

/**
 * The keys a field's label may be given under: the full path, then its last segment that is not
 * an array index (`addrs.0.city` → `city`, `tags.0` → `tags`). A last segment that is not a
 * plain key (written in brackets, or a cut) has no label of its own.
 *
 * @example
 * labelKeys('salary.max'); // ['salary.max', 'max']
 */
export function labelKeys(field: string): string[] {
  const trimmed = field.replace(TRAILING_INDEXES, '');
  const last = trimmed.slice(trimmed.lastIndexOf('.') + 1);
  return last === field || !PLAIN_KEY.test(last) ? [field] : [field, last];
}
