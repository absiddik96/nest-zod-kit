import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { propertyOptions } from '../properties/settings.js';
import { assertMaxDepth, DEFAULT_MAX_DEPTH, MAX_MAX_DEPTH, parseWithDepth } from '../../src/core/depth.js';
import { z } from '../../src/core/index.js';

/** The issues of parsing `value` with a depth limit of `max` (none when it passes). */
function issues(
  value: unknown,
  max: number,
  schema: z.ZodType = z.unknown(),
): { path: PropertyKey[]; message: string; params?: unknown }[] {
  const result = parseWithDepth(schema, value, max);
  return result.success
    ? []
    : result.error.issues.map(({ path, message, ...rest }) => ({
        path,
        message,
        params: (rest as { params?: unknown }).params,
      }));
}

/** `levels` objects nested under `key`. */
function nested(levels: number, key = 'a'): unknown {
  let value: unknown = {};
  for (let level = 1; level < levels; level += 1) value = { [key]: value };
  return value;
}

/** `levels` arrays nested in each other, the innermost empty. */
function nestedArrays(levels: number): unknown {
  let value: unknown = [];
  for (let level = 1; level < levels; level += 1) value = [value];
  return value;
}

/** `levels` objects, each holding the next one twice (`a` and `b`): 2^levels paths, `levels` objects. */
function diamond(levels: number): unknown {
  let value: unknown = {};
  for (let level = 1; level < levels; level += 1) value = { a: value, b: value };
  return value;
}

/** How long `run` takes, in milliseconds. */
function timed(run: () => unknown): number {
  const start = performance.now();
  run();
  return performance.now() - start;
}

/** A class instance: a leaf, like a primitive (zod never reads one as a DTO's fields). */
class Holder {
  constructor(readonly inner: unknown) {}
}

/** `levels` class instances, each holding the next one in `child`. */
function boxes(levels: number): Holder {
  let value = new Holder(undefined);
  for (let level = 1; level < levels; level += 1) value = new Holder(value);
  return value;
}

/** `levels` objects, each the prototype of the next: `a` is inherited, read through the chain. */
function inherited(levels: number): object {
  let value: object = {};
  for (let level = 1; level < levels; level += 1) value = Object.create({ a: value }) as object;
  return value;
}

describe('parseWithDepth', () => {
  describe('accepts', () => {
    it.each<[string, unknown, number]>([
      ['a primitive', 'x', 1],
      ['null', null, 1],
      ['undefined', undefined, 1],
      ['an empty array', [], 1],
      ['one object', {}, 1],
      ['exactly max levels', nested(3), 3],
      ['arrays do not count as object levels', [{ a: [{}] }], 2],
      ['arrays and objects exactly twice max levels below the root', [[[[{}]]]], 2],
      ['arrays exactly twice max levels below the root', nestedArrays(65), 32],
      ['a class instance holding a deep plain object (a leaf)', { a: new Holder(nested(5)) }, 1],
      ['class instances deeper than max (leaves)', boxes(40), 1],
      ['an object whose prototype holds the next one (a leaf)', inherited(40), 1],
      [
        'a getter holding a deep value (never called)',
        Object.defineProperty({}, 'deep', { enumerable: true, get: () => nested(40) }),
        1,
      ],
      [
        'built-ins zod has its own schemas for (leaves, whatever they hold)',
        {
          date: new Date(0),
          map: new Map([[1, nested(5)]]),
          set: new Set([nested(5)]),
          regexp: /x/u,
          typed: new Uint8Array(3),
          view: new DataView(new ArrayBuffer(2)),
          buffer: new ArrayBuffer(2),
          promise: Promise.resolve(nested(5)),
          boxed: [Object(1), Object('text'), Object(true), Object(1n)],
        },
        1,
      ],
      ['a wide object', Object.fromEntries(Array.from({ length: 1000 }, (_, index) => [`k${String(index)}`, {}])), 2],
    ])('%s', (_label, value, max) => {
      expect(issues(value, max)).toEqual([]);
    });

    it('the value goes on to the schema unchanged', () => {
      const value = { a: { b: 1 } };
      expect(parseWithDepth(z.unknown(), value, 2)).toEqual({ success: true, data: value });
    });

    it('a value shared at the same depth is walked once', () => {
      const shared = { x: {} };
      expect(issues({ a: shared, b: shared, c: [shared, shared] }, 3)).toEqual([]);
    });

    it('a 5 MB Buffer is not walked: it costs no more than a string', () => {
      const file = Buffer.alloc(5 * 1024 * 1024);
      let found: unknown;
      expect(timed(() => (found = issues({ file, list: [file] }, 2)))).toBeLessThan(50);
      expect(found).toEqual([]);
    });

    it('a 40-level diamond (2^40 paths) is walked in linear time', () => {
      let found: unknown;
      expect(timed(() => (found = issues(diamond(40), 64)))).toBeLessThan(50);
      expect(found).toEqual([]);
    });

    it('a value met again deeper is walked again, a bounded number of times', () => {
      // Level i holds level i + 1 directly and one object down: depths of a node vary from i to 2i.
      let value: unknown = {};
      for (let level = 1; level < 40; level += 1) value = { a: value, b: { c: value } };
      let found: unknown;
      expect(timed(() => (found = issues(value, 256)))).toBeLessThan(50);
      expect(found).toEqual([]);
    });
  });

  describe('rejects', () => {
    it.each<[string, unknown, number, PropertyKey[]]>([
      ['max + 1 levels', nested(4), 3, ['a', 'a', 'a']],
      ['the path through arrays', { list: [{}, { deep: [{ x: {} }] }] }, 3, ['list', 1, 'deep', 0, 'x']],
      ['a deep value under a wide one', { a: {}, b: { c: { d: {} } } }, 3, ['b', 'c', 'd']],
      ['arrays more than twice max levels below the root', [[[[[{}]]]]], 2, [0, 0, 0, 0, 0]],
      ['arrays and objects more than twice max levels below the root', { a: [[{ b: [[]] }]] }, 2, ['a', 0, 0, 'b', 0]],
      [
        'a null-prototype object (walked like a plain one)',
        Object.assign(Object.create(null), { a: { b: {} } }),
        2,
        ['a', 'b'],
      ],
      ['a diamond deeper than max', diamond(5), 4, ['b', 'b', 'b', 'b']],
      ['a frozen plain object', Object.freeze({ a: Object.freeze({ b: {} }) }), 2, ['a', 'b']],
    ])('%s', (_label, value, max, path) => {
      expect(issues(value, max)).toEqual([{ path, message: 'TOO_DEEP', params: { max } }]);
    });

    it('stops before the schema runs', () => {
      let ran = false;
      const schema = z.unknown().transform((value) => {
        ran = true;
        return value;
      });
      expect(parseWithDepth(schema, { a: {} }, 1).success).toBe(false);
      expect(ran).toBe(false);
    });
  });

  describe('edge cases', () => {
    it('a sparse array is walked by its items, holes left out (a million holes do not throw)', () => {
      const holes = new Array<unknown>(1e6);
      holes[5] = { a: { b: {} } };
      expect(parseWithDepth(z.array(z.unknown()).max(10), holes, 2).success).toBe(false);
      expect(issues({ list: holes }, 2)).toEqual([{ path: ['list', 5, 'a'], message: 'TOO_DEEP', params: { max: 2 } }]);
    });

    it('a 100 000-level value is walked without a stack overflow', () => {
      expect(issues(nested(100_000), DEFAULT_MAX_DEPTH)).toEqual([
        {
          path: Array.from({ length: DEFAULT_MAX_DEPTH }, () => 'a'),
          message: 'TOO_DEEP',
          params: { max: DEFAULT_MAX_DEPTH },
        },
      ]);
    });

    it('a null-prototype value whose constructor.name is no string: an invalid_type issue, not a TypeError (security L1)', () => {
      const np = (value: object): object => Object.assign(Object.create(null) as object, value);
      const traps = [np({ constructor: np({ name: np({ a: 1 }) }) }), np({ constructor: { name: Symbol('x') } })];
      for (const trap of traps) {
        const result = parseWithDepth(z.object({ name: z.string() }), np({ name: trap }), DEFAULT_MAX_DEPTH);
        expect(result.error?.issues).toMatchObject([
          { code: 'invalid_type', path: ['name'], message: 'Invalid input: expected string, received object' },
        ]);
      }
    });

    it.each<[string, unknown, string]>([
      ['null', null, 'null'],
      ['an array', [], 'array'],
      ['undefined', undefined, 'undefined'],
      ['a number', 1, 'number'],
    ])('the invalid_type message names %s as zod does', (_label, value, received) => {
      const result = parseWithDepth(z.string(), value, DEFAULT_MAX_DEPTH);
      expect(result.error?.issues[0]?.message).toBe(`Invalid input: expected string, received ${received}`);
    });

    it("a schema's own error and other issues keep their messages", () => {
      expect(parseWithDepth(z.string({ error: 'OWN' }), 1, 4).error?.issues[0]?.message).toBe('OWN');
      expect(parseWithDepth(z.string().max(1), 'ab', 4).error?.issues[0]?.message).toMatch(/^Too big/);
    });

    it('a stack overflow on a deep chain of Maps (or Sets) is one TOO_DEEP at the root (diff L6)', () => {
      const map: z.ZodType = z.lazy(() => z.map(z.string(), map));
      let chain = new Map<string, unknown>();
      for (let level = 1; level < 20_000; level += 1) chain = new Map([['k', chain]]);
      expect(issues(chain, DEFAULT_MAX_DEPTH, map)).toEqual([
        { path: [], message: 'TOO_DEEP', params: { max: DEFAULT_MAX_DEPTH } },
      ]);
      const set: z.ZodType = z.lazy(() => z.set(set));
      let sets = new Set<unknown>();
      for (let level = 1; level < 20_000; level += 1) sets = new Set([sets]);
      expect(issues(sets, DEFAULT_MAX_DEPTH, set)).toEqual([
        { path: [], message: 'TOO_DEEP', params: { max: DEFAULT_MAX_DEPTH } },
      ]);
    });

    it('a shallow Map is not walked before the parse: a Map key or value is parsed by its schema', () => {
      const map = new Map([[{ a: { b: {} } }, { c: { d: {} } }]]);
      expect(issues(map, 2, z.map(z.unknown(), z.unknown()))).toEqual([]);
    });

    it('a stack overflow behind a getter the walk does not call is one TOO_DEEP at the root (security L3)', () => {
      const node: z.ZodType = z.object({ next: z.lazy(() => node).optional() });
      const make = (levels: number): object =>
        Object.defineProperty({}, 'next', { enumerable: true, get: () => (levels > 1 ? make(levels - 1) : undefined) });
      expect(issues(make(20_000), DEFAULT_MAX_DEPTH, node)).toEqual([
        { path: [], message: 'TOO_DEEP', params: { max: DEFAULT_MAX_DEPTH } },
      ]);
    });

    it('20 000 levels of class instances are not walked before the parse', () => {
      expect(issues({ chain: boxes(20_000) }, DEFAULT_MAX_DEPTH)).toEqual([]);
    });

    it('a stack overflow on input that is deep after all (class instances) is one TOO_DEEP at the root', () => {
      const node: z.ZodType = z.object({ inner: z.lazy(() => node).optional() });
      expect(issues(boxes(20_000), DEFAULT_MAX_DEPTH, node)).toEqual([
        { path: [], message: 'TOO_DEEP', params: { max: DEFAULT_MAX_DEPTH } },
      ]);
    });

    it.each<[string, Error]>([
      ['a stack overflow', new RangeError('Maximum call stack size exceeded')],
      ["SpiderMonkey's stack overflow", Object.assign(new Error('too much recursion'), { name: 'InternalError' })],
      ['another RangeError', new RangeError('Invalid time value')],
      ['an Error that only says it overflowed', new Error('Maximum call stack size exceeded')],
    ])('%s thrown on shallow input is thrown again (a bug in a transform, not deep input)', (_label, error) => {
      const schema = z.string().transform((): never => {
        throw error;
      });
      expect(() => parseWithDepth(schema, 'x', DEFAULT_MAX_DEPTH)).toThrow(error);
    });

    it('a transform that recurses forever on shallow input overflows, and is thrown again', () => {
      const recurse = (n: number): number => recurse(n + 1) + 1;
      const schema = z.number().transform(recurse);
      expect(() => parseWithDepth(schema, 1, DEFAULT_MAX_DEPTH)).toThrow(RangeError);
    });

    it('a class-instance chain shallower than max is not deep: the overflow is thrown again', () => {
      const schema = z.custom(() => {
        const recurse = (n: number): number => recurse(n + 1) + 1;
        return recurse(0) > 0;
      });
      expect(() => parseWithDepth(schema, { a: boxes(5) }, DEFAULT_MAX_DEPTH)).toThrow(RangeError);
    });

    it('a class instance with a back-reference is a leaf, not a cycle', () => {
      const first = new Holder(undefined) as { inner: unknown };
      first.inner = new Holder(first);
      expect(issues({ a: first }, 2)).toEqual([]);
    });

    it('a getter on a plain object is never called, even when it throws', () => {
      let reads = 0;
      const value = Object.defineProperty({ a: {} }, 'lazy', {
        enumerable: true,
        get: (): never => {
          reads += 1;
          throw new Error('boom');
        },
      });
      expect(issues(value, 2)).toEqual([]);
      expect(issues(value, 1)).toEqual([{ path: ['a'], message: 'TOO_DEEP', params: { max: 1 } }]);
      expect(reads).toBe(0);
    });

    it('6000 levels of arrays end with TOO_DEEP past twice max', () => {
      expect(issues(nestedArrays(6000), DEFAULT_MAX_DEPTH)).toEqual([
        {
          path: Array.from({ length: 2 * DEFAULT_MAX_DEPTH + 1 }, () => 0),
          message: 'TOO_DEEP',
          params: { max: DEFAULT_MAX_DEPTH },
        },
      ]);
    });

    it.each<[string, () => unknown]>([
      [
        'an object that holds itself',
        () => {
          const value: Record<string, unknown> = {};
          value.self = value;
          return value;
        },
      ],
      [
        'an array that holds itself, inside an object',
        () => {
          const list: unknown[] = [];
          list.push(list, { list });
          return { list };
        },
      ],
      [
        'an array that only holds itself',
        () => {
          const list: unknown[] = [];
          list.push(list);
          return list;
        },
      ],
    ])('%s ends with TOO_DEEP', (_label, make) => {
      expect(issues(make(), 3)).toEqual([expect.objectContaining({ message: 'TOO_DEEP', params: { max: 3 } })]);
    });

    it.each<[string, () => unknown, PropertyKey[]]>([
      [
        'an object that holds itself: at the first object past max',
        () => {
          const value: Record<string, unknown> = {};
          value.self = value;
          return value;
        },
        ['self', 'self', 'self'],
      ],
      [
        'an array that holds itself: at the first array past twice max',
        () => {
          const list: unknown[] = [];
          list.push(list);
          return list;
        },
        [0, 0, 0, 0, 0, 0, 0],
      ],
    ])('%s', (_label, make, path) => {
      expect(issues(make(), 3)).toEqual([{ path, message: 'TOO_DEEP', params: { max: 3 } }]);
    });

    it('the default is 32, the largest limit 256', () => {
      expect([DEFAULT_MAX_DEPTH, MAX_MAX_DEPTH]).toEqual([32, 256]);
    });
  });
});

describe('assertMaxDepth', () => {
  it.each<[number | undefined]>([[undefined], [1], [32], [256]])('accepts %s', (maxDepth) => {
    expect(() => {
      assertMaxDepth('@Nested', maxDepth);
    }).not.toThrow();
  });

  it.each<[number]>([[0], [-1], [1.5], [257], [1000], [Number.NaN], [Number.POSITIVE_INFINITY]])(
    'rejects %s',
    (maxDepth) => {
      expect(() => {
        assertMaxDepth('@Nested', maxDepth);
      }).toThrow(`nest-zod-kit: @Nested: maxDepth must be a whole number from 1 to 256, got ${String(maxDepth)}.`);
    },
  );

  it.each<[string, unknown, string]>([
    ['a string', '5', '5'],
    ['null', null, 'null'],
    ['a bigint', 5n, '5'],
    ['an object', { max: 5 }, 'a object'],
  ])('rejects %s (from plain JavaScript)', (_label, maxDepth, got) => {
    expect(() => {
      assertMaxDepth("@Dto('X')", maxDepth);
    }).toThrow(`nest-zod-kit: @Dto('X'): maxDepth must be a whole number from 1 to 256, got ${got}.`);
  });
});

/** The reference model: does `value` hold a plain object or array past `max` (objects, the root counted) or `2 * max` (nesting)? */
function pastLimit(value: unknown, max: number, objects = 0, nesting = -1): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const here = { objects: Array.isArray(value) ? objects : objects + 1, nesting: nesting + 1 };
  if (here.objects > max || here.nesting > 2 * max) return true;
  return Object.values(value).some((child) => pastLimit(child, max, here.objects, here.nesting));
}

/** Whether the value at `path` is past the limit while every value above it is within. */
function firstPastAt(root: unknown, path: readonly PropertyKey[], max: number): boolean {
  let value = root;
  let objects = 0;
  let nesting = -1;
  const segments = [...path];
  for (;;) {
    if (typeof value !== 'object' || value === null) return false;
    objects = Array.isArray(value) ? objects : objects + 1;
    nesting += 1;
    const past = objects > max || nesting > 2 * max;
    const segment = segments.shift();
    if (segment === undefined) return past;
    if (past) return false;
    value = (value as Record<PropertyKey, unknown>)[segment];
  }
}

/** JSON values of plain objects and arrays, up to 12 levels. */
const jsonTree = fc.jsonValue({ depthSize: 'large', maxDepth: 12 });

describe('parseWithDepth: properties', () => {
  it('rejects exactly the JSON values past the limit, the root object counted', () => {
    fc.assert(
      fc.property(jsonTree, fc.integer({ min: 1, max: 6 }), (value, max) => {
        expect(parseWithDepth(z.json(), value, max).success).toBe(!pastLimit(value, max));
      }),
      propertyOptions(100, 80),
    );
  });

  it('a rejection is one TOO_DEEP { max } at the first value past the limit on its path', () => {
    fc.assert(
      fc.property(jsonTree, fc.integer({ min: 1, max: 6 }), (value, max) => {
        fc.pre(pastLimit(value, max));
        const found = issues(value, max, z.json());
        expect(found).toEqual([{ path: expect.any(Array) as unknown, message: 'TOO_DEEP', params: { max } }]);
        expect(firstPastAt(value, found[0]?.path ?? [], max)).toBe(true);
      }),
      propertyOptions(100, 81),
    );
  });
});
