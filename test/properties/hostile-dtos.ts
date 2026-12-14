/**
 * DTOs for the hostile-input suites: every decorator family, open-ended fields (`z.unknown()`,
 * records, loose objects), recursive DTOs and recursive raw zod, a `@Check`, and a query DTO.
 * `DECLARED` lists the keys each object kind may carry in an accepted output.
 */
import fc from 'fast-check';
import {
  ArrayOf,
  Bool,
  Check,
  DateOnly,
  DateTime,
  Default,
  Dto,
  Email,
  Enum,
  Field,
  Int,
  Literal,
  Locale,
  Matches,
  Nested,
  Nullable,
  oneOf,
  Optional,
  PaginationQuery,
  QueryArray,
  QueryBool,
  QueryInt,
  Str,
  TimeZone,
  Url,
  Uuid,
  z,
} from '../../src/core/index.js';
import { type Ast, arr, astArb, deepArb, keyArb, lit, obj } from './hostile-json.js';

@Dto('PropSecAddress')
export class PropSecAddress {
  @Str({ min: 1, max: 40 }) city!: string;
  @Optional() @Str({ max: 10 }) zip?: string | null;
}

@Dto('PropSecItem')
export class PropSecItem {
  @Str({ max: 20 }) sku!: string;
  @Int({ min: 1, max: 99 }) qty!: number;
  @Optional() @Field(z.record(z.string(), z.int())) attrs?: Record<string, number> | null;
}

@Dto('PropSecText')
export class PropSecText {
  @Literal('text') type!: 'text';
  @Str({ max: 50 }) body!: string;
}

@Dto('PropSecList')
export class PropSecList {
  @Literal('list') type!: 'list';
  @ArrayOf(Str({ max: 20 }), { max: 5, unique: true }) items!: string[];
}

@Dto('PropSecGroup')
export class PropSecGroup {
  @Literal('group') type!: 'group';
  @ArrayOf(oneOf('type', [PropSecText, PropSecList, PropSecGroup]), { max: 4 }) children!: unknown[];
}

@Dto('PropSecNode')
export class PropSecNode {
  @Str({ max: 10 }) name!: string;
  @Optional() @Nested(() => PropSecNode) child?: PropSecNode | null;
}

const RawTree: z.ZodType = z.object({
  n: z.string().max(10),
  get kids() {
    return z.array(RawTree).max(4).optional();
  },
});

@Dto('PropSecBody')
@Check((body: PropSecBody) => body.age === null || body.age >= 0, {
  error: 'AGE_CHECK',
  path: ['age'],
})
export class PropSecBody {
  @Str({ min: 1, max: 50 }) name!: string;
  @Optional() @Email() email?: string | null;
  @Nullable() @Int({ min: 0, max: 200 }) age!: number | null;
  @Default(false) @Bool() admin!: boolean;
  @Optional() @Enum(['a', 'b', 'c']) mode?: 'a' | 'b' | 'c' | null;
  @Optional() @TimeZone() tz?: string | null;
  @Optional() @Locale() locale?: string | null;
  @Optional() @DateOnly() day?: string | null;
  @Optional() @DateTime() at?: string | null;
  @Optional() @Uuid() id?: string | null;
  @Optional() @Url() link?: string | null;
  @Optional() @Matches(/^[a-z]+(-[a-z]+)*$/, { max: 60 }) slug?: string | null;
  @Optional() @Nested(() => PropSecAddress) address?: PropSecAddress | null;
  @Optional() @ArrayOf(() => PropSecItem, { max: 20, uniqueBy: 'sku' }) items?: PropSecItem[] | null;
  @Optional() @ArrayOf(Str({ max: 30 }), { max: 10, unique: true }) tags?: string[] | null;
  @Optional() @Field(oneOf('type', [PropSecText, PropSecList, PropSecGroup])) section?: unknown;
  @Optional() @Field(z.record(z.string(), z.unknown())) meta?: Record<string, unknown> | null;
  @Optional() @Field(z.unknown()) blob?: unknown;
  @Optional() @Field(z.looseObject({ k: z.string().max(10).optional() })) loose?: Record<string, unknown> | null;
  @Optional() @Field(z.object({ a: z.string().max(5), b: z.array(z.number()).max(5) })) raw?: unknown;
  @Optional() @Field(z.union([z.string().max(5), z.number(), z.object({ u: z.boolean() })])) uni?: unknown;
  @Optional() @Field(z.json()) json?: unknown;
  @Optional() @Field(RawTree) tree?: unknown;
  @Optional() @Nested(() => PropSecNode) node?: PropSecNode | null;
}

export const BODY_KEYS = [
  'name', 'email', 'age', 'admin', 'mode', 'tz', 'locale', 'day', 'at', 'id', 'link', 'slug', 'address', 'items',
  'tags', 'section', 'meta', 'blob', 'loose', 'raw', 'uni', 'json', 'tree', 'node',
] as const; // prettier-ignore

@Dto('PropSecQuery')
export class PropSecQuery extends PaginationQuery {
  @Optional() @Str({ max: 30 }) q?: string | null;
  @Optional() @QueryInt({ min: 0, max: 1000 }) n?: number | null;
  @Optional() @QueryBool() on?: boolean | null;
  @Optional() @QueryArray(Str({ max: 10 }), { max: 5 }) tag?: string[] | null;
  @Optional() @QueryArray(QueryInt({ min: 0, max: 9 }), { max: 5, separator: '|' }) ids?: number[] | null;
  @Optional() @TimeZone() tz?: string | null;
}

export const QUERY_KEYS = ['page', 'limit', 'q', 'n', 'on', 'tag', 'ids', 'tz'] as const;

/** Object kinds of an accepted output, and the keys each may carry. */
export const DECLARED: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>([
  ['body', BODY_KEYS],
  ['address', ['city', 'zip']],
  ['item', ['sku', 'qty', 'attrs']],
  ['node', ['name', 'child']],
  ['text', ['type', 'body']],
  ['list', ['type', 'items']],
  ['group', ['type', 'children']],
  ['raw', ['a', 'b']],
  ['tree', ['n', 'kids']],
  ['query', QUERY_KEYS],
]);

const NESTED_KEYS = [
  'city',
  'zip',
  'sku',
  'qty',
  'attrs',
  'type',
  'body',
  'items',
  'children',
  'child',
  'n',
  'kids',
  'k',
  'a',
  'b',
  'u',
];

const VALIDISH: readonly (readonly [string, Ast])[][] = [
  [['address', obj([['city', lit('D')]])]],
  [
    [
      'items',
      arr([
        obj([
          ['sku', lit('s')],
          ['qty', lit(1)],
        ]),
      ]),
    ],
  ],
  [
    [
      'section',
      obj([
        ['type', lit('group')],
        [
          'children',
          arr([
            obj([
              ['type', lit('text')],
              ['body', lit('b')],
            ]),
          ]),
        ],
      ]),
    ],
  ],
  [
    [
      'tree',
      obj([
        ['n', lit('r')],
        ['kids', arr([obj([['n', lit('c')]])])],
      ]),
    ],
  ],
  [
    [
      'node',
      obj([
        ['name', lit('a')],
        ['child', obj([['name', lit('b')]])],
      ]),
    ],
  ],
  [['meta', obj([['__proto__', obj([['polluted', lit(1)]])]])]],
  [
    [
      'loose',
      obj([
        ['__proto__', obj([['admin', lit(true)]])],
        ['k', lit('v')],
      ]),
    ],
  ],
  [],
];

/** A body that is mostly valid, with hostile extra keys, replaced values and duplicates. */
export function bodyArb(): fc.Arbitrary<Ast> {
  const value = astArb([...BODY_KEYS, ...NESTED_KEYS]);
  const extra = fc.tuple(
    keyArb(BODY_KEYS),
    fc.oneof({ weight: 8, arbitrary: value }, { weight: 1, arbitrary: deepArb }),
  );
  return fc
    .tuple(fc.constantFrom(...VALIDISH), fc.array(extra, { maxLength: 5 }), fc.boolean())
    .map(([valid, extras, dropName]) => obj([...(dropName ? [] : [['name', lit('x')] as const]), ...valid, ...extras]));
}
