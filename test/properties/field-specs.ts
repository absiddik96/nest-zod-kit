/**
 * Field kinds the property suites combine into generated DTOs: every built-in decorator (with
 * type-keeping and type-changing extend callbacks), raw zod of every kind, nested DTOs and arrays.
 *
 * `response` says what the response contract (BRIEF5 decision 5) promises for the kind:
 * - `plain`: built-in decorators and raw zod with no pipe, transform, codec, default, catch or lazy.
 *   A DTO of such fields builds a response schema with no `{ response }`.
 * - `needs-response`: raw transforms, pipes, preprocess, codecs, defaults, lazy and bigint, and extend
 *   callbacks that change the type (`.nullable()`, `.or(…)`, `.default(…)`). Without an
 *   explicit response schema, building the response schema throws, and the message says to give
 *   `{ response }`. `withResponse` declares the same field with one.
 */
import {
  ArrayOf,
  Bool,
  DateOnly,
  DateTime,
  Dto,
  Email,
  Enum,
  Field,
  Int,
  Literal,
  Nested,
  Num,
  ObjectId,
  Optional,
  QueryArray,
  QueryBool,
  QueryInt,
  Str,
  Uuid,
  z,
} from '../../src/core/index.js';

/** A field or presence decorator applied by hand to a generated class. */
export type AnyFieldDecorator = (target: object, key: string) => void;

export type ResponseKind = 'plain' | 'needs-response';

export interface FieldSpec {
  readonly label: string;
  readonly response: ResponseKind;
  readonly decorator: () => unknown;
  /** The same field declared with an explicit response schema (required for `needs-response` kinds). */
  readonly withResponse?: () => unknown;
  /** Inputs; each is valid or not, the suites only use what the request accepts. */
  readonly values: readonly unknown[];
  /** A valid `@Default` value, when the kind takes one. */
  readonly defaultValue?: unknown;
  /** Documented by its parsed type, not by what a client sends (`@Query*`): no docs-vs-runtime check. */
  readonly queryOnly?: boolean;
  /** Its documented request schema describes the parsed value, not the input (raw `z.preprocess`, `z.coerce`): no docs-vs-runtime check. */
  readonly undocumentedInput?: boolean;
}

const ISO = '2025-01-02T03:04:05.000Z';
const HEX = '507f1f77bcf86cd799439011';

@Dto('PropSpecInner')
export class PropSpecInner {
  @Str({ max: 5 }) name!: string;
  @Optional() @DateTime() at?: string | null;
  @Optional() @ObjectId() oid?: string | null;
  @Optional() @Int({ min: 0 }) count?: number | null;
}

const INNER_VALUES = [{ name: 'n' }, { name: 'n', at: ISO, oid: HEX, count: 2 }, { name: 'too long' }];

/** Built-in decorators without an extend callback: they keep their own response schemas. */
const builtIns: FieldSpec[] = [
  {
    label: 'Str',
    response: 'plain',
    decorator: () => Str({ max: 10 }),
    values: ['abc', ' x ', 'Ab', '', 'x'.repeat(11)],
    defaultValue: 'dflt',
  },
  {
    label: 'Int',
    response: 'plain',
    decorator: () => Int({ min: 0, max: 100 }),
    values: [0, 5, 100, 101, 1.5],
    defaultValue: 7,
  },
  { label: 'Num', response: 'plain', decorator: () => Num({ max: 100 }), values: [1.5, 2, 1e9], defaultValue: 2.5 },
  { label: 'Bool', response: 'plain', decorator: () => Bool(), values: [true, false, 'true'], defaultValue: true },
  {
    label: 'QueryBool',
    response: 'plain',
    decorator: () => QueryBool(),
    values: ['true', 'false', '1', '0'],
    defaultValue: false,
    queryOnly: true,
  },
  {
    label: 'QueryInt',
    response: 'plain',
    decorator: () => QueryInt({ max: 100 }),
    values: ['5', '0', '-3'],
    defaultValue: 3,
    queryOnly: true,
  },
  {
    label: 'QueryArray',
    response: 'plain',
    decorator: () => QueryArray(Str({ max: 5 }), { max: 3 }),
    values: ['a,b', 'a'],
    defaultValue: ['q'],
    queryOnly: true,
  },
  {
    label: 'QueryArray QueryInt',
    response: 'plain',
    decorator: () => QueryArray(QueryInt({ max: 9 }), { max: 3 }),
    values: ['1,2', '3'],
    queryOnly: true,
  },
  {
    label: 'Email',
    response: 'plain',
    decorator: () => Email({ max: 50 }),
    values: ['A@b.co', 'a@b.co', 'nope'],
    defaultValue: 'd@e.fg',
  },
  { label: 'Uuid', response: 'plain', decorator: () => Uuid(), values: ['123e4567-e89b-12d3-a456-426614174000'] },
  {
    label: 'DateTime',
    response: 'plain',
    decorator: () => DateTime(),
    values: [ISO, '2025-01-02T03:04:05+06:00'],
    defaultValue: ISO,
  },
  {
    label: 'DateOnly',
    response: 'plain',
    decorator: () => DateOnly(),
    values: ['2025-01-02', '2025-02-30'],
    defaultValue: '2025-01-01',
  },
  {
    label: 'ObjectId',
    response: 'plain',
    decorator: () => ObjectId(),
    values: [HEX, HEX.toUpperCase()],
    defaultValue: HEX,
  },
  { label: 'Enum', response: 'plain', decorator: () => Enum(['a', 'b']), values: ['a', 'b', 'c'], defaultValue: 'a' },
  { label: 'Literal', response: 'plain', decorator: () => Literal('x'), values: ['x', 'y'], defaultValue: 'x' },
  {
    label: 'Str refine',
    response: 'plain',
    decorator: () => Str({ max: 10 }, (s) => s.refine((v) => v !== 'no')),
    values: ['abc', 'no'],
  },
  { label: 'Nested', response: 'plain', decorator: () => Nested(() => PropSpecInner), values: INNER_VALUES },
  {
    label: 'ArrayOf dto',
    response: 'plain',
    decorator: () => ArrayOf(() => PropSpecInner, { max: 3 }),
    values: [[{ name: 'n', oid: HEX }], []],
  },
  {
    label: 'ArrayOf Str',
    response: 'plain',
    decorator: () => ArrayOf(Str({ max: 5 }), { max: 3 }),
    values: [['a', ' b'], []],
    defaultValue: ['z'],
  },
  { label: 'ArrayOf DateTime', response: 'plain', decorator: () => ArrayOf(DateTime(), { max: 3 }), values: [[ISO]] },
  {
    label: 'ArrayOf zod nullable',
    response: 'plain',
    decorator: () => ArrayOf(z.number().nullable(), { max: 3 }),
    values: [[1, null]],
  },
];

/**
 * Extend callbacks that change the output type: the decorator's own response schema no longer fits,
 * so each needs `{ response }` (K5 §3.2). `withResponse` gives it one.
 */
const typeChanging: FieldSpec[] = [
  {
    label: 'Str or number',
    response: 'needs-response',
    decorator: () => Str({ max: 10 }, (s) => s.or(z.number())),
    withResponse: () => Str({ max: 10, response: z.union([z.string(), z.number()]) }, (s) => s.or(z.number())),
    values: ['abc', 5],
  },
  {
    label: 'Str nullable',
    response: 'needs-response',
    decorator: () => Str({ max: 10 }, (s) => s.nullable()),
    withResponse: () => Str({ max: 10, response: z.string().nullable() }, (s) => s.nullable()),
    values: ['abc', null],
  },
  {
    label: 'Int nullable',
    response: 'needs-response',
    decorator: () => Int({ min: 0, max: 100 }, (n) => n.nullable()),
    withResponse: () => Int({ min: 0, max: 100, response: z.int().nullable() }, (n) => n.nullable()),
    values: [1, null],
  },
  {
    label: 'Bool or maybe',
    response: 'needs-response',
    decorator: () => Bool({}, (b) => b.or(z.literal('maybe'))),
    withResponse: () => Bool({ response: z.union([z.boolean(), z.literal('maybe')]) }, (b) => b.or(z.literal('maybe'))),
    values: [true, 'maybe'],
  },
  {
    label: 'QueryBool nullable',
    response: 'needs-response',
    decorator: () => QueryBool({}, (b) => b.nullable()),
    withResponse: () => QueryBool({ response: z.boolean().nullable() }, (b) => b.nullable()),
    values: ['false', null],
    queryOnly: true,
  },
  {
    label: 'QueryBool default',
    response: 'needs-response',
    decorator: () => QueryBool({}, (b) => b.default(false)),
    withResponse: () => QueryBool({ response: z.boolean() }, (b) => b.default(false)),
    values: ['true', undefined],
    queryOnly: true,
  },
  {
    label: 'QueryInt or all',
    response: 'needs-response',
    decorator: () => QueryInt({ max: 100 }, (n) => n.or(z.literal('all'))),
    withResponse: () =>
      QueryInt({ max: 100, response: z.union([z.int(), z.literal('all')]) }, (n) => n.or(z.literal('all'))),
    values: ['5', 'all'],
    queryOnly: true,
  },
  {
    label: 'DateTime nullable',
    response: 'needs-response',
    decorator: () => DateTime({}, (d) => d.nullable()),
    withResponse: () => DateTime({ response: z.string().nullable() }, (d) => d.nullable()),
    values: [ISO, null],
  },
  {
    label: 'ObjectId or none',
    response: 'needs-response',
    decorator: () => ObjectId({}, (o) => o.or(z.literal('none'))),
    withResponse: () => ObjectId({ response: z.string() }, (o) => o.or(z.literal('none'))),
    values: [HEX, 'none'],
  },
  {
    label: 'Literal or 2',
    response: 'needs-response',
    decorator: () => Literal(1, {}, (l) => l.or(z.literal(2))),
    withResponse: () => Literal(1, { response: z.union([z.literal(1), z.literal(2)]) }, (l) => l.or(z.literal(2))),
    values: [1, 2],
  },
  {
    label: 'ArrayOf nullable',
    response: 'needs-response',
    decorator: () => ArrayOf(Str({ max: 5 }), { max: 3 }, (a) => a.nullable()),
    withResponse: () =>
      ArrayOf(Str({ max: 5 }), { max: 3, response: z.array(z.string()).nullable() }, (a) => a.nullable()),
    values: [['a'], null],
  },
];

/** Raw zod used as written. */
const rawPlain: FieldSpec[] = [
  {
    label: 'raw union',
    response: 'plain',
    decorator: () => Field(z.union([z.string().max(5), z.number()])),
    values: ['a', 3],
    defaultValue: 3,
  },
  {
    label: 'raw object',
    response: 'plain',
    decorator: () => Field(z.object({ a: z.string().max(5), d: z.iso.datetime().optional() })),
    values: [{ a: 'x' }, { a: 'y', d: ISO }, { a: 'x', extra: 1 }],
  },
  {
    label: 'raw int array',
    response: 'plain',
    decorator: () => Field(z.array(z.int()).max(3)),
    values: [[1, 2], [], [1, 2, 3, 4]],
  },
  {
    label: 'raw nullable object',
    response: 'plain',
    decorator: () => Field(z.object({ a: z.number() }).nullable()),
    values: [{ a: 1 }, null],
  },
  { label: 'raw enum', response: 'plain', decorator: () => Field(z.enum(['x', 'y'])), values: ['x', 'z'] },
];

/** Raw zod that changes the value on the way in: needs an explicit response schema. */
const rawNeedsResponse: FieldSpec[] = [
  {
    label: 'raw transform pipe',
    response: 'needs-response',
    decorator: () =>
      Field(
        z
          .string()
          .max(9)
          .transform((s) => s.length)
          .pipe(z.number()),
      ),
    withResponse: () =>
      Field(
        z
          .string()
          .max(9)
          .transform((s) => s.length)
          .pipe(z.number()),
        { response: z.number() },
      ),
    values: ['abc'],
  },
  {
    label: 'raw codec',
    response: 'needs-response',
    decorator: () => Field(isoDateCodec()),
    withResponse: () => Field(isoDateCodec(), { response: z.date() }),
    values: [ISO, 'not a date'],
  },
  {
    label: 'raw preprocess',
    response: 'needs-response',
    decorator: () => Field(z.preprocess((v) => (typeof v === 'string' ? Number(v) : v), z.number())),
    withResponse: () =>
      Field(
        z.preprocess((v) => (typeof v === 'string' ? Number(v) : v), z.number()),
        { response: z.number() },
      ),
    values: ['4', 4],
    undocumentedInput: true,
  },
  {
    label: 'raw default',
    response: 'needs-response',
    decorator: () => Field(z.int().default(3)),
    withResponse: () => Field(z.int().default(3), { response: z.int() }),
    values: [1, undefined],
  },
  {
    label: 'raw lazy dto',
    response: 'needs-response',
    decorator: () => Field(z.lazy(() => z.object({ name: z.string().max(5) }))),
    withResponse: () =>
      Field(
        z.lazy(() => z.object({ name: z.string().max(5) })),
        { response: z.object({ name: z.string() }) },
      ),
    values: [{ name: 'n' }],
  },
  {
    label: 'raw bigint',
    response: 'needs-response',
    decorator: () => Field(z.coerce.bigint()),
    withResponse: () => Field(z.coerce.bigint(), { response: z.bigint().transform((n) => n.toString()) }),
    values: ['12', 'x'],
    // `z.coerce` accepts what it can convert ('12'), like `z.preprocess`: documented by the parsed value.
    undocumentedInput: true,
  },
];

function isoDateCodec() {
  return z.codec(z.iso.datetime(), z.date(), { decode: (s) => new Date(s), encode: (d) => d.toISOString() });
}

export const FIELD_SPECS: readonly FieldSpec[] = [...builtIns, ...typeChanging, ...rawPlain, ...rawNeedsResponse];

export type Presence = 'none' | 'optional' | 'nullable' | 'default';
export const PRESENCES: readonly Presence[] = ['none', 'optional', 'nullable', 'default'];
