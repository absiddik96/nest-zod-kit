/**
 * Contract of src/core/zod-internals.ts: every zod internal the package relies on, against real
 * zod schemas. A zod release that changes one of them fails here, by function name. The Standard
 * Schema part is pinned in standard-schema-internals.test.ts.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  afterKeysParsed,
  childChanges,
  docOnly,
  guardedSizeChecks,
  isClassicZodSchema,
  isCodec,
  isLooseObject,
  isPipe,
  isTransform,
  isZodSchema,
  lazyGetter,
  literalValues,
  messageSaysNothingReceived,
  objectCatchall,
  objectShape,
  pipeOutput,
  type RawIssue,
  rebuildWith,
  regexesOf,
  resetLazy,
  schemaKind,
  unionIssueDiscriminator,
  unionIssueOptions,
  withGuardedSizes,
} from '../../src/core/zod-internals.js';

const str = z.string();
const num = z.number();
const toNumber = z.transform((value: unknown) => Number(value));
const preprocessed = z.preprocess((value) => value, num);
const transformed = z.string().transform((value) => value.length);
const piped = str.pipe(z.string());
const codec = z.codec(z.string(), z.number(), { decode: Number, encode: String });
const variants = z.discriminatedUnion('type', [z.object({ type: z.literal('a') }), z.object({ type: z.literal('b') })]);

/** Replaces every `z.string()` child with `z.number()`; leaves anything else as it is. */
const stringToNumber = (child: z.core.$ZodType): z.core.$ZodType => (child === str ? num : child);

function unionIssue(schema: z.ZodType, input: unknown): Extract<z.core.$ZodIssue, { code: 'invalid_union' }> {
  const issue = schema.safeParse(input).error?.issues[0];
  if (issue?.code !== 'invalid_union') throw new Error(`expected an invalid_union issue, got ${String(issue?.code)}`);
  return issue;
}

function firstMessage(schema: z.ZodType, input: unknown): string {
  return schema.safeParse(input).error?.issues[0]?.message ?? '';
}

function readJson(path: string): { version?: string; peerDependencies?: Record<string, string> } {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as {
    version?: string;
    peerDependencies?: Record<string, string>;
  };
}

/** `major.minor.patch` of a version (a prerelease or build suffix is ignored). */
function parseVersion(version: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) throw new Error(`not a version: ${version}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** A tiny semver check: `||`-separated `^x.y.z` ranges (major ≥ 1), all the peer range uses. */
function satisfies(version: string, range: string): boolean {
  const [major, minor, patch] = parseVersion(version);
  return range.split('||').some((part) => {
    const caret = /^\^(\d+\.\d+\.\d+)$/.exec(part.trim())?.[1];
    if (caret === undefined) throw new Error(`unsupported range: ${part.trim()}`);
    const [low, lowMinor, lowPatch] = parseVersion(caret);
    return major === low && (minor > lowMinor || (minor === lowMinor && patch >= lowPatch));
  });
}

describe('zod-internals', () => {
  describe('accepts', () => {
    it.each<[string, unknown]>([
      ['z.string()', str],
      ['z.object({})', z.object({})],
      ['a core schema (only `_zod`)', { _zod: {} }],
    ])('isZodSchema(%s) → true', (_label, value) => {
      expect(isZodSchema(value)).toBe(true);
    });

    it.each<[string, z.core.$ZodType, string]>([
      ['z.string()', str, 'string'],
      ['z.email()', z.email(), 'string'],
      ['z.number()', num, 'number'],
      ['z.int()', z.int(), 'number'],
      ['z.boolean()', z.boolean(), 'boolean'],
      ['z.literal()', z.literal('a'), 'literal'],
      ['z.enum()', z.enum(['a', 'b']), 'enum'],
      ['z.object()', z.object({}), 'object'],
      ['z.strictObject()', z.strictObject({}), 'object'],
      ['z.array()', z.array(str), 'array'],
      ['z.tuple()', z.tuple([str]), 'tuple'],
      ['z.union()', z.union([str, num]), 'union'],
      ['z.discriminatedUnion()', variants, 'union'],
      ['z.intersection()', z.intersection(str, str), 'intersection'],
      ['z.lazy()', z.lazy(() => str), 'lazy'],
      ['z.preprocess()', preprocessed, 'pipe'],
      ['.transform()', transformed, 'pipe'],
      ['z.codec()', codec, 'pipe'],
      ['z.transform()', toNumber, 'transform'],
      ['.default()', str.default('x'), 'default'],
      ['.prefault()', str.prefault('x'), 'prefault'],
      ['.catch()', str.catch('x'), 'catch'],
      ['.optional()', str.optional(), 'optional'],
      ['.nullable()', str.nullable(), 'nullable'],
      ['z.never()', z.never(), 'never'],
      ['z.any()', z.any(), 'any'],
      ['z.unknown()', z.unknown(), 'unknown'],
      ['z.record()', z.record(str, num), 'record'],
    ])('schemaKind(%s) → %s', (_label, schema, kind) => {
      expect(schemaKind(schema)).toBe(kind);
    });

    it.each<[string, z.core.$ZodType]>([
      ['z.preprocess()', preprocessed],
      ['.transform()', transformed],
      ['.pipe()', piped],
      ['z.codec()', codec],
    ])('isPipe(%s) → true', (_label, schema) => {
      expect(isPipe(schema)).toBe(true);
    });

    it('isCodec(z.codec()) → true; isTransform(z.transform()) and the input of z.preprocess() → true', () => {
      expect(isCodec(codec)).toBe(true);
      expect(isTransform(toNumber)).toBe(true);
      expect(isTransform(preprocessed.in)).toBe(true);
    });

    it('lazyGetter(z.lazy(() => s)) gives the getter', () => {
      expect(lazyGetter(z.lazy(() => str))?.()).toBe(str);
    });

    it('objectShape(z.object({ a })) → { a }', () => {
      expect(objectShape(z.object({ a: str }))).toEqual({ a: str });
      expect(objectShape(z.strictObject({ a: str }).superRefine(() => undefined))).toEqual({ a: str });
    });

    it.each<[string, z.core.$ZodType, string]>([
      ['z.strictObject()', z.strictObject({}), 'never'],
      ['z.looseObject()', z.looseObject({}), 'unknown'],
      ['.loose()', z.object({}).loose(), 'unknown'],
      ['.catchall(z.number())', z.object({}).catchall(num), 'number'],
    ])('objectCatchall(%s) is %s', (_label, schema, kind) => {
      const catchall = objectCatchall(schema);
      expect(catchall && schemaKind(catchall)).toBe(kind);
    });

    it.each<[string, z.core.$ZodType]>([
      ['z.looseObject()', z.looseObject({})],
      ['.loose()', z.object({}).loose()],
      ['.catchall(z.string())', z.object({}).catchall(str)],
    ])('isLooseObject(%s) → true', (_label, schema) => {
      expect(isLooseObject(schema)).toBe(true);
    });

    it.each<[string, z.core.$ZodType, z.core.$ZodType]>([
      ['.transform()', transformed, transformed.out],
      ['z.preprocess()', preprocessed, num],
      ['.pipe()', piped, piped.out],
      ['z.codec()', codec, codec.out],
    ])('pipeOutput(%s) → its output side', (_label, schema, output) => {
      expect(pipeOutput(schema)).toBe(output);
    });

    it.each<[string, z.core.$ZodType, string[]]>([
      ['z.array()', z.array(str), ['element']],
      ['.optional()', str.optional(), ['innerType']],
      ['z.record()', z.record(str, str), ['keyType', 'valueType']],
      ['z.intersection()', z.intersection(str, str), ['left', 'right']],
      ['.pipe()', piped, ['in']],
      ['z.tuple() with rest', z.tuple([str], str), ['rest', 'items']],
      ['z.union()', z.union([str, num]), ['options']],
      ['z.object()', z.object({ a: str, b: num }), ['shape']],
      ['.catchall(z.string())', z.object({ a: num }).catchall(str), ['catchall']],
    ])('childChanges(%s) lists the changed children: %j', (_label, schema, keys) => {
      expect(Object.keys(childChanges(schema, stringToNumber))).toEqual(keys);
    });

    it('rebuildWith applies new children', () => {
      const rebuilt = rebuildWith(z.object({ a: str }), {
        children: childChanges(z.object({ a: str }), stringToNumber),
      });
      expect(rebuilt.safeParse({ a: 1 }).success).toBe(true);
      expect(rebuilt.safeParse({ a: 'x' }).success).toBe(false);
    });

    it('rebuildWith: catchall z.never() rejects unknown keys, null strips them', () => {
      const strict = rebuildWith(z.object({ a: str }), { catchall: z.never() });
      expect(strict.safeParse({ a: 'x', b: 1 }).error?.issues[0]?.code).toBe('unrecognized_keys');
      const stripping = rebuildWith(z.strictObject({ a: str }), { catchall: null });
      expect(stripping.parse({ a: 'x', b: 1 })).toEqual({ a: 'x' });
    });

    it('rebuildWith: new checks replace the old ones, and the metadata is kept (copied, not through a clone parent)', () => {
      const rebuilt = rebuildWith(z.string().min(3).meta({ description: 'D' }), { checks: [] });
      expect(rebuilt.parse('a')).toBe('a');
      expect(z.toJSONSchema(rebuilt)).toEqual({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'string',
        description: 'D',
      });
    });

    it('rebuildWith keeps metadata inherited from clone parents (.describe() then .meta())', () => {
      const schema = z.object({ a: str }).describe('D').meta({ title: 'T' });
      expect(z.globalRegistry.get(rebuildWith(schema, { catchall: z.never() }))).toEqual({
        description: 'D',
        title: 'T',
      });
    });

    it.each<[string, boolean, Record<string, unknown>, Record<string, unknown>]>([
      [
        'with keepId: the id too (a named $ref to the copy)',
        true,
        { id: 'ZodInternals_KeepId', description: 'D' },
        { $ref: '#/$defs/ZodInternals_KeepId' },
      ],
      [
        'without keepId: all but the id (inlined)',
        false,
        { description: 'D' },
        {
          type: 'object',
          properties: { a: { type: 'string' } },
          required: ['a'],
          additionalProperties: false,
          description: 'D',
        },
      ],
    ])('rebuildWith copies meta({ id }) %s', (_label, keepId, meta, property) => {
      const schema = z.object({ a: str }).meta({ id: 'ZodInternals_KeepId', description: 'D' });
      const copy = rebuildWith(schema, { catchall: z.never(), keepId });
      expect(z.globalRegistry.get(copy)).toEqual(meta);
      // A copy, not a clone with a parent: zod would write the parent as a `$ref` beside the copy's own keys.
      const json = z.toJSONSchema(z.object({ x: copy }), { io: 'input' }) as { properties: Record<string, unknown> };
      expect(json.properties.x).toEqual(property);
    });

    it('unionIssueDiscriminator / unionIssueOptions of a discriminated union → the key and its values', () => {
      const issue = unionIssue(variants, { type: 'c' });
      expect(unionIssueDiscriminator(issue)).toBe('type');
      expect(unionIssueOptions(issue)).toEqual(['a', 'b']);
    });

    it.each<[string, unknown]>([
      ['undefined', undefined],
      ['null', null],
    ])('messageSaysNothingReceived(default message for %s) → true', (_label, input) => {
      expect(messageSaysNothingReceived(firstMessage(str, input))).toBe(true);
    });
  });

  describe('rejects', () => {
    it.each<[string, unknown]>([
      ['null', null],
      ['undefined', undefined],
      ['a string', 'x'],
      ['a plain object', {}],
      ['a function', () => str],
    ])('isZodSchema(%s) → false', (_label, value) => {
      expect(isZodSchema(value)).toBe(false);
    });

    it.each<[string, unknown, boolean]>([
      ['z.string()', str, true],
      ['`_zod` only', { _zod: {} }, false],
      ['`_zod` with a non-function safeParse', { _zod: {}, safeParse: 1 }, false],
      ['null', null, false],
    ])('isClassicZodSchema(%s) → %s', (_label, value, expected) => {
      expect(isClassicZodSchema(value)).toBe(expected);
    });

    it.each<[string, z.core.$ZodType]>([
      ['z.string()', str],
      ['z.transform()', toNumber],
    ])('isPipe(%s) → false', (_label, schema) => {
      expect(isPipe(schema)).toBe(false);
    });

    it.each<[string, z.core.$ZodType, boolean, boolean]>([
      ['z.preprocess()', preprocessed, false, false],
      ['.transform()', transformed, false, false],
      ['z.string()', str, false, false],
    ])('%s: isCodec → %s, isTransform → %s', (_label, schema, codecExpected, transformExpected) => {
      expect(isCodec(schema)).toBe(codecExpected);
      expect(isTransform(schema)).toBe(transformExpected);
    });

    it.each<[string, z.core.$ZodType]>([
      ['z.string()', str],
      ['z.number()', num],
      ['z.int() (a number format)', z.int()],
    ])('lazyGetter and objectCatchall of %s → undefined', (_label, schema) => {
      expect(lazyGetter(schema)).toBeUndefined();
      expect(objectCatchall(schema)).toBeUndefined();
    });

    it.each<[string, z.core.$ZodType | undefined]>([
      ['z.string()', str],
      ['z.record()', z.record(str, str)],
      ['undefined', undefined],
    ])('objectShape(%s) → undefined', (_label, schema) => {
      expect(objectShape(schema)).toBeUndefined();
    });

    it.each<[string, z.core.$ZodType]>([
      ['z.object()', z.object({})],
      ['z.strictObject()', z.strictObject({})],
      ['z.string()', str],
    ])('isLooseObject(%s) → false', (_label, schema) => {
      expect(isLooseObject(schema)).toBe(false);
    });

    it.each<[string, z.core.$ZodType]>([
      ['z.string()', str],
      ['z.transform()', toNumber],
      ['.optional()', str.optional()],
    ])('pipeOutput(%s) → undefined', (_label, schema) => {
      expect(pipeOutput(schema)).toBeUndefined();
    });

    it.each<[string, z.core.$ZodType]>([
      ['z.strictObject() (never)', z.strictObject({ a: str })],
      ['z.looseObject() (unknown)', z.looseObject({ a: str })],
    ])('childChanges(%s) leaves a policy catchall alone', (_label, schema) => {
      expect(childChanges(schema, (child) => (schemaKind(child) === 'string' ? child : num))).toEqual({});
    });

    it('unionIssueDiscriminator / unionIssueOptions of a plain union → undefined', () => {
      const issue = unionIssue(z.union([str, num]), true);
      expect(unionIssueDiscriminator(issue)).toBeUndefined();
      expect(unionIssueOptions(issue)).toBeUndefined();
    });

    it.each<[string, string]>([
      ['a wrong type', firstMessage(str, 5)],
      ['a custom message', 'REQUIRED'],
      ['"received null" in the middle', 'received null, but more'],
    ])('messageSaysNothingReceived(%s) → false', (_label, message) => {
      expect(messageSaysNothingReceived(message)).toBe(false);
    });
  });

  describe('edge cases', () => {
    it('childChanges with an unchanging adapt → {}; rebuildWith with nothing to change → the same schema', () => {
      const object = z.object({ a: str, b: z.array(num) });
      expect(childChanges(object, (child) => child)).toEqual({});
      expect(rebuildWith(object, { children: {} })).toBe(object);
      expect(rebuildWith(str, {})).toBe(str);
    });

    it('zod keeps a z.lazy whose getter threw as resolved (why resetLazy exists); resetLazy makes it retry', () => {
      let fail = true;
      const lazy = z.lazy(() => {
        if (fail) throw new Error('boom');
        return str;
      });
      expect(() => lazy.parse('a')).toThrow('boom');
      fail = false;
      expect(() => lazy.parse('a')).toThrow(TypeError);
      resetLazy(lazy);
      expect(lazy.parse('a')).toBe('a');
      expect(lazy.parse('b')).toBe('b');
    });

    it('a codec is a pipe whose input is not a transform', () => {
      expect(isPipe(codec) && isTransform(codec.in)).toBe(false);
      expect(codec.out).toBeInstanceOf(z.ZodNumber);
    });
  });

  describe('zod version', () => {
    const peerRange = readJson('../../package.json').peerDependencies?.zod ?? '';
    const installed = readJson('../../node_modules/zod/package.json').version ?? '';

    it('the installed zod satisfies the peer range in package.json', () => {
      expect(peerRange).toMatch(/^\^4\./);
      expect({ installed, satisfies: satisfies(installed, peerRange) }).toEqual({ installed, satisfies: true });
    });

    it.each<[string, string, boolean]>([
      ['4.6.6', '^4.6.6', true],
      ['4.6.7', '^4.6.6', true],
      ['4.10.0', '^4.6.6', true],
      ['4.6.5', '^4.6.6', false],
      ['4.5.9', '^4.6.6', false],
      ['5.0.0', '^4.6.6', false],
      ['3.25.0', '^4.6.6', false],
      ['5.1.0', '^4.6.6 || ^5.1.0', true],
    ])('satisfies(%s, %s) → %s', (version, range, expected) => {
      expect(satisfies(version, range)).toBe(expected);
    });

    it.each(['>=4.6.6', '~4.6.6', '4.x', 'not-a-version'])('satisfies refuses a range it cannot read: %s', (range) => {
      expect(() => satisfies('4.6.7', range)).toThrow(/unsupported range|not a version/);
    });
  });
});

describe('afterKeysParsed', () => {
  /** A strict object with a check (so zod reads `parse` on each run), its parse hooked to record and rename issues. */
  function hooked(seen: string[][]): z.ZodType {
    const schema = z.strictObject({ a: z.string().max(1), b: z.array(z.number()).max(1) }).overwrite((value) => value);
    afterKeysParsed(schema, (issues: RawIssue[]) => {
      seen.push(issues.map((issue) => String(issue.path?.join('.'))));
      for (const issue of issues) issue.message = 'HOOKED';
    });
    return schema;
  }

  describe('accepts', () => {
    it('sees the issues of the keys before messages are filled in, and may set them', () => {
      const seen: string[][] = [];
      const result = hooked(seen).safeParse({ a: 'xx', b: [1] });
      expect(result.error?.issues.map((issue) => [issue.path, issue.message])).toEqual([[['a'], 'HOOKED']]);
      expect(seen).toEqual([['a']]);
    });

    it('runs on every parse: zod puts another parse in place after the first one (its memoizer), which is hooked too', () => {
      const seen: string[][] = [];
      const schema = hooked(seen);
      for (let run = 0; run < 3; run += 1) {
        expect(schema.safeParse({ a: 'xx', b: [1] }, { reportInput: true }).error?.issues[0]?.message).toBe('HOOKED');
      }
      expect(seen).toHaveLength(3);
    });

    it('runs before the checks: a refinement after it sees what the hook did', () => {
      const schema = z.strictObject({ a: z.array(z.number()).max(1) }).superRefine(
        (_value, ctx) => {
          ctx.addIssue({ code: 'custom', message: 'AFTER', path: ['a'] });
        },
        { when: () => true },
      );
      // zod raises an array over its max with `continue: false`, which skips every later check…
      expect(schema.safeParse({ a: [1, 2] }).error?.issues.map((issue) => issue.message)).toHaveLength(1);
      afterKeysParsed(schema, (issues) => {
        for (const issue of issues) delete issue.continue;
      });
      // …unless the hook lets them run.
      expect(schema.safeParse({ a: [1, 2] }).error?.issues.map((issue) => issue.message)).toEqual([
        'Too big: expected array to have <=1 items',
        'AFTER',
      ]);
    });

    it('async parses are hooked too', async () => {
      const seen: string[][] = [];
      const result = await hooked(seen).safeParseAsync({ a: 'xx', b: [1] });
      expect(result.error?.issues[0]?.message).toBe('HOOKED');
      expect(seen).toEqual([['a']]);
    });
  });

  describe('edge cases', () => {
    it('a parse that settles later (an async refinement in a key) is hooked when it settles', async () => {
      const schema = z.object({ a: z.string().refine(async () => Promise.resolve(false), 'NO') }).overwrite((v) => v);
      const seen: number[] = [];
      afterKeysParsed(schema, (issues) => {
        seen.push(issues.length);
        for (const issue of issues) issue.message = 'HOOKED';
      });
      const result = await schema.safeParseAsync({ a: 'x' });
      expect(result.error?.issues.map((issue) => issue.message)).toEqual(['HOOKED']);
      expect(seen).toEqual([1]);
    });

    it('a copy made after it (.meta()) parses without the hook', () => {
      const seen: string[][] = [];
      const copy = hooked(seen).meta({ description: 'D' });
      expect(copy.safeParse({ a: 'xx', b: [1] }).error?.issues[0]?.message).not.toBe('HOOKED');
      expect(seen).toEqual([]);
    });
  });
});

describe('guardedSizeChecks and withGuardedSizes', () => {
  const fake = { length: { toString: null } };

  describe('accepts', () => {
    it.each<[string, z.ZodType, unknown]>([
      ['a string max', z.string().max(3), 'abcd'],
      ['an array min', z.array(z.string()).min(2), ['a']],
      ['a set max', z.set(z.string()).max(1), new Set(['a', 'b'])],
      ['a string length', z.string().length(2), 'abc'],
    ])('a guarded %s still checks real values', (_label, schema, value) => {
      const checks = guardedSizeChecks(schema);
      expect(checks).toHaveLength(1);
      expect(rebuildWith(schema, { checks }).safeParse(value).success).toBe(false);
    });

    it('withGuardedSizes reaches checks at any depth (union options, objects, arrays, pipes)', () => {
      const schema = z.object({
        a: z.union([z.string().max(1), z.number()]),
        b: z.array(z.string().min(2)),
        c: z.string().pipe(z.string().max(1)),
      });
      const guarded = withGuardedSizes(schema);
      expect(guarded).not.toBe(schema);
      expect(() => schema.safeParse({ a: fake, b: [fake], c: 'x' })).toThrow(TypeError);
      expect(guarded.safeParse({ a: fake, b: [fake], c: 'x' }).error?.issues.map((issue) => issue.code)).toEqual([
        'invalid_union',
        'invalid_type',
      ]);
      expect(guarded.safeParse({ a: 'xx', b: ['a'], c: 'xx' }).error?.issues.map((issue) => issue.code)).toEqual([
        'too_big',
        'too_small',
        'too_big',
      ]);
    });
  });

  describe('rejects', () => {
    /** The codes of parsing `value` with `schema`'s size checks guarded. */
    const guardedCodes = (schema: z.ZodType, value: unknown): string[] | undefined =>
      rebuildWith(schema, { checks: guardedSizeChecks(schema) })
        .safeParse(value)
        .error?.issues.map((issue) => issue.code);

    it.each<[string, z.ZodType, unknown, string[]]>([
      ['a string max on an array', z.string().max(1), ['a', 'b'], ['invalid_type']],
      ['a string min on an array', z.string().min(2), ['a'], ['invalid_type']],
      ['an array min on a string', z.array(z.string()).min(2), 'a', ['invalid_type']],
      [
        'a set max on a Map',
        z.set(z.string()).max(1),
        new Map([
          ['a', 1],
          ['b', 2],
        ]),
        ['invalid_type'],
      ],
      ['a file max on a Set', z.file().max(1), new Set([1, 2]), ['invalid_type']],
      ['a file max on a big file', z.file().max(1), new File(['abc'], 'a.txt'), ['too_big']],
    ])('a guarded %s: only the check of its own kind runs (decorators N4)', (_label, schema, value, codes) => {
      expect(guardedCodes(schema, value)).toEqual(codes);
    });

    it.each<[string, z.ZodType, unknown, string[] | undefined]>([
      ['a length check on a string', z.custom<string>().check(z.maxLength(1)), 'ab', ['too_big']],
      ['a length check on an array', z.custom<string[]>().check(z.maxLength(1)), [1, 2], ['too_big']],
      ['a length check on a fake length', z.custom<string>().check(z.maxLength(1)), fake, undefined],
      [
        'a size check on a Map',
        z.custom<Map<string, number>>().check(z.maxSize(1)),
        new Map([
          ['a', 1],
          ['b', 2],
        ]),
        ['too_big'],
      ],
      ['a size check on a Set', z.custom<Set<number>>().check(z.maxSize(1)), new Set([1, 2]), ['too_big']],
      ['a size check on a file', z.custom<File>().check(z.maxSize(1)), new File(['ab'], 'a'), ['too_big']],
      ['a size check on a fake size', z.custom<Set<number>>().check(z.maxSize(1)), { size: 5 }, undefined],
    ])(
      'on a schema of another kind, %s: any real string or array / set, map or file',
      (_label, schema, value, codes) => {
        expect(guardedCodes(schema, value)).toEqual(codes);
      },
    );

    it('a fake length on a string max throws without the guard (why it exists)', () => {
      expect(() => z.string().max(3).safeParse(fake)).toThrow(TypeError);
      const guarded = rebuildWith(z.string().max(3), { checks: guardedSizeChecks(z.string().max(3)) });
      expect(guarded.safeParse(fake).error?.issues.map((issue) => issue.code)).toEqual(['invalid_type']);
    });
  });

  describe('edge cases', () => {
    it.each<[string, z.core.$ZodType]>([
      ['no checks', z.string()],
      ['checks that are no length or size check', z.number().max(3)],
      ['an already guarded check', rebuildWith(z.string().max(1), { checks: guardedSizeChecks(z.string().max(1)) })],
    ])('guardedSizeChecks of %s → undefined', (_label, schema) => {
      expect(guardedSizeChecks(schema)).toBeUndefined();
    });

    it('replaces a length check with its own when: an always-true when would measure a fake length', () => {
      const custom = z.string().check(z.maxLength(3, { when: () => true } as never));
      const guarded = rebuildWith(custom, { checks: guardedSizeChecks(custom) });
      expect(guarded.safeParse(fake).error?.issues.map((issue) => issue.code)).toEqual(['invalid_type']);
    });

    it('withGuardedSizes keeps a schema with nothing to guard, and does not loop on a recursive object', () => {
      const plain = z.object({ a: z.number() });
      expect(withGuardedSizes(plain)).toBe(plain);
      const Node = z.object({
        name: z.string().max(2),
        get next(): z.ZodOptional<typeof Node> {
          return Node.optional();
        },
      });
      const guarded = withGuardedSizes(Node);
      expect(guarded.safeParse({ name: 'a', next: { name: 'b' } }).success).toBe(true);
      expect(guarded.safeParse({ name: fake }).error?.issues.map((issue) => issue.code)).toEqual(['invalid_type']);
    });

    it('withGuardedSizes keeps the id of a schema it copies', () => {
      const schema = z.object({ a: z.string().max(1) }).meta({ id: 'ZodInternals_Guarded' });
      expect(z.globalRegistry.get(withGuardedSizes(schema))).toEqual({ id: 'ZodInternals_Guarded' });
    });
  });
});

describe('docOnly', () => {
  it('a check that only documents: it never runs, and JSON Schema still shows it', () => {
    const schema = z.number().check(docOnly(z.multipleOf(3)));
    expect(schema.safeParse(4).success).toBe(true);
    expect(z.toJSONSchema(schema)).toMatchObject({ type: 'number', multipleOf: 3 });
  });
});

describe('literalValues and regexesOf', () => {
  it.each<[string, z.core.$ZodType, unknown[]]>([
    ['a literal', z.literal('a'), ['a']],
    ['a literal of several values', z.literal(['a', 1]), ['a', 1]],
    ['an enum', z.enum(['x', 'y']), ['x', 'y']],
    ['a string', z.string(), []],
  ])('literalValues(%s)', (_label, schema, values) => {
    expect(literalValues(schema)).toEqual(values);
  });

  it.each<[string, z.core.$ZodType, unknown[]]>([
    ['a plain string', z.string(), []],
    ['a number', z.number(), []],
    ['a .regex() check', z.string().regex(/^a+$/i), [/^a+$/i]],
    ['two checks, in order', z.string().regex(/a/).startsWith('b'), [/a/, /^b.*/]],
    ['a format schema (its own pattern first)', z.uuid().regex(/x/), [z.uuid()._zod.def.pattern, /x/]],
  ])('regexesOf(%s)', (_label, schema, regexes) => {
    expect(regexesOf(schema)).toEqual(regexes);
  });
});
