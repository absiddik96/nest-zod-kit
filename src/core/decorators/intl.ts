import { z } from 'zod';
import { ErrorCode } from '../error-codes.js';
import { extend, type Extend, extendedResponse, type FieldDecorator, fieldDecorator } from '../field.js';
import type { FieldOptions } from '../types.js';

/** Longest IANA time zone name accepted; the longest real one (`America/Argentina/ComodRivadavia`) has 32. */
const TIME_ZONE_MAX_LENGTH = 64;
/** Longest language tag accepted: RFC 5646 section 4.4.1 asks for at least 35 characters. */
const LOCALE_MAX_LENGTH = 35;

/**
 * An IANA time zone name such as `Asia/Dhaka` or `UTC` (whatever `Intl` of the runtime knows).
 * Trimmed; letter case is corrected (`asia/dhaka` → `Asia/Dhaka`), aliases are kept as sent.
 * UTC offsets (`+06:00`) are rejected. Failure code: `INVALID_TIMEZONE`. At most 64 characters.
 * A response schema checks the type only (the output type of an extend callback that changes it).
 *
 * @example
 * @TimeZone() timeZone!: string;
 */
export function TimeZone<R extends z.ZodType = z.ZodString>(
  options: FieldOptions = {},
  extendFn?: Extend<z.ZodString, R>,
): FieldDecorator<z.output<R>> {
  return fieldDecorator<z.output<R>>(
    'TimeZone',
    (mode) => {
      const request = (): z.ZodString =>
        z
          .string()
          .trim()
          .min(1)
          .max(TIME_ZONE_MAX_LENGTH, { abort: true })
          .refine((value) => resolveTimeZone(value) !== undefined, { error: ErrorCode.INVALID_TIMEZONE })
          .overwrite(fixTimeZoneCase);
      if (mode === 'response') return extendedResponse(z.string(), request, extendFn) as z.ZodType<z.output<R>>;
      return extend(request(), extendFn) as z.ZodType<z.output<R>>;
    },
    options,
  );
}

/** The canonical spelling of a zone that differs only in letter case; an alias stays as sent. */
function fixTimeZoneCase(name: string): string {
  const resolved = resolveTimeZone(name);
  return resolved?.toLowerCase() === name.toLowerCase() ? resolved : name;
}

/** Zone names remembered by `resolveTimeZone`, valid or not; cleared when full, so a flood of names cannot grow it. */
const TIME_ZONE_CACHE_LIMIT = 500;
const resolvedTimeZones = new Map<string, string | null>();

/**
 * The runtime's spelling of a time zone, or `undefined`. `Intl.DateTimeFormat` is slow to build
 * (tens of µs, more when it throws), and `@TimeZone` asks twice per value (check, then fix the
 * case): the answer is cached.
 */
function resolveTimeZone(name: string): string | undefined {
  let resolved = resolvedTimeZones.get(name);
  if (resolved === undefined) {
    resolved = lookUpTimeZone(name);
    if (resolvedTimeZones.size >= TIME_ZONE_CACHE_LIMIT) resolvedTimeZones.clear();
    resolvedTimeZones.set(name, resolved);
  }
  return resolved ?? undefined;
}

function lookUpTimeZone(name: string): string | null {
  // Offsets such as "+06:00" are valid for Intl in recent runtimes, but are not IANA names.
  if (!/^[A-Za-z]/.test(name)) return null;
  try {
    return new Intl.DateTimeFormat('en', { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/**
 * A BCP 47 language tag such as `bn-BD` or `en`, trimmed and canonicalized (`en-us` → `en-US`).
 * Failure code: `INVALID_LOCALE`. At most 35 characters. A response schema checks the type only
 * (the output type of an extend callback that changes it).
 *
 * @example
 * @Locale() locale!: string;
 */
export function Locale<R extends z.ZodType = z.ZodString>(
  options: FieldOptions = {},
  extendFn?: Extend<z.ZodString, R>,
): FieldDecorator<z.output<R>> {
  return fieldDecorator<z.output<R>>(
    'Locale',
    (mode) => {
      const request = (): z.ZodString =>
        z
          .string()
          .trim()
          .min(1)
          .max(LOCALE_MAX_LENGTH, { abort: true })
          .refine((value) => canonicalLocale(value) !== undefined, { error: ErrorCode.INVALID_LOCALE })
          .overwrite((value) => canonicalLocale(value) ?? value);
      if (mode === 'response') return extendedResponse(z.string(), request, extendFn) as z.ZodType<z.output<R>>;
      return extend(request(), extendFn) as z.ZodType<z.output<R>>;
    },
    options,
  );
}

function canonicalLocale(tag: string): string | undefined {
  try {
    return Intl.getCanonicalLocales(tag)[0];
  } catch {
    return undefined;
  }
}
