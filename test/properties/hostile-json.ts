/**
 * Hostile JSON for the property suites: a JSON syntax tree (so duplicate keys, `__proto__` keys,
 * lone surrogates and huge numbers reach `JSON.parse` exactly as a client sends them), with
 * arbitraries for random, mostly-valid and very deep bodies.
 */
import fc from 'fast-check';

export type Ast =
  | { readonly t: 'lit'; readonly v: string } // raw JSON literal text
  | { readonly t: 'arr'; readonly items: readonly Ast[] }
  | { readonly t: 'obj'; readonly entries: readonly (readonly [string, Ast])[] };

export const lit = (value: unknown): Ast => ({ t: 'lit', v: JSON.stringify(value) });
export const obj = (entries: readonly (readonly [string, Ast])[]): Ast => ({ t: 'obj', entries });
export const arr = (items: readonly Ast[]): Ast => ({ t: 'arr', items });

/** A marker in client strings: an error detail must never carry it back (no input echo). */
export const MARK = 'ECHOMARK';

/** Keys that reach prototypes or that zod and the package read as more than data. */
export const PROTO_KEYS = [
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
  '__defineGetter__',
  '__lookupSetter__',
  'isPrototypeOf',
  'toJSON',
  'then',
  'polluted',
  'length',
  'size',
] as const;

const LONE_SURROGATE = fc.integer({ min: 0xd800, max: 0xdfff }).map((code) => String.fromCharCode(code));
const NASTY_CHARS = fc.constantFrom(
  '\u0000',
  '\n',
  '\r',
  '\t',
  '\u001b',
  '\u007f',
  '\u0085',
  '\u2028',
  '\u2029',
  '\u202e',
  '\u2066',
  '\ufeff',
  '\u200b',
  '😀',
  '👩‍👩‍👧',
  'é',
  'é',
  '\\',
  '"',
  '.',
  '[',
  ']',
  '%',
  '&',
  '=',
  '#',
  '?',
  ' ',
  '\u00a0',
  'ﷺ',
  'জ',
);
const CHAR = fc.oneof(
  { weight: 4, arbitrary: fc.string({ unit: 'binary', minLength: 1, maxLength: 1 }) },
  { weight: 2, arbitrary: LONE_SURROGATE },
  { weight: 3, arbitrary: NASTY_CHARS },
  { weight: 4, arbitrary: fc.constantFrom('a', 'b', 'z', '0', '-') },
);

export const nastyString = fc.array(CHAR, { maxLength: 24 }).map((chars) => chars.join(''));
const hugeString = fc
  .tuple(fc.constantFrom('a', ' ', '😀', '\ud800', 'é', '-', '\u0000', 'a-'), fc.integer({ min: 100, max: 20_000 }))
  .map(([unit, times]) => unit.repeat(times));

export function keyArb(declared: readonly string[]): fc.Arbitrary<string> {
  return fc.oneof(
    { weight: 6, arbitrary: fc.constantFrom(...declared) },
    { weight: 4, arbitrary: fc.constantFrom(...PROTO_KEYS) },
    { weight: 2, arbitrary: fc.constantFrom('0', '1', '-1', '1e3', '00', '4294967295', 'NaN', '', ' ', 'a.b', 'type') },
    { weight: 3, arbitrary: nastyString },
    { weight: 1, arbitrary: hugeString.map((text) => text.slice(0, 2000)) },
  );
}

const numberLiteral = fc.oneof(
  fc.integer().map(String),
  fc.constantFrom(
    '0',
    '-0',
    '1e308',
    '-1e308',
    '1e-320',
    '9007199254740993',
    '1.5',
    '1E400',
    '123456789012345678901234567890',
    '5e-324',
  ),
  fc.double({ noNaN: true, noDefaultInfinity: true }).map((value) => JSON.stringify(value)),
);
const stringLiteral = fc
  .oneof(
    { weight: 6, arbitrary: nastyString },
    { weight: 1, arbitrary: hugeString },
    {
      weight: 2,
      arbitrary: fc.constantFrom(
        'Asia/Dhaka',
        'UTC',
        'en-us',
        'text',
        'list',
        'group',
        '2024-02-29',
        '2024-02-30T10:00:00Z',
        'a@b.co',
        'http://x.y',
        '00000000-0000-4000-8000-000000000000',
        'true',
        '1,2,3',
        '1|2|99',
        '  ',
        '',
      ),
    },
    { weight: 1, arbitrary: fc.string({ maxLength: 6 }).map((text) => `${MARK}${text}`) },
  )
  .map((text) => JSON.stringify(text));
const leaf: fc.Arbitrary<Ast> = fc
  .oneof(fc.constantFrom('null', 'true', 'false'), numberLiteral, stringLiteral)
  .map((v): Ast => ({ t: 'lit', v }));

/** Any JSON value up to `maxDepth` levels, with keys from `declared` and hostile ones. */
export function astArb(declared: readonly string[], maxDepth = 6): fc.Arbitrary<Ast> {
  const { tree } = fc.letrec<{ tree: Ast; node: Ast }>((tie) => ({
    tree: fc.oneof({ depthSize: 'small', withCrossShrink: true, maxDepth }, leaf, tie('node')),
    node: fc.oneof(
      fc.array(tie('tree'), { maxLength: 6 }).map(arr),
      fc.array(fc.tuple(keyArb(declared), tie('tree')), { maxLength: 7 }).map(obj),
    ),
  }));
  return tree;
}

/** Objects or arrays (or both, alternating) nested 1 to 3000 levels at one key. */
export const deepArb = fc
  .tuple(
    fc.integer({ min: 1, max: 3000 }),
    fc.constantFrom('o', 'a', 'oa'),
    fc.constantFrom(...PROTO_KEYS, 'a', 'child', 'kids'),
  )
  .map(([levels, shape, key]) => {
    let node: Ast = lit(1);
    for (let level = 0; level < levels; level++) {
      const asObject = shape === 'o' || (shape === 'oa' && level % 2 === 0);
      node = asObject ? obj([[key, node]]) : arr([node]);
    }
    return node;
  });

/** JSON text of a syntax tree; iterative, so 3000-level trees serialize. */
export function toJson(ast: Ast): string {
  const out: string[] = [];
  const pending: (Ast | string)[] = [ast];
  for (let top = pending.pop(); top !== undefined; top = pending.pop()) {
    if (typeof top === 'string') out.push(top);
    else if (top.t === 'lit') out.push(top.v);
    else if (top.t === 'arr') pushArray(top.items, out, pending);
    else pushObject(top.entries, out, pending);
  }
  return out.join('');
}

function pushArray(items: readonly Ast[], out: string[], pending: (Ast | string)[]): void {
  out.push('[');
  pending.push(']');
  for (const [index, item] of [...items.entries()].reverse()) {
    pending.push(item);
    if (index > 0) pending.push(',');
  }
}

function pushObject(entries: readonly (readonly [string, Ast])[], out: string[], pending: (Ast | string)[]): void {
  out.push('{');
  pending.push('}');
  for (const [index, [key, value]] of [...entries.entries()].reverse()) {
    pending.push(value, `${JSON.stringify(key)}:`);
    if (index > 0) pending.push(',');
  }
}
