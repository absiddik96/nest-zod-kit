import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import {
  ArrayOf,
  customField,
  Default,
  Doc,
  Dto,
  Field,
  Int,
  Nullable,
  Optional,
  QueryBool,
  QueryInt,
  schemaOf,
  Str,
  z,
} from '../../src/core/index.js';
import { fieldDecorator } from '../../src/core/field.js';
import { ownField } from '../../src/core/metadata.js';
import { fail, jsonSchema, ok, respond, uniqueName } from './helpers.js';

/** A class with one `@Str` field `a`, whose presence keys are then set by hand (as no decorator can). */
function withPresence(
  keys: Partial<Record<'optional' | 'nullable' | 'requiredIf' | 'default', boolean>>,
): abstract new () => unknown {
  class Combined {
    @Str({ max: 5 }) a!: string;
  }
  Dto(uniqueName('FieldSchema_Combined'))(Combined);
  const field = ownField(Combined, 'a');
  if (keys.optional) field.optional = true;
  if (keys.nullable) field.nullable = true;
  if (keys.default) field.default = { value: 'x' };
  if (keys.requiredIf) field.requiredIf = () => true;
  return Combined;
}

class FieldSchema_Point {
  constructor(readonly x: number) {}
}

const point = new FieldSchema_Point(1);

/** A default object without a prototype (`Object.create(null)`), kept as it is by its field. */
const bare = Object.assign(Object.create(null) as Record<string, number[]>, { n: [1] });

@Dto('FieldSchema_Defaults')
class FieldSchema_Defaults {
  @Default({ tags: ['a'] }) @Field(z.object({ tags: z.array(z.string()) })) settings!: { tags: string[] };
  @Default(['x']) @ArrayOf(Str({ max: 5 }), { max: 5 }) list!: string[];
  @Default(new Date('2025-01-01T00:00:00.000Z')) @Field(z.date()) since!: Date;
  @Default(point) @Field(z.instanceof(FieldSchema_Point)) origin!: FieldSchema_Point;
  @Default(3) @Int() count!: number;
  @Default(bare) @Field(z.custom<Record<string, number[]>>((value) => typeof value === 'object')) bare!: Record<
    string,
    number[]
  >;
}

@Dto('FieldSchema_Presence')
class FieldSchema_Presence {
  @Str({ max: 5 }) name!: string;
  @Optional() @Str({ max: 5 }) note?: string | null;
  @Nullable() @Str({ max: 5 }) nick!: string | null;
  @Default('d') @Str({ max: 5 }) status!: string;
}

@Dto('FieldSchema_ExampleOnly')
class FieldSchema_ExampleOnly {
  @Doc({ example: 'Ann' }) @Str({ max: 5 }) name!: string;
}

@Dto('FieldSchema_Query')
class FieldSchema_Query {
  @Default(2) @QueryInt({ min: 1 }) page!: number;
  @Default(true) @QueryBool() active!: boolean;
}

@Dto('FieldSchema_OpenAny')
class FieldSchema_OpenAny {
  @Field(z.any()) payload!: unknown;
}
@Dto('FieldSchema_OpenRecord')
class FieldSchema_OpenRecord {
  @Field(z.object({ meta: z.record(z.string(), z.string()) })) data!: { meta: Record<string, string> };
}
@Dto('FieldSchema_OpenCustom')
class FieldSchema_OpenCustom {
  @customField(z.looseObject({ a: z.string() })) loose!: { a: string };
}
@Dto('FieldSchema_OpenItems')
class FieldSchema_OpenItems {
  @ArrayOf(z.unknown(), { max: 5 }) items!: unknown[];
}
@Dto('FieldSchema_RawObjects')
class FieldSchema_RawObjects {
  @Field(z.object({ a: z.string().min(3), inner: z.object({ b: z.number() }) })) obj!: {
    a: string;
    inner: { b: number };
  };
  @customField(z.object({ c: z.string() })) custom!: { c: string };
  @ArrayOf(z.object({ d: z.number() }), { max: 3 }) list!: { d: number }[];
}

describe('buildField', () => {
  describe('accepts', () => {
    it('applies each default to a missing field', () => {
      expect(ok(FieldSchema_Defaults, {})).toEqual({
        settings: { tags: ['a'] },
        list: ['x'],
        since: new Date('2025-01-01T00:00:00.000Z'),
        origin: point,
        count: 3,
        bare: { n: [1] },
      });
    });

    it.each<[string, (data: FieldSchema_Defaults) => void]>([
      ['an object default', (data) => data.settings.tags.push('changed')],
      ['an array default', (data) => data.list.push('changed')],
      ['a date default', (data) => data.since.setFullYear(2000)],
      ['a default object without a prototype', (data) => data.bare.n?.push(2)],
    ])('%s is a fresh copy per parse: changing one does not change the next', (_label, change) => {
      change(ok(FieldSchema_Defaults, {}));
      const { origin: _origin, ...copied } = ok(FieldSchema_Defaults, {});
      expect(copied).toStrictEqual({
        settings: { tags: ['a'] },
        list: ['x'],
        since: new Date('2025-01-01T00:00:00.000Z'),
        count: 3,
        bare: { n: [1] },
      });
      expect(bare).toStrictEqual(Object.assign(Object.create(null) as object, { n: [1] }));
    });

    it('a default object without a prototype is copied, not handed out itself', () => {
      expect(ok(FieldSchema_Defaults, {}).bare).not.toBe(bare);
    });

    it('a default of a class instance is not copied (its prototype stays)', () => {
      expect(ok(FieldSchema_Defaults, {}).origin).toBe(point);
    });

    it('a default is checked past a preprocess or a codec', () => {
      expect(ok(FieldSchema_Query, {})).toEqual({ page: 2, active: true });
      expect(ok(FieldSchema_Query, { page: '4', active: 'false' })).toEqual({ page: 4, active: false });
    });

    it.each<[string, z.ZodType, unknown, unknown]>([
      ['a codec in an array item', z.array(z.stringbool()), [true], [true]],
      ['a codec in a union option', z.union([z.stringbool(), z.null()]), false, false],
      ['a preprocess in an object', z.object({ n: z.preprocess(Number, z.number().min(1)) }), { n: 2 }, { n: 2 }],
      [
        'the input side of .transform().pipe() in an object',
        z.object({ n: z.string().transform(Number).pipe(z.number()) }),
        { n: 5 },
        { n: 5 },
      ],
      [
        'a QueryInt-like array item',
        z.array(z.preprocess((v) => (v === '' ? null : v), z.number().nullable())),
        [null],
        [null],
      ],
      ['a bare .transform(): nothing checks it, so it is kept', z.string().transform((v) => v.length), 7, 7],
      [
        'a bare .transform() in an object: that key is unchecked',
        z.object({ n: z.string().transform(Number) }),
        { n: 5 },
        { n: 5 },
      ],
      ['normalization still applies at depth', z.array(z.string().trim().toLowerCase()), [' A '], ['a']],
    ])('a default is checked past every conversion, at any depth (%s)', (_label, schema, value, expected) => {
      class FieldSchema_DeepDefault {
        @Field(schema) a!: unknown;
      }
      Dto(uniqueName('FieldSchema_DeepDefault'))(FieldSchema_DeepDefault);
      ownField(FieldSchema_DeepDefault, 'a').default = { value };
      expect(ok(FieldSchema_DeepDefault, {})).toEqual({ a: expected });
    });

    it('a @Doc with only an example documents only the example', () => {
      expect(jsonSchema(FieldSchema_ExampleOnly, 'FieldSchema_ExampleOnly').properties?.name).toEqual({
        type: 'string',
        minLength: 1,
        maxLength: 5,
        example: 'Ann',
      });
    });

    it('raw zod objects reject nothing they declare (request)', () => {
      const input = { obj: { a: 'abc', inner: { b: 1 } }, custom: { c: 'x' }, list: [{ d: 1 }] };
      expect(ok(FieldSchema_RawObjects, input)).toEqual(input);
    });

    describe('response mode', () => {
      it('an optional field may be missing or null, a nullable one null', () => {
        expect(respond(FieldSchema_Presence, { name: 'a', nick: null, status: 's' })).toEqual({
          name: 'a',
          nick: null,
          status: 's',
        });
        expect(respond(FieldSchema_Presence, { name: 'a', note: null, nick: 'n', status: 's' })).toEqual({
          name: 'a',
          note: null,
          nick: 'n',
          status: 's',
        });
      });

      it('raw zod objects strip unknown keys', () => {
        expect(
          respond(FieldSchema_RawObjects, {
            obj: { a: 'abc', inner: { b: 1, secret: 1 }, extra: 1 },
            custom: { c: 'x', secret: 2 },
            list: [{ d: 1, secret: 3 }],
          }),
        ).toEqual({ obj: { a: 'abc', inner: { b: 1 } }, custom: { c: 'x' }, list: [{ d: 1 }] });
      });

      it('raw zod objects run their checks (the response schema is the one written)', () => {
        const response = schemaOf(FieldSchema_RawObjects, 'response');
        const result = response.safeParse({ obj: { a: 'x', inner: { b: 1 } }, custom: { c: 'x' }, list: [{ d: 1 }] });
        expect(result.success ? [] : result.error.issues.map((issue) => [issue.code, issue.path])).toEqual([
          ['too_small', ['obj', 'a']],
        ]);
      });
    });
  });

  describe('rejects', () => {
    it.each<[string, object, object[]]>([
      ['in @Field', { obj: { a: 'abc', inner: { b: 1 }, x: 1 } }, [{ field: 'obj.x', code: 'UNKNOWN_FIELD' }]],
      [
        'nested in @Field',
        { obj: { a: 'abc', inner: { b: 1, y: 1 } } },
        [{ field: 'obj.inner.y', code: 'UNKNOWN_FIELD' }],
      ],
      ['in customField', { custom: { c: 'x', z: 1 } }, [{ field: 'custom.z', code: 'UNKNOWN_FIELD' }]],
      ['in @ArrayOf(zod)', { list: [{ d: 1, w: 1 }] }, [{ field: 'list.0.w', code: 'UNKNOWN_FIELD' }]],
    ])('an unknown key of a raw zod object %s (request)', (_label, change, expected) => {
      const valid = { obj: { a: 'abc', inner: { b: 1 } }, custom: { c: 'x' }, list: [] };
      expect(fail(FieldSchema_RawObjects, { ...valid, ...change })).toEqual(expected);
    });

    it('response mode: a missing @Default field is not filled in', () => {
      const result = schemaOf(FieldSchema_Presence, 'response').safeParse({ name: 'a', nick: null });
      expect(result.error?.issues.map((issue) => issue.path)).toEqual([['status']]);
    });

    it.each<[string, abstract new () => unknown, string]>([
      [
        '@Field(z.any())',
        FieldSchema_OpenAny,
        "'FieldSchema_OpenAny.payload': a response cannot hold z.any(): it allows anything.",
      ],
      [
        'a z.record inside @Field',
        FieldSchema_OpenRecord,
        "'FieldSchema_OpenRecord.data': a response cannot hold z.record()",
      ],
      [
        'customField(z.looseObject())',
        FieldSchema_OpenCustom,
        "'FieldSchema_OpenCustom.loose': a response cannot hold an object with catchall",
      ],
      [
        '@ArrayOf(z.unknown())',
        FieldSchema_OpenItems,
        "'FieldSchema_OpenItems.items': a response cannot hold z.unknown()",
      ],
    ])('response mode throws at schema build for an open-ended %s', (_label, cls, message) => {
      expect(() => schemaOf(cls, 'response')).toThrow(`nest-zod-kit: ${message}`);
      // The request schema is fine: open-ended input is still checked against what it declares.
      expect(() => schemaOf(cls)).not.toThrow();
    });
  });

  describe('edge cases', () => {
    it.each<[string, Parameters<typeof withPresence>[0], string]>([
      ['Optional + Nullable', { optional: true, nullable: true }, 'Optional and @Nullable'],
      ['Optional + Default', { optional: true, default: true }, 'Optional and @Default'],
      ['Nullable + RequiredIf', { nullable: true, requiredIf: true }, 'Nullable and @RequiredIf'],
      ['Default + RequiredIf', { default: true, requiredIf: true }, 'Default and @RequiredIf'],
      [
        'three at once (listed in a fixed order)',
        { optional: true, default: true, requiredIf: true },
        'Optional and @Default and @RequiredIf',
      ],
    ])('metadata combining %s (no decorator allows it) throws at schema build', (_label, keys, names) => {
      const cls = withPresence(keys);
      expect(() => schemaOf(cls)).toThrow(`nest-zod-kit: '${cls.name}.a' combines @${names}. Use one.`);
      // Nothing half-built is cached: it throws again.
      expect(() => schemaOf(cls, 'response')).toThrow('combines');
    });

    it('two presence decorators on one field throw when the class is decorated', () => {
      expect(() => {
        class Both {
          // @ts-expect-error @Default takes no optional key: the types reject it before the runtime check
          @Optional() @Default('x') @Str({ max: 5 }) a?: string | null;
        }
        return Both;
      }).toThrow("nest-zod-kit: 'Both.a' combines @Optional and @Default. Use one.");
    });

    it('an error from a type builder that is not a declaration mistake passes through unchanged', () => {
      const broken = new Error('broken builder');
      class FieldSchema_Broken {
        @fieldDecorator('Broken', () => {
          throw broken;
        })
        a!: unknown;
      }
      Dto(uniqueName('FieldSchema_Broken'))(FieldSchema_Broken);
      expect(() => schemaOf(FieldSchema_Broken)).toThrow(broken);
    });

    it.each<[string, unknown, z.ZodType, string]>([
      ['a string', 'toolong', z.string().max(3), '@Default("toolong"), which the field rejects (TOO_LONG)'],
      ['a bigint', 5n, z.bigint().max(1n), '@Default(5n), which the field rejects (TOO_BIG)'],
      ['undefined', undefined, z.string(), '@Default(undefined), which the field rejects (REQUIRED)'],
      [
        'a number past a preprocess',
        0,
        z.preprocess(Number, z.number().min(1)),
        '@Default(0), which the field rejects (TOO_SMALL)',
      ],
      [
        'a string through a pipe (both sides check it)',
        'toolong',
        z.string().pipe(z.string().max(3)),
        '@Default("toolong"), which the field rejects (TOO_LONG)',
      ],
    ])('a default the field rejects (%s) throws, naming the value and the codes', (_label, value, schema, message) => {
      class FieldSchema_BadDefault {
        @Field(schema) a!: unknown;
      }
      Dto(uniqueName('FieldSchema_BadDefault'))(FieldSchema_BadDefault);
      ownField(FieldSchema_BadDefault, 'a').default = { value };
      expect(() => schemaOf(FieldSchema_BadDefault)).toThrow(`'FieldSchema_BadDefault.a' has ${message}.`);
    });

    it.each<[string, unknown, z.ZodType, string]>([
      [
        'a string where an array item is a codec',
        ['x'],
        z.array(z.stringbool()),
        '@Default(["x"]), which the field rejects (INVALID_TYPE)',
      ],
      [
        'a number past a preprocess in an object',
        { n: 0 },
        z.object({ n: z.preprocess(Number, z.number().min(1)) }),
        '@Default({"n":0}), which the field rejects (TOO_SMALL)',
      ],
    ])(
      'a default the field rejects at depth (%s) throws: conversions are left out, checks stay',
      (_label, value, schema, message) => {
        class FieldSchema_DeepBadDefault {
          @Field(schema) a!: unknown;
        }
        Dto(uniqueName('FieldSchema_DeepBadDefault'))(FieldSchema_DeepBadDefault);
        ownField(FieldSchema_DeepBadDefault, 'a').default = { value };
        expect(() => schemaOf(FieldSchema_DeepBadDefault)).toThrow(`'FieldSchema_DeepBadDefault.a' has ${message}.`);
      },
    );

    it('a default above the max of @QueryInt is checked against the number, not the string', () => {
      expect(() => {
        @Dto(uniqueName('FieldSchema_QueryMax'))
        class FieldSchema_QueryMax {
          @Default(5) @QueryInt({ max: 3 }) n!: number;
        }
        return schemaOf(FieldSchema_QueryMax);
      }).toThrow('@Default(5), which the field rejects (TOO_BIG)');
    });
  });
});
