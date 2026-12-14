import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DEFAULT_MAX_DEPTH, parseWithDepth } from '../../src/core/depth.js';
import {
  ArrayOf,
  customField,
  DateTime,
  Default,
  Doc,
  Dto,
  Field,
  Int,
  Nested,
  ObjectId,
  Optional,
  RequiredIf,
  schemaOf,
  Str,
} from '../../src/core/index.js';
import { adaptRawSchema, FieldSchemaError } from '../../src/core/raw-schema.js';
import { dtoOfRequestSchema } from '../../src/core/schema.js';
import { SchemaReentryError } from '../../src/core/schema-builds.js';
import { fail, ok, respond, thrown, uniqueName } from './helpers.js';

const request = <T>(schema: z.ZodType<T>): z.ZodType<T> => adaptRawSchema(schema, 'request');
const response = <T>(schema: z.ZodType<T>): z.ZodType<T> => adaptRawSchema(schema, 'response');

/** The issue codes and paths of a failed parse, or 'ok'. */
function issues(schema: z.ZodType, input: unknown): string[] | 'ok' {
  const result = schema.safeParse(input);
  return result.success ? 'ok' : result.error.issues.map((issue) => `${issue.path.join('.')} ${issue.code}`);
}

type JsonSchema = Readonly<Record<string, unknown>>;

/**
 * A tiny JSON Schema validator for what zod writes for objects (`type`, `properties`, `required`,
 * `additionalProperties`, `$ref`, `allOf`), with the semantics ajv and OpenAPI tools apply:
 * `additionalProperties` only sees the `properties` next to it, not those behind a `$ref`/`allOf`.
 */
function accepts(schema: JsonSchema, value: unknown, root: JsonSchema = schema): boolean {
  if (typeof schema.$ref === 'string' && !accepts(resolveRef(root, schema.$ref), value, root)) return false;
  const allOf = (schema.allOf ?? []) as JsonSchema[];
  if (!allOf.every((part) => accepts(part, value, root))) return false;
  if (schema.type === 'string') return typeof value === 'string';
  if (typeof value !== 'object' || value === null) return schema.type !== 'object';
  const record = value as Record<string, unknown>;
  const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
  if (!((schema.required ?? []) as string[]).every((key) => key in record)) return false;
  return Object.entries(record).every(([key, child]) => {
    const property = properties[key];
    return property ? accepts(property, child, root) : schema.additionalProperties !== false;
  });
}

function resolveRef(root: JsonSchema, ref: string): JsonSchema {
  const [, group, name] = ref.split('/');
  const definitions = root[group ?? ''] as Record<string, JsonSchema> | undefined;
  const found = definitions?.[name ?? ''];
  if (!found) throw new Error(`unresolved ${ref}`);
  return found;
}

/** `levels` objects nested under `key`, each also holding `leaf`. */
function nestedObjects(levels: number, key: string, leaf: Record<string, unknown> = {}): unknown {
  let value: Record<string, unknown> = { ...leaf };
  for (let level = 1; level < levels; level += 1) value = { ...leaf, [key]: value };
  return value;
}

/** `levels` arrays nested in each other. */
function nestedArrays(levels: number): unknown {
  let value: unknown = [];
  for (let level = 1; level < levels; level += 1) value = [value];
  return value;
}

/** A path of `length` times `segment`, as `issues` prints it. */
const repeatedPath = (segment: string | number, length: number): string =>
  Array.from({ length }, () => String(segment)).join('.');

describe('adaptRawSchema', () => {
  describe('request', () => {
    describe('accepts', () => {
      it.each<[string, z.ZodType, unknown]>([
        ['an object with its own keys', z.object({ a: z.string() }), { a: 'x' }],
        ['a nested object', z.object({ a: z.object({ b: z.number() }) }), { a: { b: 1 } }],
        ['objects in an array', z.array(z.object({ a: z.string() })), [{ a: 'x' }]],
        [
          'an intersection of two objects',
          z.intersection(z.object({ a: z.string() }), z.object({ b: z.string() })),
          { a: 'x', b: 'y' },
        ],
        ['an explicit looseObject (kept)', z.looseObject({ a: z.string() }), { a: 'x', extra: 1 }],
        ['an explicit catchall (kept)', z.object({ a: z.string() }).catchall(z.number()), { a: 'x', extra: 1 }],
        [
          'an object catchall with its own keys',
          z.object({ a: z.string() }).catchall(z.object({ b: z.string() })),
          { a: 'x', extra: { b: 'y' } },
        ],
        ['a record of objects', z.record(z.string(), z.object({ a: z.string() })), { k: { a: 'x' } }],
      ])('%s', (_label, schema, input) => {
        expect(request(schema).parse(input)).toEqual(input);
      });

      it('keeps the checks, defaults and preprocessing', () => {
        const schema = request(z.object({ name: z.string().trim().min(2), n: z.number().default(3) }));
        expect(schema.parse({ name: ' ab ' })).toEqual({ name: 'ab', n: 3 });
        expect(issues(schema, { name: 'a' })).toEqual(['name too_small']);
      });
    });

    describe('rejects', () => {
      it.each<[string, z.ZodType, unknown, string[]]>([
        ['an unknown key at the top', z.object({ a: z.string() }), { a: 'x', b: 1 }, [' unrecognized_keys']],
        [
          'an unknown key in a nested object',
          z.object({ a: z.object({ b: z.number() }) }),
          { a: { b: 1, c: 2 } },
          ['a unrecognized_keys'],
        ],
        [
          'an unknown key in an array item',
          z.array(z.object({ a: z.string() })),
          [{ a: 'x', z: 1 }],
          ['0 unrecognized_keys'],
        ],
        [
          'an unknown key in a union option',
          z.union([z.object({ a: z.string() }), z.number()]),
          { a: 'x', z: 1 },
          [' unrecognized_keys'],
        ],
        [
          'an unknown key in an optional object',
          z.object({ a: z.object({ b: z.string() }).optional() }),
          { a: { b: 'x', c: 1 } },
          ['a unrecognized_keys'],
        ],
        [
          'an unknown key in a record value',
          z.record(z.string(), z.object({ a: z.string() })),
          { k: { a: 'x', b: 1 } },
          ['k unrecognized_keys'],
        ],
        [
          'an unknown key in an object catchall',
          z.object({ a: z.string() }).catchall(z.object({ b: z.string() })),
          { a: 'x', extra: { b: 'y', c: 1 } },
          ['extra unrecognized_keys'],
        ],
        [
          'a key neither side of an intersection knows',
          z.intersection(z.object({ a: z.string() }), z.object({ b: z.string() })),
          { a: 'x', b: 'y', c: 1 },
          [' unrecognized_keys'],
        ],
      ])('%s', (_label, schema, input, expected) => {
        expect(issues(request(schema), input)).toEqual(expected);
      });

      it.each<[string, z.ZodType, () => unknown, string]>([
        [
          'z.json(): 6000 levels of arrays',
          z.json(),
          () => nestedArrays(6000),
          repeatedPath(0, 2 * DEFAULT_MAX_DEPTH + 1),
        ],
        [
          'z.json(): 3000 levels of objects',
          z.json(),
          () => nestedObjects(3000, 'a'),
          repeatedPath('a', DEFAULT_MAX_DEPTH),
        ],
        [
          'a z.lazy tree: 2000 levels',
          lazyTree(),
          () => nestedObjects(2000, 'next', { value: 1 }),
          repeatedPath('next', DEFAULT_MAX_DEPTH),
        ],
        [
          'a getter-based tree: 2000 levels',
          getterTree(),
          () => nestedObjects(2000, 'next', { value: 1 }),
          repeatedPath('next', DEFAULT_MAX_DEPTH),
        ],
        [
          'a z.lazy tree in an array: 2000 levels',
          z.array(lazyTree()),
          () => [nestedObjects(2000, 'next', { value: 1 })],
          `0.${repeatedPath('next', DEFAULT_MAX_DEPTH)}`,
        ],
      ])('%s → TOO_DEEP before the parse (parseWithDepth), not a stack overflow', (_label, schema, make, path) => {
        const result = parseWithDepth(request(schema), make(), DEFAULT_MAX_DEPTH);
        expect(result.error?.issues).toEqual([
          {
            code: 'custom',
            message: 'TOO_DEEP',
            params: { max: DEFAULT_MAX_DEPTH },
            path: path.split('.').map(segment),
          },
        ]);
      });
    });

    describe('edge cases', () => {
      it('a recursive schema is adapted once, and the result reused', () => {
        const tree = lazyTree();
        expect(request(tree)).toBe(request(tree));
      });

      it('a non-recursive schema is not depth-limited: deep z.unknown() values pass', () => {
        const schema = z.object({ data: z.unknown() });
        expect(request(schema).safeParse({ data: nestedObjects(100, 'a') }).success).toBe(true);
      });

      it('a 5 MB Buffer in a recursive schema parses fast', () => {
        const Node: z.ZodType = z.lazy(() => z.object({ data: z.instanceof(Buffer), next: Node.optional() }));
        const data = Buffer.alloc(5 * 1024 * 1024);
        const schema = request(Node);
        const start = performance.now();
        const result = schema.safeParse({ data, next: { data } });
        expect(performance.now() - start).toBeLessThan(50);
        expect(result.success).toBe(true);
      });

      it('.catch() on a strict object: an unknown key is an error, so the catch value is used', () => {
        const schema = request(z.object({ a: z.string() }).catch({ a: 'fallback' }));
        expect(schema.parse({ a: 'x', b: 1 })).toEqual({ a: 'fallback' });
        expect(schema.parse({ a: 'x' })).toEqual({ a: 'x' });
      });

      it('returns the schema itself when nothing changes', () => {
        const schema = z.array(z.number().min(3));
        expect(request(schema)).toBe(schema);
      });

      // Security F1: zod runs a length/size check after a failed type check, on anything with a
      // `length` / `size`, and compares `{ toString: null }` with its bound: a TypeError (a 500).
      it.each<[string, z.ZodType, unknown, string[]]>([
        ['a string max', z.string().max(3), { length: { toString: null } }, [' invalid_type']],
        ['a string min', z.string().min(3), { length: { toString: null } }, [' invalid_type']],
        ['a string length', z.string().length(3), { length: { toString: null } }, [' invalid_type']],
        ['an array min', z.array(z.string()).min(1), { length: { toString: null } }, [' invalid_type']],
        [
          'an array max, in an object',
          z.object({ a: z.array(z.string()).max(1) }),
          { a: { length: { toString: null } } },
          ['a invalid_type'],
        ],
        ['a set size', z.set(z.string()).max(2), { size: { toString: null } }, [' invalid_type']],
        [
          'a string max in a union option',
          z.union([z.string().max(3), z.number()]),
          { length: { toString: null } },
          [' invalid_union'],
        ],
        ['a length of Symbol', z.string().max(3), { length: Symbol('x') }, [' invalid_type']],
      ])('%s on a fake length is INVALID_TYPE, not a TypeError (security F1)', (_label, schema, input, expected) => {
        expect(issues(request(schema), input)).toEqual(expected);
      });

      it('length checks still run on real strings and arrays', () => {
        expect(issues(request(z.string().max(1)), 'ab')).toEqual([' too_big']);
        expect(issues(request(z.array(z.number()).min(2)), [1])).toEqual([' too_small']);
        expect(issues(request(z.set(z.number()).max(1)), new Set([1, 2]))).toEqual([' too_big']);
      });

      it('builds once per schema and mode', () => {
        const schema = z.object({ a: z.string() });
        expect(request(schema)).toBe(request(schema));
        expect(request(schema)).not.toBe(response(schema));
      });

      it('keeps the description of a schema it copies', () => {
        const schema = z.object({ a: z.string() }).describe('An A.');
        expect(request(schema).description).toBe('An A.');
      });

      it.each(['draft-2020-12', 'openapi-3.0'] as const)(
        'meta({ id }) on an adapted object: the %s JSON Schema names it and matches the runtime',
        (target) => {
          const id = uniqueName('RawSchema_Named');
          const schema = z.object({ x: request(z.object({ a: z.string() }).meta({ id, description: 'An A.' })) });
          const json = z.toJSONSchema(schema, { io: 'input', target }) as JsonSchema;
          const group = target === 'openapi-3.0' ? 'definitions' : '$defs';
          expect((json.properties as Record<string, JsonSchema>).x).toEqual({ $ref: `#/${group}/${id}` });
          expect(json[group]).toEqual({
            [id]: {
              type: 'object',
              properties: { a: { type: 'string' } },
              required: ['a'],
              additionalProperties: false,
              description: 'An A.',
            },
          });
          expect(accepts(json, { x: { a: 'v' } })).toBe(true);
          expect(accepts(json, { x: { a: 'v', z: 1 } })).toBe(false);
          expect(schema.safeParse({ x: { a: 'v' } }).success).toBe(true);
          expect(schema.safeParse({ x: { a: 'v', z: 1 } }).success).toBe(false);
        },
      );

      it('a recursive object written with a getter', () => {
        const Node = z.object({
          name: z.string(),
          get children(): z.ZodOptional<z.ZodArray<typeof Node>> {
            return z.array(Node).optional();
          },
        });
        const schema = request(Node);
        expect(schema.parse({ name: 'a', children: [{ name: 'b' }] })).toEqual({
          name: 'a',
          children: [{ name: 'b' }],
        });
        expect(issues(schema, { name: 'a', children: [{ name: 'b', x: 1 }] })).toEqual([
          'children.0 unrecognized_keys',
        ]);
      });

      it('a recursive schema written with z.lazy', () => {
        interface Tree {
          value: number;
          next?: Tree;
        }
        const Tree: z.ZodType<Tree> = z.lazy(() => z.object({ value: z.number(), next: Tree.optional() }));
        const schema = request(Tree);
        expect(schema.parse({ value: 1, next: { value: 2 } })).toEqual({ value: 1, next: { value: 2 } });
        expect(issues(schema, { value: 1, next: { value: 2, x: 1 } })).toEqual(['next unrecognized_keys']);
      });

      it('a preprocessed object', () => {
        const schema = request(z.preprocess((value) => value ?? {}, z.object({ a: z.string().default('d') })));
        expect(schema.parse(undefined)).toEqual({ a: 'd' });
        expect(issues(schema, { b: 1 })).toEqual([' unrecognized_keys']);
      });
    });
  });

  describe('response', () => {
    describe('accepts', () => {
      it.each<[string, z.ZodType, unknown, unknown]>([
        ['an unknown key, stripped', z.object({ a: z.string() }), { a: 'x', secret: 1 }, { a: 'x' }],
        ['a strict object, now stripping', z.strictObject({ a: z.string() }), { a: 'x', secret: 1 }, { a: 'x' }],
        [
          'a nested unknown key, stripped',
          z.object({ a: z.object({ b: z.number() }) }),
          { a: { b: 1, c: 2 } },
          { a: { b: 1 } },
        ],
        ['a string within its bounds', z.string().min(2).max(3), 'abc', 'abc'],
        ['an enum value', z.enum(['a', 'b']), 'a', 'a'],
        ['a .overwrite() (keeps the type): run as written', z.string().overwrite((value) => value.trim()), ' a ', 'a'],
        ['a .trim(): run as written', z.string().trim(), ' a ', 'a'],
        [
          'an optional and a nullable',
          z.object({ a: z.string().optional(), b: z.number().nullable() }),
          { b: null },
          { b: null },
        ],
        ['a tuple and a union', z.tuple([z.string(), z.union([z.number(), z.boolean()])]), ['a', true], ['a', true]],
        ['an email', z.email(), 'a@b.co', 'a@b.co'],
        [
          'a z.record with z.enum keys (recheck 7 R3)',
          z.record(z.enum(['a', 'b']), z.number()),
          { a: 1, b: 2 },
          { a: 1, b: 2 },
        ],
        [
          'a z.partialRecord with z.literal keys',
          z.partialRecord(z.literal(['a', 'b']), z.number()),
          { a: 1 },
          { a: 1 },
        ],
      ])('%s', (_label, schema, input, expected) => {
        expect(response(schema).parse(input)).toEqual(expected);
      });

      it.each<[string, z.ZodType, unknown, string[]]>([
        ['a string over its bounds', z.string().min(2).max(3), 'abcdef', [' too_big']],
        ['a string failing its regex', z.string().regex(/^a+$/), 'bbb', [' invalid_format']],
        ['a number over its bounds', z.number().max(1), 5, [' too_big']],
        ['an array over its max', z.array(z.number()).max(1), [1, 2, 3], [' too_big']],
        ['a value a refinement rejects', z.number().refine((n) => n > 10), 1, [' custom']],
        ['a string that is no email', z.email(), 'not an email', [' invalid_format']],
        ['a fraction for z.int()', z.int(), 1.5, [' invalid_type']],
        ['a number past z.int32()', z.int32(), 2 ** 40, [' too_big']],
        ['a wrong type', z.object({ a: z.string() }), { a: 1 }, ['a invalid_type']],
        ['a value outside an enum', z.enum(['a', 'b']), 'c', [' invalid_value']],
      ])('checks its rules as written: %s', (_label, schema, input, expected) => {
        expect(issues(response(schema), input)).toEqual(expected);
      });

      it('meta({ id }) is kept on both sides, with the rest of the metadata', () => {
        const id = uniqueName('RawSchema_Response');
        const schema = z.object({ a: z.string().min(1) }).meta({ id, description: 'D' });
        expect(z.globalRegistry.get(response(schema))).toEqual({ id, description: 'D' });
        expect(z.globalRegistry.get(request(schema))).toEqual({ id, description: 'D' });
      });
    });

    describe('rejects', () => {
      it.each<[string, z.ZodType, string]>([
        ['a .transform()', lengthOf, 'a .pipe(), .transform(), z.preprocess() or z.codec()'],
        ['a .pipe()', z.string().pipe(z.email()), 'a .pipe(), .transform(), z.preprocess() or z.codec()'],
        [
          'a z.preprocess()',
          z.preprocess((value) => String(value), z.string()),
          'a .pipe(), .transform(), z.preprocess() or z.codec()',
        ],
        [
          'a z.preprocess(fn, z.any())',
          z.preprocess((value) => value, z.any()),
          'a .pipe(), .transform(), z.preprocess() or z.codec()',
        ],
        ['a codec', isoDate, 'a .pipe(), .transform(), z.preprocess() or z.codec()'],
        ['a codec in an object', z.object({ at: isoDate }), 'a .pipe(), .transform(), z.preprocess() or z.codec()'],
        ['a z.transform() on its own', z.transform((value: unknown) => String(value)), 'z.transform()'],
        ['a .default()', z.object({ a: z.string().default('d') }), '.default()'],
        ['a .prefault()', z.object({ a: z.string().prefault('d') }), '.prefault()'],
        ['a .catch()', z.object({ a: z.string().catch('d') }), '.catch()'],
        ['a z.lazy()', lazyTree(), 'z.lazy() (z.json() too)'],
        ['z.lazy(() => z.any())', z.lazy(() => z.any()), 'z.lazy() (z.json() too)'],
        ['z.json()', z.json(), 'z.lazy() (z.json() too)'],
        ['a bigint (design D1)', z.object({ n: z.bigint() }), 'a bigint, which JSON cannot carry,'],
        ['z.int64() (a bigint)', z.int64(), 'a bigint, which JSON cannot carry,'],
        ['a recursive object written with a getter', getterTree(), 'a recursive schema'],
      ])('%s needs { response }', (_label, schema, what) => {
        expect(() => response(schema)).toThrow(FieldSchemaError);
        expect(() => response(schema)).toThrow(`a response cannot use ${what} as written: ${NEEDS}`);
      });

      it.each<[string, z.ZodType, string]>([
        ['z.any()', z.any(), 'a response cannot hold z.any(): it allows anything.'],
        ['z.unknown()', z.unknown(), 'a response cannot hold z.unknown(): it allows anything.'],
        ['z.record()', z.record(z.string(), z.string()), 'a response cannot hold z.record(): it allows anything.'],
        ['z.any() nested in an object', z.object({ a: z.object({ b: z.any() }) }), 'z.any()'],
        ['z.unknown() in an array', z.array(z.unknown()), 'z.unknown()'],
        ['z.unknown() in an optional', z.unknown().optional(), 'z.unknown()'],
        [
          'a looseObject',
          z.looseObject({ a: z.string() }),
          'a response cannot hold an object with catchall/passthrough/looseObject: it allows any key.',
        ],
        ['an object made loose', z.object({ a: z.string() }).loose(), 'catchall/passthrough/looseObject'],
        ['a catchall object', z.object({ a: z.string() }).catchall(z.number()), 'catchall/passthrough/looseObject'],
        ['z.any() behind a getter', getterHolding(z.any()), 'z.any()'],
        [
          'z.custom()',
          z.custom<string>((value) => typeof value === 'string'),
          'a response cannot hold z.custom() or z.instanceof(): its shape cannot be checked.',
        ],
        ['z.instanceof()', z.object({ at: z.instanceof(Date) }), 'z.custom() or z.instanceof()'],
      ])('refuses %s: it cannot be a response allowlist', (_label, schema, message) => {
        expect(() => response(schema)).toThrow(FieldSchemaError);
        expect(() => response(schema)).toThrow(message);
      });
    });

    describe('edge cases', () => {
      it('builds once per schema', () => {
        const schema = z.object({ a: z.string() });
        expect(response(schema)).toBe(response(schema));
      });

      it('a schema that threw is not cached: it throws again', () => {
        const schema = z.object({ a: z.any() });
        expect(() => response(schema)).toThrow('z.any()');
        expect(() => response(schema)).toThrow('z.any()');
      });

      it('a schema shared at two places is not mistaken for a recursive one', () => {
        const shared = z.object({ a: z.string() });
        expect(
          response(z.object({ x: shared, y: z.array(shared) })).parse({ x: { a: 'p' }, y: [{ a: 'q', b: 1 }] }),
        ).toEqual({
          x: { a: 'p' },
          y: [{ a: 'q' }],
        });
      });
    });
  });
});

describe('a z.lazy that refers back to the DTO being built', () => {
  @Dto('RawSchema_LazyNode')
  class RawSchema_LazyNode {
    @Str({ max: 5 }) name!: string;
    @Optional()
    @Field(z.array(z.lazy((): z.ZodType<RawSchema_LazyNode> => schemaOf(RawSchema_LazyNode))).max(5))
    children?: RawSchema_LazyNode[] | null;
  }

  @Dto('RawSchema_LazyB')
  class RawSchema_LazyB {
    @Optional() @Nested(() => RawSchema_LazyA) a?: RawSchema_LazyA | null;
  }

  @Dto('RawSchema_LazyA')
  class RawSchema_LazyA {
    @Optional() @Field(z.lazy(() => schemaOf(RawSchema_LazyB))) b?: RawSchema_LazyB | null;
  }

  /** `levels` nodes, each the only child of the one above. */
  function chain(levels: number): unknown {
    let node: Record<string, unknown> = { name: 'leaf' };
    for (let level = 1; level < levels; level += 1) node = { name: 'n', children: [node] };
    return node;
  }

  describe('accepts', () => {
    it('a self reference, in a request', () => {
      const input = { name: 'a', children: [{ name: 'b', children: [{ name: 'c' }] }] };
      expect(ok(RawSchema_LazyNode, input)).toStrictEqual(input);
    });

    it('a mutual reference (a raw z.lazy one way, @Nested the other), in a request', () => {
      expect(ok(RawSchema_LazyA, { b: { a: { b: { a: null } } } })).toStrictEqual({ b: { a: { b: { a: null } } } });
    });

    it('a self reference, in a response, needs { response } (a z.lazy is not used as written)', () => {
      expect(() => schemaOf(RawSchema_LazyNode, 'response')).toThrow(
        "nest-zod-kit: 'RawSchema_LazyNode.children': a response cannot use z.lazy() (z.json() too) as written",
      );
    });
  });

  describe('rejects', () => {
    it.each<[string, unknown, { field: string; code: string }[]]>([
      [
        'an unknown key two levels down',
        { name: 'a', children: [{ name: 'b', children: [{ name: 'c', x: 1 }] }] },
        [{ field: 'children.0.children.0.x', code: 'UNKNOWN_FIELD' }],
      ],
      [
        'a rule of the DTO two levels down',
        { name: 'a', children: [{ name: 'b', children: [{ name: 'too long' }] }] },
        [{ field: 'children.0.children.0.name', code: 'TOO_LONG' }],
      ],
      [
        'an unknown key in the mutual reference',
        { b: { a: { b: { x: 1 } } } },
        [{ field: 'b.a.b.x', code: 'UNKNOWN_FIELD' }],
      ],
    ])('%s', (_label, input, expected) => {
      const dto = 'name' in (input as object) ? RawSchema_LazyNode : RawSchema_LazyA;
      expect(fail(dto, input).map(({ field, code }) => ({ field, code }))).toStrictEqual(expected);
    });

    it('a request nested past the depth limit is TOO_DEEP', () => {
      expect(fail(RawSchema_LazyNode, chain(40)).map((detail) => detail.code)).toStrictEqual(['TOO_DEEP']);
    });

    it('a mutual reference, in a response, needs { response }', () => {
      expect(() => schemaOf(RawSchema_LazyA, 'response')).toThrow('z.lazy() (z.json() too)');
    });
  });

  describe('edge cases', () => {
    it('a @Default holding the DTO itself still throws, naming the @Default', () => {
      @Dto(uniqueName('RawSchema_LazyDefault'))
      class SelfDefault {
        @Str({ max: 5 }) name!: string;
        @Default([{ name: 'r', children: [] }])
        @Field(z.array(z.lazy((): z.ZodType<SelfDefault> => schemaOf(SelfDefault))))
        children!: SelfDefault[];
      }
      expect((thrown(() => schemaOf(SelfDefault)) as Error).message).toBe(
        'nest-zod-kit: SelfDefault needs its own schema while it is built: a @Default holding a SelfDefault, or a oneOf listing it, refers to itself.',
      );
    });

    it('a @Default self-cycle in another DTO, reached through the z.lazy, throws when the schema is built', () => {
      @Dto(uniqueName('RawSchema_BadDefault'))
      class Bad {
        @Default(Object.create(null) as Bad) @Nested(() => Bad) self!: Bad;
      }
      @Dto(uniqueName('RawSchema_ViaLazy'))
      class ViaLazy {
        @Field(z.lazy(() => schemaOf(Bad))) bad!: Bad;
      }
      const error = thrown(() => schemaOf(ViaLazy), SchemaReentryError);
      expect([error.message, error.cls, error.mode]).toStrictEqual([
        'nest-zod-kit: Bad needs its own schema while it is built: a @Default holding a Bad, or a oneOf listing it, refers to itself.',
        Bad,
        'request',
      ]);
    });

    it('a getter that throws anything else throws when the schema is built', () => {
      @Dto(uniqueName('RawSchema_LazyBroken'))
      class Broken {
        @Field(
          z.lazy(() => {
            throw new Error('broken getter');
          }),
        )
        a!: unknown;
      }
      expect(() => schemaOf(Broken)).toThrow('broken getter');
    });

    it('parses again and again (the deferred z.lazy is resolved once)', () => {
      const input = { name: 'a', children: [{ name: 'b' }] };
      for (let run = 0; run < 3; run += 1) expect(ok(RawSchema_LazyNode, input)).toStrictEqual(input);
    });
  });
});

describe('a DTO inside raw zod, in a response (decision 5, diff #11)', () => {
  @Dto('RawSchema_DatedInner')
  class RawSchema_DatedInner {
    @DateTime() at!: string;
    @ObjectId() id!: string;
  }

  @Dto('RawSchema_DatedOuter')
  class RawSchema_DatedOuter {
    @Field(z.array(schemaOf(RawSchema_DatedInner)).max(5), {
      response: z.array(schemaOf(RawSchema_DatedInner, 'response')),
    })
    direct!: RawSchema_DatedInner[];
    @Field(schemaOf(RawSchema_DatedInner).describe('An inner.'), {
      response: schemaOf(RawSchema_DatedInner, 'response').describe('An inner.'),
    })
    described!: RawSchema_DatedInner;
  }

  const AT = new Date('2025-01-02T03:04:05.000Z');
  const ID = 'a'.repeat(24);
  const objectId = { toHexString: () => ID };

  describe('accepts', () => {
    it("{ response } with the DTO's response schema: a Date is sent as an ISO string, an ObjectId as hex, unknown keys stripped", () => {
      const inner = { at: AT, id: objectId, secret: 1 };
      expect(respond(RawSchema_DatedOuter, { direct: [inner], described: inner })).toStrictEqual({
        direct: [{ at: AT.toISOString(), id: ID }],
        described: { at: AT.toISOString(), id: ID },
      });
    });

    it('a request still uses the request schema', () => {
      expect(
        fail(RawSchema_DatedOuter, { direct: [{ at: 'x', id: ID }], described: { at: AT.toISOString(), id: ID } }),
      ).toStrictEqual([{ field: 'direct.0.at', code: 'INVALID_DATE', params: { format: 'datetime' } }]);
    });
  });

  describe('rejects', () => {
    it('without { response }, a DTO request schema in raw zod cannot be a response: the advice names the response schema', () => {
      @Dto(uniqueName('RawSchema_NoResponse'))
      class NoResponse {
        @Field(z.array(schemaOf(RawSchema_DatedInner))) direct!: RawSchema_DatedInner[];
      }
      expect(() => schemaOf(NoResponse, 'response')).toThrow(
        "a response cannot hold schemaOf(RawSchema_DatedInner), the request schema (strict, normalizing): use schemaOf(RawSchema_DatedInner, 'response').",
      );
    });

    it('what the DTO response schema rejects', () => {
      expect(
        issues(schemaOf(RawSchema_DatedOuter, 'response'), {
          direct: [{ at: 1, id: ID }],
          described: { at: AT, id: ID },
        }),
      ).toStrictEqual(['direct.0.at invalid_type']);
    });
  });
});

/** A `.transform()` with no schema after it: string → its length. */
const lengthOf = z.string().transform((value) => value.length);

/** An ISO date-time string in, a `Date` out. */
const isoDate = z.codec(z.iso.datetime(), z.date(), {
  decode: (value) => new Date(value),
  encode: (value) => value.toISOString(),
});

/** What a response that cannot use a raw schema as written asks for. */
const NEEDS =
  "give the field { response: z.… }, the schema of what a handler returns (for a DTO inside it, schemaOf(Dto, 'response')).";

/** A recursive schema written with `z.lazy`: `{ value, next? }`. */
function lazyTree(): z.ZodType {
  const Tree: z.ZodType = z.lazy(() => z.object({ value: z.number(), next: Tree.optional() }));
  return Tree;
}

/** A recursive schema written with a getter: `{ value, next? }`. */
function getterTree(): z.ZodType {
  const Tree = z.object({
    value: z.number(),
    get next(): z.ZodOptional<typeof Tree> {
      return Tree.optional();
    },
  });
  return Tree;
}

/** An object whose only key is a getter returning `schema`. */
function getterHolding(schema: z.ZodType): z.ZodType {
  return z.object({
    get a(): z.ZodType {
      return schema;
    },
  });
}

/** A printed path segment back as zod reports it: a number for an index. */
function segment(text: string): string | number {
  return /^\d+$/.test(text) ? Number(text) : text;
}

describe('an explicit { response } is checked: closed, and no DTO request schema (M1: decorators N1, design F3)', () => {
  @Dto('RawSchema_RespItem')
  class RawSchema_RespItem {
    @Str({ max: 5 }) id!: string;
  }

  /** A DTO with one field declared by `declare`; its response schema built. */
  function responseOf(field: (target: { f: unknown }) => void): () => unknown {
    class RawSchema_Resp {
      f?: unknown;
    }
    field(RawSchema_Resp.prototype as { f: unknown });
    Dto(uniqueName('RawSchema_Resp'))(RawSchema_Resp);
    return () => schemaOf(RawSchema_Resp, 'response');
  }

  const OPEN = {
    unknown: 'a response cannot hold z.unknown(): it allows anything.',
    any: 'a response cannot hold z.any(): it allows anything.',
    record: 'a response cannot hold z.record(): it allows anything.',
    loose: 'a response cannot hold an object with catchall/passthrough/looseObject: it allows any key.',
    custom: 'a response cannot hold z.custom() or z.instanceof(): its shape cannot be checked.',
  };

  describe('rejects', () => {
    it.each<[string, z.ZodType, string]>([
      ['z.unknown()', z.unknown(), OPEN.unknown],
      ['z.any()', z.any(), OPEN.any],
      ['z.looseObject()', z.looseObject({ id: z.number() }), OPEN.loose],
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- what older code still writes
      ['.passthrough()', z.object({ id: z.number() }).passthrough(), OPEN.loose],
      ['.catchall()', z.object({ id: z.number() }).catchall(z.string()), OPEN.loose],
      ['z.record()', z.record(z.string(), z.unknown()), OPEN.record],
      ['z.custom()', z.custom<string>(() => true), OPEN.custom],
      ['z.instanceof()', z.instanceof(Date), OPEN.custom],
      ['a loose object inside an array', z.array(z.looseObject({ id: z.number() })), OPEN.loose],
      [
        'z.unknown() a pipe gives',
        z
          .string()
          .transform((s): unknown => JSON.parse(s))
          .pipe(z.object({ a: z.unknown() })),
        OPEN.unknown,
      ],
      ['a z.looseRecord, even with closed keys', z.looseRecord(z.enum(['a']), z.number()), OPEN.record],
      ['a z.record whose keys are a pattern', z.partialRecord(z.string().regex(/^a/), z.number()), OPEN.record],
      ['z.unknown() behind a z.lazy', z.lazy(() => z.object({ a: z.unknown() })), OPEN.unknown],
      [
        "a DTO's request schema",
        schemaOf(RawSchema_RespItem),
        "a response cannot hold schemaOf(RawSchema_RespItem), the request schema (strict, normalizing): use schemaOf(RawSchema_RespItem, 'response').",
      ],
      [
        "a DTO's request schema in an array",
        z.array(schemaOf(RawSchema_RespItem)),
        "use schemaOf(RawSchema_RespItem, 'response').",
      ],
    ])('{ response: %s } throws when the response schema is built', (_label, schema, message) => {
      const build = responseOf((target) => {
        Str({ max: 2, response: schema })(target, 'f');
      });
      expect(build).toThrow(message);
      expect(build).toThrow(/^nest-zod-kit: 'RawSchema_Resp\.f': /);
    });

    it('on @Field and customField too, and a request still works', () => {
      const field = responseOf((target) => {
        Field(z.string(), { response: z.unknown() })(target, 'f');
      });
      expect(field).toThrow(OPEN.unknown);
      const custom = responseOf((target) => {
        customField(z.string(), { response: z.any() })(target, 'f');
      });
      expect(custom).toThrow(OPEN.any);
      @Dto(uniqueName('RawSchema_RespRequest'))
      class RawSchema_RespRequest {
        @Str({ max: 2, response: z.unknown() }) f!: string;
      }
      expect(ok(RawSchema_RespRequest, { f: 'ab' })).toEqual({ f: 'ab' });
    });
  });

  describe('accepts', () => {
    it.each<[string, z.ZodType]>([
      ['a transform', z.bigint().transform(String)],
      ['a pipe and a default', z.string().default('x').pipe(z.string())],
      ['a strict object', z.strictObject({ id: z.string() })],
      ["a DTO's response schema", schemaOf(RawSchema_RespItem, 'response')],
      ["a DTO's response schema in an array", z.array(schemaOf(RawSchema_RespItem, 'response'))],
      ['a z.lazy of a DTO response schema', z.lazy(() => schemaOf(RawSchema_RespItem, 'response'))],
      // What a pipe or a transform takes is never sent: only its output is checked (recheck 7 R2).
      ['z.unknown() a pipe takes', z.unknown().pipe(z.string())],
      ['z.any() a transform takes', z.any().transform(String)],
      ['a loose object a transform picks from', z.looseObject({ id: z.number() }).transform((o) => ({ id: o.id }))],
      [
        'a z.record a transform takes',
        z.record(z.string(), z.number()).transform(Object.keys).pipe(z.array(z.string())),
      ],
      // Closed keys: zod rejects any other key (recheck 7 R3).
      ['a z.record with z.enum keys', z.record(z.enum(['a', 'b']), z.number())],
      ['a z.partialRecord with z.enum keys', z.partialRecord(z.enum(['a', 'b']), z.number())],
      ['a z.record with a z.literal key', z.record(z.literal('a'), z.number())],
      ['a z.record with a union of literal keys', z.record(z.union([z.literal('a'), z.literal('b')]), z.number())],
    ])('{ response: %s }', (_label, schema) => {
      expect(
        responseOf((target) => {
          Field(z.unknown(), { response: schema })(target, 'f');
        }),
      ).not.toThrow();
    });

    it('a z.lazy back to the DTO being built (a tree): its own build checks it', () => {
      @Dto('RawSchema_RespTree')
      class RawSchema_RespTree {
        @Int() value!: number;
        @Optional()
        @Field(z.lazy(() => schemaOf(RawSchema_RespTree)), {
          response: z.lazy(() => schemaOf(RawSchema_RespTree, 'response')),
        })
        next?: RawSchema_RespTree | null;
      }
      expect(respond(RawSchema_RespTree, { value: 1, next: { value: 2, secret: 1 } })).toStrictEqual({
        value: 1,
        next: { value: 2 },
      });
    });

    it("a DTO's response schema in raw zod needs no { response }: a response uses it as it is", () => {
      @Dto(uniqueName('RawSchema_RespRaw'))
      class RawSchema_RespRaw {
        @Field(z.array(schemaOf(RawSchema_RespItem, 'response'))) items!: RawSchema_RespItem[];
      }
      const items = schemaOf(RawSchema_RespRaw, 'response') as unknown as z.ZodObject;
      expect((items.shape.items as z.ZodArray).element).toBe(schemaOf(RawSchema_RespItem, 'response'));
      expect(respond(RawSchema_RespRaw, { items: [{ id: 'a', secret: 1 }] })).toStrictEqual({ items: [{ id: 'a' }] });
    });

    it('a getter-recursive response schema is walked once per schema', () => {
      expect(
        responseOf((target) => {
          Field(z.unknown(), { response: getterTree() })(target, 'f');
        }),
      ).not.toThrow();
    });
  });

  it('a z.lazy whose getter throws: the error is thrown', () => {
    const broken = z.lazy((): z.ZodType => {
      throw new Error('broken getter');
    });
    expect(
      responseOf((target) => {
        Field(z.unknown(), { response: broken })(target, 'f');
      }),
    ).toThrow('broken getter');
  });
});

describe('a DTO request schema inside raw zod is used as it is (M5: decorators N2, diff M3)', () => {
  @Dto('RawSchema_Geo')
  class RawSchema_Geo {
    @Int() lat!: number;
  }

  @Dto('RawSchema_Address')
  class RawSchema_Address {
    @Str({ max: 5, error: 'BAD_CITY' }) city!: string;
    @Optional() @Nested(() => RawSchema_Geo) geo?: RawSchema_Geo | null;
  }

  @Dto('RawSchema_Outer6')
  class RawSchema_Outer6 {
    @Str({ max: 2, error: 'OE' }) s!: string;
    @RequiredIf(() => true) @Int() p?: number | null;
    @Optional() @Nested(() => RawSchema_Geo) n?: RawSchema_Geo | null;
  }

  @Dto('RawSchema_Holders')
  class RawSchema_Holders {
    @Optional() @Field(z.record(z.string().max(10), schemaOf(RawSchema_Address))) m?: Record<
      string,
      RawSchema_Address
    > | null;
    @Optional() @Field(schemaOf(RawSchema_Outer6)) one?: RawSchema_Outer6 | null;
    @Optional() @ArrayOf(schemaOf(RawSchema_Outer6), { max: 2 }) many?: RawSchema_Outer6[] | null;
    @Optional() @Field(z.array(schemaOf(RawSchema_Outer6))) raw?: RawSchema_Outer6[] | null;
    @Optional() @Field(schemaOf(RawSchema_Address), { error: 'FE_HOLD' }) held?: RawSchema_Address | null;
    @Optional() @Doc({ description: 'documented' }) @Field(schemaOf(RawSchema_Outer6)) doc?: RawSchema_Outer6 | null;
  }

  it('the request adapter gives a DTO request schema back as it is, also one holding @Nested', () => {
    const dto = schemaOf(RawSchema_Address);
    expect(request(dto)).toBe(dto);
    const adapted = request(z.array(dto)) as z.ZodArray;
    expect(adapted.element).toBe(dto);
    expect(dtoOfRequestSchema(dto)).toBe(RawSchema_Address);
  });

  it.each<[string, unknown]>([
    ['a clone', schemaOf(RawSchema_Address).optional()],
    ['the response schema', schemaOf(RawSchema_Address, 'response')],
    ['a raw zod schema', z.object({})],
    ['no schema', 'schemaOf'],
  ])('dtoOfRequestSchema of %s: undefined', (_label, schema) => {
    expect(dtoOfRequestSchema(schema)).toBeUndefined();
  });

  it("a DTO's field error inside a record of DTOs (decorators N2)", () => {
    expect(fail(RawSchema_Holders, { m: { home: { city: 'Dhaka-city' } } })).toStrictEqual([
      { field: 'm.home.city', code: 'BAD_CITY', params: { max: 5 } },
    ]);
  });

  it.each(['one', 'many.0', 'raw.0', 'doc'])(
    "%s: the DTO's field error and its @RequiredIf, after an aborting sibling (decorators N2)",
    (path) => {
      const [key, index] = path.split('.');
      const value = { s: 'abc' };
      expect(fail(RawSchema_Holders, { [key ?? '']: index === undefined ? value : [value] })).toStrictEqual([
        { field: `${path}.s`, code: 'OE', params: { max: 2 } },
        { field: `${path}.p`, code: 'REQUIRED' },
      ]);
    },
  );

  it("@Doc on @Field(schemaOf(Dto)) keeps the DTO's own schema, and documents it (recheck 7 R5)", () => {
    @Dto('RawSchema_DocHolder')
    class RawSchema_DocHolder {
      @Doc({ description: 'request' }) @Field(schemaOf(RawSchema_Outer6)) m!: RawSchema_Outer6;
    }
    @Dto('RawSchema_DocResponse')
    class RawSchema_DocResponse {
      @Doc({ description: 'response' }) @Field(schemaOf(RawSchema_Geo, 'response')) g!: RawSchema_Geo;
    }
    expect(fail(RawSchema_DocHolder, { m: { s: 'abc' } })).toStrictEqual([
      { field: 'm.s', code: 'OE', params: { max: 2 } },
      { field: 'm.p', code: 'REQUIRED' },
    ]);
    expect(respond(RawSchema_DocResponse, { g: { lat: 1, x: 1 } })).toStrictEqual({ g: { lat: 1 } });
    const properties = (dto: abstract new () => unknown, mode: 'request' | 'response'): unknown => {
      const io = mode === 'request' ? 'input' : 'output';
      const document = z.toJSONSchema(schemaOf(dto, mode), { io }) as {
        $defs: Record<string, { properties: unknown }>;
      };
      return document.$defs[dto.name]?.properties;
    };
    expect(properties(RawSchema_DocHolder, 'request')).toStrictEqual({
      m: { description: 'request', $ref: '#/$defs/RawSchema_Outer6' },
    });
    expect(properties(RawSchema_DocResponse, 'response')).toStrictEqual({
      g: { description: 'response', $ref: '#/$defs/RawSchema_Geo' },
    });
  });

  it("a holder's error does not replace the DTO's own field codes (diff L9); it does apply to the value itself", () => {
    expect(fail(RawSchema_Holders, { held: { city: 'toolong' } })).toStrictEqual([
      { field: 'held.city', code: 'BAD_CITY', params: { max: 5 } },
    ]);
    expect(fail(RawSchema_Holders, { held: { city: 'a', geo: { lat: 'x' } } })).toStrictEqual([
      { field: 'held.geo.lat', code: 'INVALID_TYPE', params: { expected: 'number' } },
    ]);
    expect(fail(RawSchema_Holders, { held: 'x' })).toStrictEqual([
      { field: 'held', code: 'FE_HOLD', params: { expected: 'object' } },
    ]);
  });
});
