import { z } from 'zod';
import { extend, type Extend, extendedResponse, type FieldDecorator, fieldDecorator } from '../field.js';
import type { SchemaMode } from '../metadata.js';
import type { FieldOptions } from '../types.js';
import { assertLengths } from './number-bounds.js';

/** Longest email address SMTP allows (RFC 5321), the default `max` of `@Email`. */
const EMAIL_MAX_LENGTH = 254;
/** Default `max` of `@Url` and `@Format`: the longest URL browsers and servers reliably handle. */
const DEFAULT_MAX_LENGTH = 2048;

/** How `formatted` builds a string: its format checks (in order), longest length, and letter case. */
interface FormattedOptions {
  readonly format: z.core.$ZodCheck<string>;
  /** A check that runs before the format (its issue skips the format). */
  readonly before?: z.core.CheckFn<string>;
  /** Longest length; left out only for formats of a fixed, short length (a UUID). */
  readonly max?: number;
  readonly lowercase?: boolean;
}

/**
 * A trimmed string checked against one of zod's string formats. The format is added as a check
 * to `z.string()` (not used as the schema itself), because zod runs a format schema's own check
 * before anything chained after it, `.trim()` included. This keeps the schema free of transforms,
 * so OpenAPI still shows the format, and `@Default`/`@Doc` examples are not dropped from it.
 * `max` comes before the format with `abort`, so no format regex ever runs on an over-long value;
 * `min(1)` only documents (OpenAPI `minLength: 1`) that a blank value is never valid.
 */
function formatted({ format, before, max, lowercase = false }: FormattedOptions): z.ZodString {
  const trimmed = z.string().trim();
  const schema = (lowercase ? trimmed.toLowerCase() : trimmed).min(1);
  const bounded = max === undefined ? schema : schema.max(max, { abort: true });
  return before ? bounded.check(before, format) : bounded.check(format);
}

/**
 * A response schema checks the type only (the extend callback's output type, see
 * `extendedResponse`); a request schema is `build()` extended by `extendFn`.
 */
function byMode<R>(
  mode: SchemaMode,
  build: () => z.ZodString,
  extendFn: ((schema: z.ZodString) => z.ZodType) | undefined,
): z.ZodType<R> {
  return (
    mode === 'response' ? extendedResponse(z.string(), build, extendFn) : extend(build(), extendFn)
  ) as z.ZodType<R>;
}

/** Options of `@Email`. */
export interface EmailOptions extends FieldOptions {
  /** Longest length allowed, checked before the format. Default `254` (the SMTP limit). */
  readonly max?: number;
  /** Lowercase the whole address. Default `true`. */
  readonly lowercase?: boolean;
}

/**
 * An email address. Trimmed and lowercased before it is checked; at most 254 characters by default.
 * Failure code: `INVALID_EMAIL`. OpenAPI shows `format: email`.
 *
 * @example
 * @Email() email!: string;                           // " A@B.com " → "a@b.com"
 * @Email({ lowercase: false, max: 100 }) contact!: string;
 */
export function Email<R extends z.ZodType = z.ZodString>(
  options: EmailOptions = {},
  extendFn?: Extend<z.ZodString, R>,
): FieldDecorator<z.output<R>> {
  assertLengths('@Email', options, false);
  const max = options.max ?? EMAIL_MAX_LENGTH;
  const lowercase = options.lowercase !== false;
  return fieldDecorator<z.output<R>>(
    'Email',
    (mode) => byMode(mode, () => formatted({ format: z.email(), max, lowercase }), extendFn),
    options,
  );
}

/** Options of `@Url`. */
export interface UrlOptions extends FieldOptions {
  /**
   * Allowed schemes, without `:` (any letter case). Default `['http', 'https']`, so `javascript:`
   * and `data:` URLs fail.
   */
  readonly protocols?: readonly string[];
  /** Longest length allowed, checked before the format. Default `2048`. */
  readonly max?: number;
}

/**
 * An absolute URL (`scheme://…`) whose scheme is in `protocols` (http and https by default), with
 * no spaces, control characters or backslashes. Trimmed; kept as sent.
 * Failure code: `INVALID_URL`. OpenAPI shows `format: uri`.
 *
 * @example
 * @Url() website!: string;
 * @Url({ protocols: ['https'], max: 500 }) callback!: string;
 */
export function Url<R extends z.ZodType = z.ZodString>(
  options: UrlOptions = {},
  extendFn?: Extend<z.ZodString, R>,
): FieldDecorator<z.output<R>> {
  const protocols = urlProtocols(options.protocols);
  assertLengths('@Url', options, false);
  // Schemes hold only letters, digits, `+`, `.` and `-`: `+` and `.` are the only ones to escape.
  const protocol = new RegExp(`^(?:${protocols.map((name) => name.replace(/[+.]/g, '\\$&')).join('|')})$`);
  const max = options.max ?? DEFAULT_MAX_LENGTH;
  return fieldDecorator<z.output<R>>(
    'Url',
    (mode) => byMode(mode, () => formatted({ format: z.url({ protocol }), before: absoluteUrl(), max }), extendFn),
    options,
  );
}

/** A URL scheme as RFC 3986 spells it (WHATWG `URL` lowercases it). */
const SCHEME = /^[a-z][a-z0-9+.-]*$/;

/** The schemes of `@Url`, lowercased; throws at declaration for an empty list or a name that is no scheme (`'https:'`). */
function urlProtocols(protocols: readonly string[] = ['http', 'https']): readonly string[] {
  if (protocols.length === 0) throw new Error('nest-zod-kit: @Url: protocols must not be empty.');
  return protocols.map((name) => {
    const scheme = name.toLowerCase();
    if (SCHEME.test(scheme)) return scheme;
    throw new Error(`nest-zod-kit: @Url: '${name}' is not a URL scheme (letters, digits, '+', '.', '-'; no ':').`);
  });
}

/**
 * `scheme://` and a host (`https:///evil.com` has none: `URL` reads `evil.com` as its host, other
 * parsers a path), or `file:///`; then no space, control character or backslash (which `URL` drops
 * or reads as a slash).
 */
const ABSOLUTE_URL =
  // eslint-disable-next-line no-control-regex -- control characters are what it rejects
  /^(?:file:\/\/\/|[a-z][a-z0-9+.-]*:\/\/[^\u0000-\u0020\u007F\\/?#])[^\u0000-\u0020\u007F\\]*$/i;

/**
 * Fails a value that `URL` would accept only after reading it differently from other parsers.
 * Its issue (no `continue`) skips the format check after it, so one value gives one `INVALID_URL`.
 */
function absoluteUrl(): z.core.CheckFn<string> {
  return (ctx) => {
    if (!ABSOLUTE_URL.test(ctx.value)) ctx.issues.push({ code: 'invalid_format', format: 'url', input: ctx.value });
  };
}

/** A UUID version accepted by `@Uuid({ version })`. */
export type UuidVersion = 'v1' | 'v2' | 'v3' | 'v4' | 'v5' | 'v6' | 'v7' | 'v8';

const UUID_VERSIONS: ReadonlySet<string> = new Set(['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8']);

/** Options of `@Uuid`. */
export interface UuidOptions extends FieldOptions {
  /** Accept only this version. Default: any RFC 9562 UUID (and the nil and max UUIDs). */
  readonly version?: UuidVersion;
}

/**
 * A UUID (RFC 9562), trimmed. Failure code: `INVALID_FORMAT` with `params: { format: 'uuid' }`.
 *
 * @example
 * @Uuid() requestId!: string;
 * @Uuid({ version: 'v7' }) eventId!: string;
 */
export function Uuid<R extends z.ZodType = z.ZodString>(
  options: UuidOptions = {},
  extendFn?: Extend<z.ZodString, R>,
): FieldDecorator<z.output<R>> {
  const { version } = options;
  if (version !== undefined && !UUID_VERSIONS.has(version)) {
    throw new Error(`nest-zod-kit: @Uuid: version must be one of ${[...UUID_VERSIONS].join(', ')}.`);
  }
  return fieldDecorator<z.output<R>>(
    'Uuid',
    (mode) => byMode(mode, () => formatted({ format: version ? z.uuid({ version }) : z.uuid() }), extendFn),
    options,
  );
}

/**
 * CUID v1, as zod's deprecated `z.cuid()` checks it. Kept for existing ids;
 * zod deprecates the helper (not the format), so the same regex is checked here.
 */
const CUID = /^[cC][0-9a-z]{6,}$/;

const FORMATS = {
  ipv4: () => z.ipv4(),
  ipv6: () => z.ipv6(),
  cidrv4: () => z.cidrv4(),
  cidrv6: () => z.cidrv6(),
  mac: () => z.mac(),
  hostname: () => z.hostname(),
  base64: () => z.base64(),
  base64url: () => z.base64url(),
  hex: () => z.hex(),
  jwt: () => z.jwt(),
  e164: () => z.e164(),
  emoji: () => z.emoji(),
  guid: () => z.guid(),
  ulid: () => z.ulid(),
  nanoid: () => z.nanoid(),
  cuid: () => z.stringFormat('cuid', CUID),
  cuid2: () => z.cuid2(),
  xid: () => z.xid(),
  ksuid: () => z.ksuid(),
} as const satisfies Record<string, () => z.ZodStringFormat>;

/** Hash algorithms of `@Format('sha256_hex')` and friends. */
export type HashAlgorithm = 'md5' | 'sha1' | 'sha256' | 'sha384' | 'sha512';
/** Encodings of `@Format('sha256_hex')` and friends. */
export type HashEncoding = 'hex' | 'base64' | 'base64url';

/** A string format built into zod, usable with `@Format(name)`. */
export type StringFormat = keyof typeof FORMATS | `${HashAlgorithm}_${HashEncoding}`;

const HASH = /^(md5|sha1|sha256|sha384|sha512)_(hex|base64|base64url)$/;

/** Options of `@Format`. */
export interface FormatOptions extends FieldOptions {
  /** Longest length allowed, checked before the format. Default `2048`. */
  readonly max?: number;
}

/**
 * A string in one of zod's built-in formats (`ipv4`, `jwt`, `e164`, `ulid`, `sha256_hex`, …), trimmed.
 * Failure code: `INVALID_FORMAT` with `params: { format }`. OpenAPI shows the format.
 *
 * @example
 * @Format('ipv4') ip!: string;
 * @Format('e164', { error: 'INVALID_PHONE' }) phone!: string;
 * @Format('sha256_hex') checksum!: string;
 */
export function Format<R extends z.ZodType = z.ZodString>(
  name: StringFormat,
  options: FormatOptions = {},
  extendFn?: Extend<z.ZodString, R>,
): FieldDecorator<z.output<R>> {
  const make = formatFactory(name);
  assertLengths('@Format', options, false);
  const max = options.max ?? DEFAULT_MAX_LENGTH;
  return fieldDecorator<z.output<R>>(
    'Format',
    (mode) => byMode(mode, () => formatted({ format: make(), max }), extendFn),
    options,
  );
}

/** The factory of a format name; throws at declaration time for an unknown name. */
function formatFactory(name: StringFormat): () => z.ZodStringFormat {
  if (Object.hasOwn(FORMATS, name)) return FORMATS[name as keyof typeof FORMATS];
  const hash = HASH.exec(name);
  if (hash) return () => z.hash(hash[1] as HashAlgorithm, { enc: hash[2] as HashEncoding });
  throw new Error(`nest-zod-kit: @Format: unknown format '${name}'.`);
}
