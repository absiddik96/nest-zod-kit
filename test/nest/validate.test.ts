import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import * as zm from 'zod/mini';
import { Dto, Field, oneOf, schemaOf, Str, z } from '../../src/core/index.js';
import { type StandardSchema, validateWithSchema } from '../../src/nest/validate.js';

type StandardResult = Awaited<ReturnType<StandardSchema['~standard']['validate']>>;
type StandardIssue = NonNullable<StandardResult['issues']>[number];

/** A non-zod Standard Schema with a fixed result, sync or async. */
function standard(result: StandardResult, async = false): StandardSchema {
  return {
    '~standard': {
      version: 1,
      vendor: 'validate-test',
      validate: () => (async ? Promise.resolve(result) : result),
    },
  };
}

const failing = (...issues: StandardIssue[]): StandardResult => ({ issues });
const symbol = Symbol('key');

@Dto('Validate_Person')
class Validate_Person {
  @Str({ max: 3, error: 'BAD_NAME' }) name!: string;
  @Str({ max: 3 }) nick!: string;
}

@Dto('Validate_Cat')
class Validate_Cat {
  @Field(z.literal('cat')) kind!: 'cat';
  @Str({ max: 3, error: 'BAD_CAT_NAME' }) name!: string;
}

@Dto('Validate_Dog')
class Validate_Dog {
  @Field(z.literal('dog')) kind!: 'dog';
  @Str({ max: 3, error: 'BAD_DOG_NAME' }) name!: string;
}

@Dto('Validate_Pet')
class Validate_Pet {
  @Field(oneOf('kind', [Validate_Cat, Validate_Dog])) pet!: Validate_Cat | Validate_Dog;
}

/** A hand-written zod schema of the same shape as `Validate_Person` (as `@Body({ schema })` would give). */
const personSchema = z.strictObject({ name: z.string().max(3), nick: z.string().max(3) });
const petSchema = z.strictObject({
  pet: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('cat'), name: z.string().max(3) }),
    z.strictObject({ kind: z.literal('dog'), name: z.string().max(3) }),
  ]),
});

describe('validateWithSchema', () => {
  describe('accepts', () => {
    it('zod: returns the parsed value', () => {
      const schema = z.strictObject({ name: z.string().trim(), n: z.int().default(5) });
      expect(validateWithSchema(schema, { name: ' Ada ' }, { errors: 'first' })).toEqual({
        success: true,
        data: { name: 'Ada', n: 5 },
      });
    });

    it.each([
      ['sync', false],
      ['async', true],
    ])('standard schema (%s) → the value it returns', async (_title, async) => {
      const result = validateWithSchema(standard({ value: { ok: 1 } }, async), 'ignored', { errors: 'first' });
      expect(result instanceof Promise).toBe(async);
      expect(await result).toEqual({ success: true, data: { ok: 1 } });
    });

    it('zod/mini is zod too', () => {
      expect(validateWithSchema(zm.object({ a: zm.string() }), { a: 'x' }, { errors: 'first' })).toEqual({
        success: true,
        data: { a: 'x' },
      });
    });

    it('a schema with `_zod` but no .safeParse goes through ~standard', () => {
      const lookalike = Object.assign(standard({ value: 'from standard' }), { _zod: {} });
      expect(validateWithSchema(lookalike, 'input', { errors: 'first' })).toEqual({
        success: true,
        data: 'from standard',
      });
    });
  });

  describe('rejects', () => {
    it('zod: package codes, with params', () => {
      const schema = z.strictObject({ n: z.int(), s: z.string().max(2) });
      expect(validateWithSchema(schema, { n: 'x', s: 'long', extra: 1 }, { errors: 'first' })).toEqual({
        success: false,
        details: [
          { field: 'n', code: 'INVALID_TYPE', params: { expected: 'number' } },
          { field: 's', code: 'TOO_LONG', params: { max: 2 } },
          { field: 'extra', code: 'UNKNOWN_FIELD' },
        ],
      });
    });

    it.each<[string, StandardIssue, { field: string | null; code: string }]>([
      [
        'a message written as a code',
        { message: 'INVALID_PHONE', path: ['phone'] },
        { field: 'phone', code: 'INVALID_PHONE' },
      ],
      ['a code with digits', { message: 'E2_BAD', path: ['a'] }, { field: 'a', code: 'E2_BAD' }],
      ['a sentence', { message: 'Expected a phone number', path: ['phone'] }, { field: 'phone', code: 'INVALID' }],
      ['lower case', { message: 'invalid_phone', path: ['phone'] }, { field: 'phone', code: 'INVALID' }],
      ['leading digit', { message: '1BAD', path: ['a'] }, { field: 'a', code: 'INVALID' }],
      ['empty message', { message: '', path: ['a'] }, { field: 'a', code: 'INVALID' }],
    ])('standard issue with %s → %o', (_title, issue, expected) => {
      expect(validateWithSchema(standard(failing(issue)), {}, { errors: 'first' })).toEqual({
        success: false,
        details: [expected],
      });
    });

    it('async standard schema → a promise of the failure', async () => {
      const result = validateWithSchema(
        standard(failing({ message: 'BAD', path: ['x'] }), true),
        {},
        {
          errors: 'first',
        },
      );
      expect(result).toBeInstanceOf(Promise);
      expect(await result).toEqual({ success: false, details: [{ field: 'x', code: 'BAD' }] });
    });

    it('zod/mini failure → package codes', () => {
      expect(validateWithSchema(zm.object({ a: zm.string() }), { a: 1 }, { errors: 'first' })).toEqual({
        success: false,
        details: [{ field: 'a', code: 'INVALID_TYPE', params: { expected: 'string' } }],
      });
    });
  });

  describe('edge cases', () => {
    it.each<[string, string | null, StandardIssue['path']]>([
      ['no path', null, undefined],
      ['empty path', null, []],
      ['string keys', 'a.b', ['a', 'b']],
      ['number keys', 'items.0.name', ['items', 0, 'name']],
      ['{ key } segments', 'a.2', [{ key: 'a' }, { key: 2 }]],
      ['symbol key', 'Symbol(key)', [symbol]],
      ['symbol in a segment', 'Symbol(key)', [{ key: symbol }]],
      ['prototype keys', '__proto__.constructor', ['__proto__', 'constructor']],
      ['a key with a line feed (sent by the client) → escaped', 'a\\u000aERROR forged', ['a\nERROR forged']],
      ['a key with a bidi control → escaped', 'x\\u202ey', [{ key: 'x\u202ey' }]],
      ['a key over 100 characters → cut to 100', `${'k'.repeat(99)}…`, ['k'.repeat(500)]],
      ['unicode keys → kept', 'নাম.😀', ['নাম', '😀']],
    ])('path: %s → field %s', (_title, field, path) => {
      const issue: StandardIssue = path === undefined ? { message: 'BAD' } : { message: 'BAD', path };
      expect(validateWithSchema(standard(failing(issue)), {}, { errors: 'all' })).toEqual({
        success: false,
        details: [{ field, code: 'BAD' }],
      });
    });

    const issues: StandardIssue[] = [
      { message: 'FIRST', path: ['a'] },
      { message: 'SECOND', path: ['a'] },
      { message: 'ROOT_ONE' },
      { message: 'ROOT_TWO', path: [] },
      { message: 'OTHER', path: ['b'] },
    ];

    it("errors: 'first' keeps the first issue of each field (the root included)", () => {
      expect(validateWithSchema(standard(failing(...issues)), {}, { errors: 'first' })).toEqual({
        success: false,
        details: [
          { field: 'a', code: 'FIRST' },
          { field: null, code: 'ROOT_ONE' },
          { field: 'b', code: 'OTHER' },
        ],
      });
    });

    it("errors: 'all' keeps every issue, in order", () => {
      expect(validateWithSchema(standard(failing(...issues)), {}, { errors: 'all' })).toEqual({
        success: false,
        details: [
          { field: 'a', code: 'FIRST' },
          { field: 'a', code: 'SECOND' },
          { field: null, code: 'ROOT_ONE' },
          { field: null, code: 'ROOT_TWO' },
          { field: 'b', code: 'OTHER' },
        ],
      });
    });

    it("zod with errors: 'all' reports every issue of a field", () => {
      const schema = z.string().min(5).regex(/^\d+$/);
      expect(validateWithSchema(schema, 'ab', { errors: 'all' })).toEqual({
        success: false,
        details: [
          { field: null, code: 'TOO_SHORT', params: { min: 5 } },
          { field: null, code: 'INVALID_FORMAT' },
        ],
      });
      expect(validateWithSchema(schema, 'ab', { errors: 'first' })).toEqual({
        success: false,
        details: [{ field: null, code: 'TOO_SHORT', params: { min: 5 } }],
      });
    });

    it('25 unknown fields from a Standard Schema → the first 20, then TOO_MANY_UNKNOWN_FIELDS', () => {
      const unknown = Array.from({ length: 25 }, (_, index) => ({
        message: 'UNKNOWN_FIELD',
        path: [`k${String(index)}`],
      }));
      const result = validateWithSchema(standard(failing(...unknown)), {}, { errors: 'all' });
      expect(result).toStrictEqual({
        success: false,
        details: [
          ...unknown.slice(0, 20).map((issue) => ({ field: issue.path[0], code: 'UNKNOWN_FIELD' })),
          { field: null, code: 'TOO_MANY_UNKNOWN_FIELDS', params: { max: 20, count: 25 } },
        ],
      });
    });

    it.each(['all', 'first'] as const)(
      '150 issues from a Standard Schema, errors: %s → the first 100, then TOO_MANY_ISSUES',
      (errors) => {
        const many = Array.from({ length: 150 }, (_, index) => ({ message: 'BAD', path: [`f${String(index)}`] }));
        const result = validateWithSchema(standard(failing(...many)), {}, { errors });
        expect(result).toStrictEqual({
          success: false,
          details: [
            ...many.slice(0, 100).map((issue) => ({ field: issue.path[0], code: 'BAD' })),
            { field: null, code: 'TOO_MANY_ISSUES', params: { max: 100, count: 150 } },
          ],
        });
      },
    );

    it('exactly 100 issues → all of them, no summary', () => {
      const many = Array.from({ length: 100 }, (_, index) => ({ message: 'BAD', path: [`f${String(index)}`] }));
      const result = validateWithSchema(standard(failing(...many)), {}, { errors: 'all' });
      expect(result).toStrictEqual({
        success: false,
        details: many.map((issue) => ({ field: issue.path[0], code: 'BAD' })),
      });
    });

    it('an empty issues array counts as a failure with no details', () => {
      expect(validateWithSchema(standard({ issues: [] }), {}, { errors: 'first' })).toEqual({
        success: false,
        details: [],
      });
    });
  });
});

describe('validateWithSchema: field codes come from the schema itself (no dto option)', () => {
  const tooLong = { name: 'long', nick: 'long' };

  describe('accepts', () => {
    it('a DTO schema: the value parsed', () => {
      expect(validateWithSchema(schemaOf(Validate_Person), { name: 'Ada', nick: 'A' }, { errors: 'all' })).toEqual({
        success: true,
        data: { name: 'Ada', nick: 'A' },
      });
    });
  });

  describe('rejects', () => {
    it("a DTO schema: a field's own `error` replaces its code; other fields keep theirs", () => {
      expect(validateWithSchema(schemaOf(Validate_Person), tooLong, { errors: 'all' })).toEqual({
        success: false,
        details: [
          { field: 'name', code: 'BAD_NAME', params: { max: 3 } },
          { field: 'nick', code: 'TOO_LONG', params: { max: 3 } },
        ],
      });
    });

    it('a hand-written schema: the codes of the schema', () => {
      expect(validateWithSchema(personSchema, tooLong, { errors: 'all' })).toEqual({
        success: false,
        details: [
          { field: 'name', code: 'TOO_LONG', params: { max: 3 } },
          { field: 'nick', code: 'TOO_LONG', params: { max: 3 } },
        ],
      });
    });

    it.each([
      ['cat', 'BAD_CAT_NAME'],
      ['dog', 'BAD_DOG_NAME'],
    ])('a DTO schema with a oneOf: each variant its own code: %s → %s', (kind, code) => {
      expect(validateWithSchema(schemaOf(Validate_Pet), { pet: { kind, name: 'long' } }, { errors: 'all' })).toEqual({
        success: false,
        details: [{ field: 'pet.name', code, params: { max: 3 } }],
      });
    });

    it.each([['cat'], ['dog']])('a hand-written oneOf-like schema: %s → TOO_LONG', (kind) => {
      expect(validateWithSchema(petSchema, { pet: { kind, name: 'long' } }, { errors: 'all' })).toEqual({
        success: false,
        details: [{ field: 'pet.name', code: 'TOO_LONG', params: { max: 3 } }],
      });
    });
  });

  describe('edge cases', () => {
    it.each<[string, unknown, unknown]>([
      ['REQUIRED is never replaced', { nick: 'A' }, [{ field: 'name', code: 'REQUIRED' }]],
      [
        'UNKNOWN_FIELD is never replaced',
        { name: 'A', nick: 'A', extra: 1 },
        [{ field: 'extra', code: 'UNKNOWN_FIELD' }],
      ],
    ])('a DTO schema: %s', (_title, input, details) => {
      expect(validateWithSchema(schemaOf(Validate_Person), input, { errors: 'all' })).toEqual({
        success: false,
        details,
      });
    });

    it('a dto option is no longer taken', () => {
      // @ts-expect-error the schema applies field codes itself: there is no dto option
      const result = validateWithSchema(personSchema, tooLong, { errors: 'all', dto: Validate_Person });
      expect(result).toEqual(validateWithSchema(personSchema, tooLong, { errors: 'all' }));
    });
  });
});

describe('validateWithSchema: the maxDepth option', () => {
  const open = z.object({ a: z.unknown() });

  describe('accepts', () => {
    it.each<[string, number | undefined, number]>([
      ['the default', undefined, 32],
      ['a lower limit', 3, 3],
      ['a higher limit', 100, 100],
    ])('%s: exactly the limit of objects passes', (_label, maxDepth, levels) => {
      expect(validateWithSchema(open, nested(levels), { errors: 'first', maxDepth })).toMatchObject({ success: true });
    });
  });

  describe('rejects', () => {
    it.each<[string, number | undefined, number]>([
      ['the default', undefined, 32],
      ['a lower limit', 3, 3],
      ['a higher limit', 100, 100],
    ])('%s: one object past it is TOO_DEEP with that max', (_label, maxDepth, max) => {
      expect(validateWithSchema(open, nested(max + 1), { errors: 'first', maxDepth })).toStrictEqual({
        success: false,
        details: [{ field: `${'a.'.repeat(max - 1)}a`, code: 'TOO_DEEP', params: { max } }],
      });
    });
  });

  describe('edge cases', () => {
    it('a non-zod Standard Schema is not walked for depth', () => {
      const schema = standard({ value: 'ok' });
      expect(validateWithSchema(schema, nested(1000), { errors: 'first', maxDepth: 1 })).toEqual({
        success: true,
        data: 'ok',
      });
    });
  });
});

/** `{ a: { a: … } }`, `levels` objects deep (the value itself is level 1). */
function nested(levels: number): unknown {
  let value: unknown = 'leaf';
  for (let level = 0; level < levels; level += 1) value = { a: value };
  return value;
}

describe('validateWithSchema: an argument schema is checked like a DTO', () => {
  const open = z.object({ a: z.unknown() });

  describe('accepts', () => {
    it.each<[string, z.ZodType, unknown]>([
      ['a stripping object, known keys only', z.object({ n: z.int() }), { n: 1 }],
      ['an explicit looseObject keeps its extra keys', z.looseObject({ n: z.int() }), { n: 1, extra: 'x' }],
      [
        'an explicit catchall keeps its extra keys',
        z.object({ n: z.int() }).catchall(z.string()),
        { n: 1, extra: 'x' },
      ],
      ['32 levels of objects (the limit)', open, nested(32)],
    ])('%s', (_title, schema, value) => {
      expect(validateWithSchema(schema, value, { errors: 'all' })).toEqual({ success: true, data: value });
    });
  });

  describe('rejects', () => {
    it.each<[string, z.ZodType, unknown, unknown[]]>([
      [
        'an unknown key of a z.object',
        z.object({ n: z.int() }),
        { n: 1, extra: 1 },
        [{ field: 'extra', code: 'UNKNOWN_FIELD' }],
      ],
      [
        'an unknown key of a nested z.object',
        z.object({ inner: z.object({ n: z.int() }) }),
        { inner: { n: 1, extra: 1 } },
        [{ field: 'inner.extra', code: 'UNKNOWN_FIELD' }],
      ],
      [
        'an unknown key of an object in an array',
        z.object({ list: z.array(z.object({ n: z.int() })) }),
        { list: [{ n: 1 }, { n: 2, extra: 1 }] },
        [{ field: 'list.1.extra', code: 'UNKNOWN_FIELD' }],
      ],
      [
        'a key the catchall rejects',
        z.object({ n: z.int() }).catchall(z.string()),
        { n: 1, extra: 2 },
        [{ field: 'extra', code: 'INVALID_TYPE', params: { expected: 'string' } }],
      ],
      [
        '33 levels of objects',
        open,
        nested(33),
        [{ field: Array.from({ length: 32 }, () => 'a').join('.'), code: 'TOO_DEEP', params: { max: 32 } }],
      ],
    ])('%s', (_title, schema, value, details) => {
      expect(validateWithSchema(schema, value, { errors: 'all' })).toEqual({ success: false, details });
    });
  });

  describe('edge cases', () => {
    it('the same schema twice gives the same result', () => {
      const schema = z.object({ n: z.int() });
      const first = validateWithSchema(schema, { n: 1, extra: 1 }, { errors: 'all' });
      expect(validateWithSchema(schema, { n: 1, extra: 1 }, { errors: 'all' })).toEqual(first);
    });

    it('the schema given is not changed: it still strips unknown keys when used directly', () => {
      const schema = z.object({ n: z.int() });
      expect(validateWithSchema(schema, { n: 1 }, { errors: 'all' })).toEqual({ success: true, data: { n: 1 } });
      expect(schema.parse({ n: 1, extra: 1 })).toEqual({ n: 1 });
    });

    it.each<[string, z.ZodType, unknown]>([
      ['a string schema', z.string().trim(), ' a '],
      ['an array of strings', z.array(z.string()), ['a']],
    ])('%s is used as it is', (_title, schema, value) => {
      expect(validateWithSchema(schema, value, { errors: 'all' })).toEqual({
        success: true,
        data: schema.parse(value),
      });
    });

    it('a recursive schema walks the input for depth once per call, not once per level', () => {
      interface Tree {
        readonly child?: Tree;
      }
      const tree: z.ZodType<Tree> = z.object({ child: z.lazy(() => tree).optional() });
      // `junk` is an unknown key zod never reads: its `length` is read once per depth walk.
      let reads = 0;
      const junk = new Proxy([0, 0, 0], {
        get: (target, key, receiver): unknown => {
          if (key === 'length') reads += 1;
          return Reflect.get(target, key, receiver) as unknown;
        },
      });
      const bottom = { junk };
      let input: object = bottom;
      for (let level = 0; level < 20; level += 1) input = { child: input };
      const result = validateWithSchema(tree, input, { errors: 'first' });
      expect(result).toStrictEqual({
        success: false,
        details: [{ field: `${'child.'.repeat(20)}junk`, code: 'UNKNOWN_FIELD' }],
      });
      expect(reads).toBe(1);
    });

    interface Tree {
      readonly child?: Tree;
    }
    const recursiveTree = (): z.ZodType<Tree> => {
      const tree: z.ZodType<Tree> = z.object({ child: z.lazy(() => tree).optional() });
      return tree;
    };

    it('20 000 levels of class instances (not walked; zod overflows): one TOO_DEEP at the root, never a throw', () => {
      class Link {
        constructor(readonly child?: Link) {}
      }
      let value = new Link();
      for (let level = 1; level < 20_000; level += 1) value = new Link(value);
      expect(validateWithSchema(recursiveTree(), value, { errors: 'first' })).toStrictEqual({
        success: false,
        details: [{ field: null, code: 'TOO_DEEP', params: { max: 32 } }],
      });
    });

    it('20 000 levels of plain objects whose getter builds the next one on every read: one TOO_DEEP (security L3)', () => {
      // Getters are never called by the depth walk; after a stack overflow, one it met counts as deep.
      const make = (levels: number): object =>
        Object.defineProperty({}, 'child', {
          enumerable: true,
          get: () => (levels > 1 ? make(levels - 1) : undefined),
        });
      expect(validateWithSchema(recursiveTree(), make(20_000), { errors: 'first' })).toStrictEqual({
        success: false,
        details: [{ field: null, code: 'TOO_DEEP', params: { max: 32 } }],
      });
    });

    it('a deep value is rejected before the schema recurses into it (no stack overflow)', () => {
      const result = validateWithSchema(open, nested(100_000), { errors: 'first' });
      expect(result).toMatchObject({ success: false, details: [{ code: 'TOO_DEEP', params: { max: 32 } }] });
    });
  });
});
