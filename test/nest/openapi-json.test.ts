import { createHash } from 'node:crypto';
import { Ajv } from 'ajv';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  defsKeyOf,
  defsOf,
  extractSelfRefRoot,
  forOpenApi30,
  type JsonSchema,
  mapSchemas,
  nameUnnamedDefs,
  nullableForOpenApi30,
  refName,
  refNamesIn,
  renameDefs,
  renameRefs,
  stableJson,
  withDefs,
} from '../../src/nest/openapi-json.js';

const ref = (name: string) => ({ $ref: `#/definitions/${name}` });
const NULL_ONLY = { type: 'object', nullable: true, enum: [null] };
const TWO_PATTERNS = [
  { type: 'string', pattern: '^a' },
  { type: 'string', pattern: 'b$' },
] as const;

/** An OpenAPI 3.0 node as draft-07 for ajv: `nullable` next to `type` adds `null` to it. */
function asDraft07(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(asDraft07);
  if (node === null || typeof node !== 'object') return node;
  const { nullable, ...rest } = node as JsonSchema;
  const mapped = Object.fromEntries(Object.entries(rest).map(([key, value]) => [key, asDraft07(value)]));
  return nullable === true && typeof mapped.type === 'string' ? { ...mapped, type: [mapped.type, 'null'] } : mapped;
}

describe('defsKeyOf / defsOf / withDefs', () => {
  describe('accepts', () => {
    it.each([
      ['draft-2020-12', '$defs'],
      ['draft-07', 'definitions'],
      ['openapi-3.0', 'definitions'],
    ])('%s → %s', (target, key) => {
      expect(defsKeyOf(target)).toBe(key);
    });

    it('reads and replaces the definitions', () => {
      const json = { $ref: '#/definitions/A', definitions: { A: { type: 'string' } } };
      expect(defsOf(json, 'definitions')).toStrictEqual({ A: { type: 'string' } });
      expect(withDefs(json, 'definitions', { B: {} })).toStrictEqual({
        $ref: '#/definitions/A',
        definitions: { B: {} },
      });
    });
  });

  describe('edge cases', () => {
    it('no definitions → an empty object; writing none leaves the key out', () => {
      expect(defsOf({ type: 'string' }, '$defs')).toStrictEqual({});
      expect(withDefs({ type: 'string', $defs: { A: {} } }, '$defs', {})).toStrictEqual({ type: 'string' });
    });
  });
});

describe('mapSchemas', () => {
  describe('accepts', () => {
    it('rewrites every node, children first, and copies', () => {
      const json = { type: 'object', properties: { a: { type: 'string' } } };
      const seen: string[] = [];
      const mapped = mapSchemas(json, (node) => {
        seen.push(Object.keys(node).join(','));
        return { ...node, x: true };
      });
      expect(mapped).toStrictEqual({ type: 'object', x: true, properties: { a: { type: 'string', x: true } } });
      expect(seen).toStrictEqual(['type', 'type,properties']);
      expect(json).toStrictEqual({ type: 'object', properties: { a: { type: 'string' } } });
    });
  });

  describe('edge cases', () => {
    it.each(['example', 'examples', 'default', 'enum', 'const'])('leaves data under %s alone', (key) => {
      const data = { nullable: true, $ref: '#/definitions/A' };
      const mapped = mapSchemas({ [key]: data }, (node) => ({ ...node, seen: true })) as JsonSchema;
      expect(mapped[key]).toBe(data);
    });

    it.each(['default', 'enum', 'example', 'nullable'])('a field named %s is still a schema', (field) => {
      const json = {
        properties: { [field]: { $ref: '#/definitions/A' } },
        $defs: { enum: { items: { $ref: '#/definitions/A' } } },
      };
      expect(renameRefs(json, new Map([['A', 'B']]))).toStrictEqual({
        properties: { [field]: { $ref: '#/definitions/B' } },
        $defs: { enum: { items: { $ref: '#/definitions/B' } } },
      });
    });

    it('a schema map that is not an object is mapped as it is', () => {
      expect(mapSchemas({ properties: null, definitions: [{}] }, (node) => ({ ...node, n: 1 }))).toStrictEqual({
        properties: null,
        definitions: [{ n: 1 }],
        n: 1,
      });
    });

    it('maps arrays and keeps scalars and null', () => {
      expect(mapSchemas([1, null, 'a', [{}]], (node) => ({ ...node, n: 1 }))).toStrictEqual([1, null, 'a', [{ n: 1 }]]);
    });
  });
});

describe('renameRefs / renameDefs', () => {
  const json = {
    $ref: '#/definitions/A',
    definitions: {
      A: { type: 'object', properties: { b: ref('B'), c: ref('C') } },
      B: { type: 'object', properties: { a: ref('A') } },
      C: { type: 'string' },
    },
  };

  describe('accepts', () => {
    it('renames the definitions and every ref to them', () => {
      expect(renameDefs(json, 'definitions', new Map([['A', 'AInput']]))).toStrictEqual({
        $ref: '#/definitions/AInput',
        definitions: {
          AInput: { type: 'object', properties: { b: ref('B'), c: ref('C') } },
          B: { type: 'object', properties: { a: ref('AInput') } },
          C: { type: 'string' },
        },
      });
    });

    it('renameRefs renames refs only', () => {
      expect(renameRefs({ items: ref('C') }, new Map([['C', 'D']]))).toStrictEqual({ items: ref('D') });
    });

    it('renameRefs with another prefix', () => {
      expect(
        renameRefs({ items: { $ref: '#/components/schemas/C' } }, new Map([['C', 'D']]), '#/components/schemas/'),
      ).toStrictEqual({ items: { $ref: '#/components/schemas/D' } });
    });
  });

  describe('edge cases', () => {
    it('no names → the same document', () => {
      expect(renameDefs(json, 'definitions', new Map())).toBe(json);
    });

    it('refs of another kind ($defs, external, not a string) are left alone', () => {
      const other = { a: { $ref: '#/$defs/A' }, b: { $ref: 'http://x/A' }, c: { $ref: 1 } };
      expect(renameRefs(other, new Map([['A', 'Z']]))).toStrictEqual(other);
    });
  });
});

describe('refName / refNamesIn', () => {
  describe('accepts', () => {
    it.each<[JsonSchema, string, string | undefined]>([
      [ref('A'), '#/definitions/', 'A'],
      [{ $ref: '#/components/schemas/B' }, '#/components/schemas/', 'B'],
    ])('%j with %s → %s', (node, prefix, name) => {
      expect(refName(node, prefix)).toBe(name);
    });

    it('refNamesIn lists every ref with the prefix, in the order of the sorted text, repeats included', () => {
      const json = { z: ref('Z'), a: { items: ref('A'), other: { $ref: '#/$defs/X' } }, m: [ref('A')] };
      expect(refNamesIn(json, '#/definitions/')).toStrictEqual(['A', 'A', 'Z']);
    });
  });

  describe('rejects', () => {
    it.each<[string, JsonSchema]>([
      ['another prefix', { $ref: '#/$defs/A' }],
      ['an external ref', { $ref: 'http://x/A' }],
      ['a ref that is not a string', { $ref: 1 }],
      ['no ref', { type: 'string' }],
    ])('%s → undefined', (_label, node) => {
      expect(refName(node, '#/definitions/')).toBeUndefined();
    });
  });

  describe('edge cases', () => {
    it('refs under data keys (default, example) are not refs', () => {
      expect(refNamesIn({ default: ref('A'), example: ref('B') }, '#/definitions/')).toStrictEqual([]);
    });
  });
});

describe('stableJson', () => {
  describe('accepts', () => {
    it('ignores key order, at every level', () => {
      expect(stableJson({ b: 1, a: { d: [{ y: 1, x: 2 }], c: null } })).toBe(
        stableJson({ a: { c: null, d: [{ x: 2, y: 1 }] }, b: 1 }),
      );
    });
  });

  describe('rejects', () => {
    it('keeps array order and values apart', () => {
      expect(stableJson([1, 2])).not.toBe(stableJson([2, 1]));
      expect(stableJson({ a: 1 })).not.toBe(stableJson({ a: '1' }));
    });
  });
});

describe('nameUnnamedDefs', () => {
  const cat = (name: string) => ({
    type: 'object',
    properties: { name: { type: 'string' }, subs: { type: 'array', items: ref(name) } },
  });

  describe('accepts', () => {
    it('names __schemaN after its content, and renames the refs', () => {
      const named = nameUnnamedDefs(
        {
          $ref: '#/definitions/A',
          definitions: { A: { properties: { c: ref('__schema0') } }, __schema0: cat('__schema0') },
        },
        'definitions',
      );
      const [name] = Object.keys(defsOf(named, 'definitions')).filter((key) => key !== 'A');
      expect(name).toMatch(/^Recursive_[0-9a-f]{12}$/);
      expect(defsOf(named, 'definitions')).toStrictEqual({
        A: { properties: { c: ref(String(name)) } },
        [String(name)]: cat(String(name)),
      });
    });

    it('the same content gets the same name in every conversion (zod numbers each one from 0)', () => {
      const first = nameUnnamedDefs({ definitions: { __schema0: cat('__schema0') } }, 'definitions');
      const second = nameUnnamedDefs({ definitions: { X: {}, __schema3: cat('__schema3') } }, 'definitions');
      expect(Object.keys(defsOf(second, 'definitions'))).toContain(Object.keys(defsOf(first, 'definitions'))[0]);
    });
  });

  describe('rejects', () => {
    it('two different recursive schemas never share a name (regression: both were __schema0)', () => {
      const a = nameUnnamedDefs({ definitions: { __schema0: cat('__schema0') } }, 'definitions');
      const folder = {
        type: 'object',
        properties: { title: { type: 'number' }, children: { items: ref('__schema0') } },
      };
      const b = nameUnnamedDefs({ definitions: { __schema0: folder } }, 'definitions');
      expect(Object.keys(defsOf(a, 'definitions'))).not.toStrictEqual(Object.keys(defsOf(b, 'definitions')));
    });
  });

  describe('edge cases', () => {
    it('a made-up definition is named after the ones it reaches too (regression: refs between them did not count)', () => {
      const pair = (field: string) =>
        nameUnnamedDefs(
          {
            $ref: '#/definitions/__schema0',
            definitions: {
              __schema0: { properties: { self: ref('__schema0'), other: ref('__schema1') } },
              __schema1: { properties: { [field]: { type: 'string' }, back: ref('__schema0'), me: ref('__schema1') } },
            },
          },
          'definitions',
        );
      const [first, second] = [pair('x'), pair('y')];
      expect(first.$ref).not.toBe(second.$ref);
      expect(Object.keys(defsOf(first, 'definitions'))).toHaveLength(2);
    });

    it('a single self-recursive definition: the hash of its text with the self ref as ~', () => {
      const named = nameUnnamedDefs({ definitions: { __schema0: cat('__schema0') } }, 'definitions');
      const hash = createHash('sha256')
        .update(stableJson(cat('~')))
        .digest('hex')
        .slice(0, 12);
      expect(Object.keys(defsOf(named, 'definitions'))).toStrictEqual([`Recursive_${hash}`]);
    });

    it('a ref from a made-up definition to a named one is kept as it is', () => {
      const tree = { properties: { self: ref('__schema0'), a: ref('A') } };
      const named = nameUnnamedDefs({ definitions: { A: { type: 'string' }, __schema0: tree } }, 'definitions');
      const hash = createHash('sha256')
        .update(stableJson({ properties: { self: ref('~'), a: ref('A') } }))
        .digest('hex')
        .slice(0, 12);
      expect(defsOf(named, 'definitions')).toStrictEqual({
        A: { type: 'string' },
        [`Recursive_${hash}`]: { properties: { self: ref(`Recursive_${hash}`), a: ref('A') } },
      });
    });

    it('nothing unnamed → the same document', () => {
      const json = { definitions: { A: {} } };
      expect(nameUnnamedDefs(json, 'definitions')).toBe(json);
    });

    it('two made-up definitions with one content in one conversion get one name (regression: they got _2)', () => {
      const named = nameUnnamedDefs(
        {
          $defs: {
            __schema0: { items: { $ref: '#/$defs/__schema1' } },
            __schema1: { items: { $ref: '#/$defs/__schema0' } },
          },
        },
        '$defs',
      );
      const names = Object.keys(defsOf(named, '$defs'));
      expect(names).toHaveLength(1);
      expect(defsOf(named, '$defs')).toStrictEqual({
        [String(names[0])]: { items: { $ref: `#/$defs/${String(names[0])}` } },
      });
    });

    it('two z.json() instances in one conversion are one component (regression: AUDIT5-diff #2)', () => {
      const json = z.toJSONSchema(z.object({ a: z.json(), b: z.json() }), { target: 'openapi-3.0' }) as JsonSchema;
      expect(Object.keys(defsOf(json, 'definitions'))).toHaveLength(2);
      const named = nameUnnamedDefs(json, 'definitions');
      const names = Object.keys(defsOf(named, 'definitions'));
      expect(names).toHaveLength(1);
      const properties = named.properties as Record<string, JsonSchema>;
      expect(refNamesIn(properties.a, '#/definitions/')).toStrictEqual(names);
      expect(refNamesIn(properties.b, '#/definitions/')).toStrictEqual(names);
    });
  });
});

describe('extractSelfRefRoot', () => {
  describe('accepts', () => {
    it("moves an id-less root that refers to itself ('#') into __root", () => {
      const json = { $schema: 's', type: 'object', properties: { next: { $ref: '#' } }, $defs: { A: {} } };
      expect(extractSelfRefRoot(json, '$defs')).toStrictEqual({
        $schema: 's',
        $ref: '#/$defs/__root',
        $defs: { A: {}, __root: { type: 'object', properties: { next: { $ref: '#/$defs/__root' } } } },
      });
    });

    it('without $schema and without other definitions', () => {
      expect(extractSelfRefRoot({ items: { $ref: '#' } }, 'definitions')).toStrictEqual({
        $ref: '#/definitions/__root',
        definitions: { __root: { items: { $ref: '#/definitions/__root' } } },
      });
    });
  });

  describe('edge cases', () => {
    it('no self reference → the same document', () => {
      const json = { $ref: '#/definitions/A', definitions: { A: {} } };
      expect(extractSelfRefRoot(json, 'definitions')).toBe(json);
    });
  });
});

describe('forOpenApi30', () => {
  describe('accepts', () => {
    it.each<[string, JsonSchema, JsonSchema]>([
      ['type null (z.literal(null))', { type: 'null', enum: [null] }, NULL_ONLY],
      [
        'type null with const and a description',
        { type: 'null', const: null, description: 'd' },
        { description: 'd', ...NULL_ONLY },
      ],
      [
        'z.file(): no contentEncoding / contentMediaType',
        { type: 'string', format: 'binary', contentEncoding: 'binary', contentMediaType: 'image/png' },
        { type: 'string', format: 'binary' },
      ],
      ['a nullable $ref', { nullable: true, $ref: '#/definitions/A' }, { anyOf: [ref('A'), NULL_ONLY] }],
      ['a bare allOf of one $ref → the $ref (regression VERIFY6-fuzz N4)', { allOf: [ref('A')] }, ref('A')],
    ])('%s', (_label, node, expected) => {
      expect(forOpenApi30(node)).toStrictEqual(expected);
    });
  });

  describe('edge cases', () => {
    it('a schema 3.0 can read → the same node', () => {
      const node = { type: 'string', format: 'binary' };
      expect(forOpenApi30(node)).toBe(node);
    });

    it.each<[string, JsonSchema]>([
      ['two members', { allOf: [ref('A'), ref('B')] }],
      ['a sibling keyword', { allOf: [ref('A')], description: 'd' }],
      ['a member that is no object', { allOf: [true] }],
    ])('an allOf with %s stays', (_label, node) => {
      expect(forOpenApi30(node)).toStrictEqual(node);
    });

    it('a field named contentEncoding stays (only keywords go)', () => {
      expect(mapSchemas({ properties: { contentEncoding: { type: 'string' } } }, forOpenApi30)).toStrictEqual({
        properties: { contentEncoding: { type: 'string' } },
      });
    });
  });
});

describe('nullableForOpenApi30', () => {
  describe('accepts', () => {
    it.each<[string, JsonSchema, JsonSchema]>([
      [
        'a nullable enum lists null',
        { nullable: true, type: 'string', enum: ['a'] },
        { nullable: true, type: 'string', enum: ['a', null] },
      ],
      ['a nullable $ref (allOf)', { nullable: true, allOf: [ref('A')] }, { anyOf: [ref('A'), NULL_ONLY] }],
      ['a bare nullable $ref', { nullable: true, $ref: '#/definitions/A' }, { anyOf: [ref('A'), NULL_ONLY] }],
      [
        'a nullable oneOf',
        { nullable: true, oneOf: [ref('A'), ref('B')] },
        { anyOf: [{ oneOf: [ref('A'), ref('B')] }, NULL_ONLY] },
      ],
      [
        'a nullable anyOf (flattened)',
        { nullable: true, anyOf: [ref('A'), ref('B')] },
        { anyOf: [ref('A'), ref('B'), NULL_ONLY] },
      ],
      [
        'annotations stay outside',
        { nullable: true, description: 'd', example: null, default: null, deprecated: true, allOf: [ref('A')] },
        { description: 'd', example: null, default: null, deprecated: true, anyOf: [ref('A'), NULL_ONLY] },
      ],
      [
        'a schema with more than the composition keeps it as one alternative',
        { nullable: true, allOf: [ref('A')], properties: { a: {} } },
        { anyOf: [{ allOf: [ref('A')], properties: { a: {} } }, NULL_ONLY] },
      ],
      [
        'an allOf of two keeps them together',
        { nullable: true, allOf: [ref('A'), ref('B')] },
        { anyOf: [{ allOf: [ref('A'), ref('B')] }, NULL_ONLY] },
      ],
      [
        'a type with two patterns in allOf (regression: AUDIT5-fuzz F-A)',
        { nullable: true, type: 'string', maxLength: 8, allOf: [TWO_PATTERNS[0], TWO_PATTERNS[1]] },
        { anyOf: [{ type: 'string', maxLength: 8, allOf: [TWO_PATTERNS[0], TWO_PATTERNS[1]] }, NULL_ONLY] },
      ],
      [
        'a type with not',
        { nullable: true, type: 'string', not: { enum: ['x'] } },
        { anyOf: [{ type: 'string', not: { enum: ['x'] } }, NULL_ONLY] },
      ],
    ])('%s', (_label, node, expected) => {
      expect(nullableForOpenApi30(node)).toStrictEqual(expected);
    });

    it('a nullable two-pattern string accepts null (and still its strings) once rewritten (F-A)', () => {
      const rewritten = nullableForOpenApi30({ nullable: true, type: 'string', allOf: [...TWO_PATTERNS] });
      const validate = new Ajv({ strict: false }).compile(asDraft07(rewritten) as object);
      expect([null, 'ab', 'a-b', 'ba', 5].map((value) => validate(value))).toStrictEqual([
        true,
        true,
        true,
        false,
        false,
      ]);
    });
  });

  describe('edge cases', () => {
    it.each<[string, JsonSchema]>([
      ['not nullable', { allOf: [ref('A')] }],
      ['nullable with a type', { nullable: true, type: 'string' }],
      ['an enum that lists null already', { nullable: true, type: 'string', enum: ['a', null] }],
      ['nullable with nothing to wrap', { nullable: true }],
      ['nullable: false', { nullable: false, allOf: [ref('A')] }],
    ])('%s → unchanged', (_label, node) => {
      expect(nullableForOpenApi30(node)).toBe(node);
    });
  });
});
