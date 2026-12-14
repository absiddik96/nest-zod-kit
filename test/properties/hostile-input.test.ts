/**
 * Hostile input through `safeParseDto` / `parseDto`: random JSON, mostly-valid bodies with hostile
 * keys and values, deep values, query-shaped values and in-process oddities.
 *
 * Contract: `safeParseDto` never throws on input; `parseDto` returns what `safeParseDto` accepts and
 * throws only `DtoValidationError`; details are well-formed and echo nothing; an accepted output has
 * only plain objects with declared keys, at most 32 levels of objects deep; no prototype changes.
 */
import fc from 'fast-check';
import { describe, it } from 'vitest';
import { type DtoClass, DtoValidationError, parseDto, safeParseDto } from '../../src/core/index.js';
import { detailsProblems, outputProblems, polluted, prototypeSnapshot } from './hostile-checks.js';
import { bodyArb, PropSecBody, PropSecGroup, PropSecNode, PropSecQuery, QUERY_KEYS } from './hostile-dtos.js';
import { type Ast, astArb, lit, obj, PROTO_KEYS, toJson } from './hostile-json.js';
import { propertyOptions } from './settings.js';

function parseDtoProblems(dto: DtoClass, input: unknown, accepted: boolean): string[] {
  try {
    parseDto(dto, input);
    return accepted ? [] : ['parseDto accepted what safeParseDto refused'];
  } catch (error) {
    if (!(error instanceof DtoValidationError)) return [`parseDto threw ${String(error)}`];
    return accepted ? ['parseDto refused what safeParseDto accepted'] : [];
  }
}

/** Every problem of parsing `input` as `dto` (output of object kind `kind`), or `[]`. */
function parseProblems(dto: DtoClass, input: unknown, kind: string): string[] {
  const before = prototypeSnapshot();
  let result: ReturnType<typeof safeParseDto>;
  try {
    result = safeParseDto(dto, input, { errors: 'all' });
  } catch (error) {
    return [`safeParseDto threw ${String(error)}`.slice(0, 300)];
  }
  const problems = result.success ? outputProblems(result.data, kind) : detailsProblems(result.details);
  problems.push(...parseDtoProblems(dto, input, result.success));
  if (prototypeSnapshot() !== before || polluted()) problems.push('a prototype changed');
  return problems;
}

function assertNoProblems(dto: DtoClass, input: unknown, kind: string, label: string): void {
  const problems = parseProblems(dto, input, kind);
  if (problems.length > 0) throw new Error(`${problems.join('\n')}\nINPUT ${label.slice(0, 600)}`);
}

function assertJson(dto: DtoClass, ast: Ast, kind: string): void {
  const text = toJson(ast);
  assertNoProblems(dto, JSON.parse(text), kind, text);
}

/** `[<hole>, 'a']`. */
function sparseArray(): string[] {
  const array: string[] = [];
  array[1] = 'a';
  return array;
}

describe('hostile input: safeParseDto and parseDto', () => {
  it('mostly-valid bodies with hostile keys, values and deep values', () => {
    fc.assert(
      fc.property(bodyArb(), (ast) => {
        assertJson(PropSecBody, ast, 'body');
      }),
      propertyOptions(300, 30),
    );
  });

  it('random JSON', () => {
    fc.assert(
      fc.property(astArb(['name', 'meta', 'items', 'section', 'node', 'tree', 'raw'], 8), (ast) => {
        assertJson(PropSecBody, ast, 'body');
      }),
      propertyOptions(300, 31),
    );
  });

  it('recursive DTOs with random JSON', () => {
    const keys = ['name', 'child', 'type', 'children', 'body', 'items', '__proto__'];
    fc.assert(
      fc.property(fc.boolean(), astArb(keys, 10), (node, ast) => {
        assertJson(node ? PropSecNode : PropSecGroup, ast, node ? 'node' : 'group');
      }),
      propertyOptions(300, 32),
    );
  });

  it('a non-numeric length or size on any field', () => {
    const hostile = fc.constantFrom(
      obj([['length', obj([['toString', lit(null)]])]]),
      obj([['size', obj([['toString', lit(null)]])]]),
      obj([['length', obj([])]]),
      {
        t: 'arr',
        items: [
          obj([
            [
              'length',
              obj([
                ['valueOf', lit(null)],
                ['toString', lit(null)],
              ]),
            ],
          ]),
        ],
      } as Ast,
    );
    const key = fc.constantFrom(
      'name',
      'email',
      'tz',
      'locale',
      'link',
      'slug',
      'tags',
      'items',
      'raw',
      'uni',
      'tree',
      'json',
    );
    fc.assert(
      fc.property(key, hostile, (field, value) => {
        assertJson(
          PropSecBody,
          obj([
            ['name', lit('x')],
            [field, value],
          ]),
          'body',
        );
      }),
      propertyOptions(100, 33),
    );
  });

  it('query-shaped values (strings, arrays of strings, qs objects)', () => {
    const value = fc.oneof(
      fc.string({ unit: 'binary', maxLength: 40 }),
      fc.array(fc.string({ unit: 'binary', maxLength: 10 }), { maxLength: 30 }),
      astArb(['a', '__proto__', '0'], 4).map((ast): unknown => JSON.parse(toJson(ast))),
    );
    const key = fc.oneof(fc.constantFrom(...QUERY_KEYS), fc.constantFrom(...PROTO_KEYS, 'x'));
    fc.assert(
      fc.property(fc.array(fc.tuple(key, value), { maxLength: 8 }), (pairs) => {
        const input: unknown = JSON.parse(JSON.stringify(Object.fromEntries(pairs)));
        assertNoProblems(PropSecQuery, input, 'query', JSON.stringify(pairs));
      }),
      propertyOptions(300, 34),
    );
  });

  it('in-process values JSON cannot carry', () => {
    const weird = fc.constantFrom<[string, () => unknown]>(
      [
        'null-prototype objects',
        () =>
          Object.assign(Object.create(null) as object, {
            name: 'x',
            meta: Object.assign(Object.create(null) as object, { a: 1 }),
          }),
      ],
      ['a sparse array', () => ({ name: 'x', tags: sparseArray() })],
      ['a symbol key', () => ({ name: 'x', [Symbol('s')]: 1 })],
      ['Symbol.toPrimitive', () => ({ name: 'x', meta: { [Symbol.toPrimitive]: () => 1 } })],
      ['an array with an extra key', () => ({ name: 'x', items: Object.assign([{ sku: 'a', qty: 1 }], { extra: 1 }) })],
      ['a bigint', () => ({ name: 'x', age: 1n })],
      ['NaN', () => ({ name: 'x', age: Number.NaN })],
      ['Infinity', () => ({ name: 'x', age: Infinity })],
      ['a million holes', () => ({ name: 'x', tags: new Array<string>(1e6) })],
      ['an invalid Date', () => ({ name: 'x', meta: new Date(Number.NaN) })],
      ['an array', () => [1, 2]],
      ['a string', () => 'str'],
      ['null', () => null],
      ['undefined', () => undefined],
    );
    fc.assert(
      fc.property(weird, ([label, make]) => {
        assertNoProblems(PropSecBody, make(), 'body', label);
      }),
      propertyOptions(50, 35),
    );
  });
});
