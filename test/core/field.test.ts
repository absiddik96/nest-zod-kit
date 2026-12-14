import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  extend,
  extendedResponse,
  fieldDecorator,
  isCarrier,
  itemInfoOf,
  blankAsNull,
  toSchema,
  SCHEMA,
  VALUE_INFO,
} from '../../src/core/field.js';
import { isZodSchema } from '../../src/core/zod-internals.js';
import {
  ArrayOf,
  customField,
  Dto,
  Field,
  Int,
  Nested,
  oneOf,
  Optional,
  schemaOf,
  Str,
  z,
} from '../../src/core/index.js';
import { decoratorMessages } from '../../src/core/code-messages.js';
import { collectMeta } from '../../src/core/metadata.js';
import { FieldSchemaError } from '../../src/core/raw-schema.js';
import { fail, jsonDocument, ok, uniqueName } from './helpers.js';

const MongoId = () => customField<string>(z.string().regex(/^[a-f\d]{24}$/i, { error: 'FIELD_INVALID_ID' }));

@Dto('Field_Child')
class Field_Child {
  @Str({ max: 3 }) label!: string;
}

@Dto('Field_Text')
class Field_Text {
  @Field(z.literal('text')) type!: 'text';
}

@Dto('Field_Number')
class Field_Number {
  @Field(z.literal('number')) type!: 'number';
  @Int() value!: number;
}

@Dto('Field_All')
class Field_All {
  @Field(z.int().min(1)) count!: number;
  @MongoId() id!: string;
  @Optional() @MongoId() parent?: string | null;
  @ArrayOf(MongoId(), { max: 2 }) refs!: string[];
  @Field(oneOf('type', [Field_Text, Field_Number])) block!: Field_Text | Field_Number;
}

const Code = () => customField<string>(z.string().max(1), { error: 'FIELD_CODE' });

@Dto('Field_Own')
class Field_Own {
  @Field(z.string().max(2), { error: 'FIELD_OWN', message: { en: 'Own' } }) value!: string;
}

@Dto('Field_Codes')
class Field_Codes {
  @Code() a!: string;
  @Code() b!: string;
}

/** `Field` around a decorator: the decorator's own `error` applies unless `Field` gives one. */
@Dto('Field_Wrapped')
class Field_Wrapped {
  @Field(Str({ max: 2, error: 'FIELD_INNER' })) inner!: string;
  @Field(Str({ max: 2, error: 'FIELD_INNER' }), { error: 'FIELD_OUTER' }) outer!: string;
  @Field(Str({ max: 2 })) plain!: string;
}

/** Raw zod objects reject unknown keys in a request, at every level. */
@Dto('Field_Raw')
class Field_Raw {
  @Field(z.object({ a: z.string(), inner: z.object({ b: z.string() }) })) obj!: { a: string; inner: { b: string } };
  @customField<{ c: string }>(z.object({ c: z.string() })) custom!: { c: string };
  @ArrayOf(z.object({ d: z.string() }), { max: 2 }) list!: { d: string }[];
}

/** The `@Dto` name of a class. */
const dtoNameOf = (cls: object): string => collectMeta(cls).name ?? '';

const rawValid = { obj: { a: 'x', inner: { b: 'y' } }, custom: { c: 'z' }, list: [{ d: 'w' }] };

const id = 'a'.repeat(24);
const valid = { count: 1, id, refs: [], block: { type: 'text' } };

describe('Field / customField', () => {
  describe('accepts', () => {
    it.each<[string, object, object]>([
      ['the minimal input', valid, valid],
      ['an optional custom field', { ...valid, parent: id }, { ...valid, parent: id }],
      ['a blank optional custom field', { ...valid, parent: '  ' }, { ...valid, parent: null }],
      ['a custom field as array item', { ...valid, refs: [id, id] }, { ...valid, refs: [id, id] }],
      [
        'the other oneOf variant',
        { ...valid, block: { type: 'number', value: 2 } },
        { ...valid, block: { type: 'number', value: 2 } },
      ],
    ])('%s', (_label, input, expected) => {
      expect(ok(Field_All, input)).toEqual(expected);
    });
  });

  describe('rejects', () => {
    it.each<[string, object, object[]]>([
      ['a zod rule', { ...valid, count: 0 }, [{ field: 'count', code: 'TOO_SMALL', params: { min: 1 } }]],
      ['a code written as the zod message', { ...valid, id: 'x' }, [{ field: 'id', code: 'FIELD_INVALID_ID' }]],
      ['a blank required custom field', { ...valid, id: ' ' }, [{ field: 'id', code: 'REQUIRED' }]],
      ['a custom array item', { ...valid, refs: ['x'] }, [{ field: 'refs.0', code: 'FIELD_INVALID_ID' }]],
      [
        'a oneOf variant field',
        { ...valid, block: { type: 'number', value: 'x' } },
        [{ field: 'block.value', code: 'INVALID_TYPE', params: { expected: 'number' } }],
      ],
      [
        'an unknown oneOf key',
        { ...valid, block: { type: 'text', x: 1 } },
        [{ field: 'block.x', code: 'UNKNOWN_FIELD' }],
      ],
    ])('%s', (_label, input, expected) => {
      expect(fail(Field_All, input)).toEqual(expected);
    });
  });

  describe('edge cases', () => {
    it('`error` replaces the codes of the field, `message` registers its message', () => {
      expect(fail(Field_Own, { value: 'abc' })).toEqual([{ field: 'value', code: 'FIELD_OWN', params: { max: 2 } }]);
      expect(decoratorMessages().get('FIELD_OWN')).toEqual({ en: 'Own' });
    });

    it("customField's options apply to every field that uses it", () => {
      expect(fail(Field_Codes, { a: 'xx', b: 'yy' })).toEqual([
        { field: 'a', code: 'FIELD_CODE', params: { max: 1 } },
        { field: 'b', code: 'FIELD_CODE', params: { max: 1 } },
      ]);
    });

    it('a decorator carries its schema builder under SCHEMA', () => {
      const decorator = Field(z.string());
      expect(isCarrier(decorator)).toBe(true);
      expect(decorator[SCHEMA]('request').safeParse('x').success).toBe(true);
    });

    it.each<[string, object, object[]]>([
      [
        "the decorator's own error",
        { inner: 'abc', outer: 'ab', plain: 'ab' },
        [{ field: 'inner', code: 'FIELD_INNER', params: { max: 2 } }],
      ],
      [
        "Field's error over the decorator's",
        { inner: 'ab', outer: 'abc', plain: 'ab' },
        [{ field: 'outer', code: 'FIELD_OUTER', params: { max: 2 } }],
      ],
      [
        'no error at all',
        { inner: 'ab', outer: 'ab', plain: 'abc' },
        [{ field: 'plain', code: 'TOO_LONG', params: { max: 2 } }],
      ],
    ])('Field(decorator): %s', (_label, input, expected) => {
      expect(fail(Field_Wrapped, input)).toEqual(expected);
    });

    it('Field(decorator) records the error it applies', () => {
      const fields = collectMeta(Field_Wrapped).fields;
      expect([fields.get('inner')?.error, fields.get('outer')?.error, fields.get('plain')?.error]).toEqual([
        'FIELD_INNER',
        'FIELD_OUTER',
        undefined,
      ]);
    });
  });

  describe('raw zod objects (request)', () => {
    it('accepts the declared keys', () => {
      expect(ok(Field_Raw, rawValid)).toEqual(rawValid);
    });

    it.each<[string, object, string]>([
      ['a Field object', { ...rawValid, obj: { a: 'x', inner: { b: 'y' }, x: 1 } }, 'obj.x'],
      ['an object nested in a Field object', { ...rawValid, obj: { a: 'x', inner: { b: 'y', x: 1 } } }, 'obj.inner.x'],
      ['a customField object', { ...rawValid, custom: { c: 'z', x: 1 } }, 'custom.x'],
      ['an ArrayOf zod item', { ...rawValid, list: [{ d: 'w', x: 1 }] }, 'list.0.x'],
    ])('rejects an unknown key in %s', (_label, input, field) => {
      expect(fail(Field_Raw, input)).toEqual([{ field, code: 'UNKNOWN_FIELD' }]);
    });

    it('a response strips unknown keys instead', () => {
      expect(schemaOf(Field_Raw, 'response').parse({ ...rawValid, obj: { ...rawValid.obj, x: 1 } })).toEqual(rawValid);
    });

    it('meta({ id }) on a raw object: the OpenAPI component is the strict object, not a $ref beside additionalProperties', () => {
      const id = uniqueName('Field_RawNamed');
      @Dto(uniqueName('Field_RawHolder'))
      class Field_RawHolder {
        @Field(z.object({ a: z.string() }).meta({ id })) value!: { a: string };
      }
      const document = jsonDocument(Field_RawHolder);
      expect(document.definitions[id]).toEqual({
        type: 'object',
        properties: { a: { type: 'string' } },
        required: ['a'],
        additionalProperties: false,
      });
      // OpenAPI 3.0 writes a lone `$ref` inside `allOf`; nothing sits beside it.
      expect(document.definitions[dtoNameOf(Field_RawHolder)]?.properties?.value).toEqual({
        allOf: [{ $ref: `#/definitions/${id}` }],
      });
    });
  });

  describe('raw recursive zod schemas (request depth limit, the root object counted)', () => {
    /** `levels` arrays nested in each other. */
    const arrays = (levels: number): unknown => {
      let value: unknown = [];
      for (let level = 1; level < levels; level += 1) value = [value];
      return value;
    };
    /** `levels` `{ value, next }` objects. */
    const chain = (levels: number): unknown => {
      let value: Record<string, unknown> = { value: 1 };
      for (let level = 1; level < levels; level += 1) value = { value: 1, next: value };
      return value;
    };
    const tree = (): z.ZodType => {
      const Tree: z.ZodType = z.lazy(() => z.object({ value: z.number(), next: Tree.optional() }));
      return Tree;
    };
    const path = (prefix: string, segment: string, length: number): string =>
      [prefix, ...Array.from({ length }, () => segment)].join('.');

    /** A field decorator applied by hand: its property type check is for decorated properties only. */
    type Apply = (holder: object, key: string) => void;
    const apply = (decorator: object): Apply => decorator as Apply;

    it.each<[string, Apply, unknown, string]>([
      ['@Field(z.json()): 6000 levels of arrays', apply(Field(z.json())), arrays(6000), path('data', '0', 64)],
      ['@Field(z.lazy tree): 2000 levels', apply(Field(tree())), chain(2000), path('data', 'next', 31)],
      ['customField(z.lazy tree): 2000 levels', apply(customField(tree())), chain(2000), path('data', 'next', 31)],
      [
        '@ArrayOf(z.lazy tree): 2000 levels in an item',
        apply(ArrayOf(tree(), { max: 2 })),
        [chain(2000)],
        path('data.0', 'next', 31),
      ],
    ])('%s → TOO_DEEP', (_label, decorator, data, field) => {
      @Dto(uniqueName('Field_Recursive'))
      class Field_Recursive {
        data!: unknown;
      }
      decorator(Field_Recursive.prototype, 'data');
      expect(fail(Field_Recursive, { data })).toEqual([{ field, code: 'TOO_DEEP', params: { max: 32 } }]);
    });

    it('a shallow value passes', () => {
      @Dto(uniqueName('Field_RecursiveOk'))
      class Field_RecursiveOk {
        @Field(z.json()) data!: unknown;
      }
      expect(ok(Field_RecursiveOk, { data: { a: [1, { b: null }] } })).toEqual({ data: { a: [1, { b: null }] } });
    });
  });

  describe('raw zod schemas a response cannot check as written', () => {
    const needs = (what: string): string =>
      `a response cannot use ${what} as written: give the field { response: z.… }, ` +
      "the schema of what a handler returns (for a DTO inside it, schemaOf(Dto, 'response')).";

    it.each<[string, z.ZodType, string]>([
      ['z.lazy(() => z.any())', z.lazy(() => z.any()), needs('z.lazy() (z.json() too)')],
      ['z.json()', z.json(), needs('z.lazy() (z.json() too)')],
      [
        'z.instanceof(Date)',
        z.instanceof(Date),
        'a response cannot hold z.custom() or z.instanceof(): its shape cannot be checked.',
      ],
      ['z.transform()', z.transform((value: unknown) => value), needs('z.transform()')],
      [
        '.transform() with no schema after it',
        z.string().transform((value) => value.length),
        needs('a .pipe(), .transform(), z.preprocess() or z.codec()'),
      ],
      ['z.any()', z.any(), 'a response cannot hold z.any(): it allows anything.'],
    ])('%s throws when the response schema is built, naming the field', (_label, schema, message) => {
      class Field_Unchecked {
        @Field(schema) data!: unknown;
      }
      Dto(uniqueName('Field_Unchecked'))(Field_Unchecked);
      expect(() => schemaOf(Field_Unchecked, 'response')).toThrow(`nest-zod-kit: 'Field_Unchecked.data': ${message}`);
    });
  });

  describe('the { response } option (decision 2: the response schema as written)', () => {
    it('a type-changing raw schema with { response } builds, and the response runs that schema', () => {
      @Dto('Field_ResponseOption')
      class Field_ResponseOption {
        @Field(z.string().transform((value) => value.length), { response: z.number().int().max(10) }) size!: number;
      }
      expect(ok(Field_ResponseOption, { size: 'abc' })).toEqual({ size: 3 });
      const response = schemaOf(Field_ResponseOption, 'response');
      expect(response.parse({ size: 7 })).toEqual({ size: 7 });
      expect(response.safeParse({ size: 11 }).success).toBe(false);
      expect(response.safeParse({ size: 'abc' }).success).toBe(false);
    });

    it('a decorator with { response }: the response uses it as written, unchecked by the decorator rules', () => {
      @Dto('Field_ResponseOnDecorator')
      class Field_ResponseOnDecorator {
        @Str({ max: 3, response: z.string().min(5) }) label!: string;
      }
      expect(ok(Field_ResponseOnDecorator, { label: 'abc' })).toEqual({ label: 'abc' });
      const response = schemaOf(Field_ResponseOnDecorator, 'response');
      expect(response.parse({ label: 'abcdef' })).toEqual({ label: 'abcdef' });
      expect(response.safeParse({ label: 'abc' }).success).toBe(false);
    });

    it('a raw response schema is used as written: a transform in it is not refused', () => {
      @Dto('Field_ResponseAsWritten')
      class Field_ResponseAsWritten {
        @Field(z.json(), { response: z.string().transform((value) => value.toUpperCase()) }) data!: unknown;
      }
      expect(schemaOf(Field_ResponseAsWritten, 'response').parse({ data: 'ab' })).toEqual({ data: 'AB' });
    });

    it.each<[string, unknown]>([
      ['a string', 'z.string()'],
      ['a plain object', { type: 'string' }],
      ['null', null],
      ['a decorator', Str({ max: 1 })],
    ])('{ response: %s } throws: it must be a zod schema', (_label, response) => {
      expect(() => Field(z.string(), { response } as never)).toThrow(
        "nest-zod-kit: @Field: 'response' must be a zod schema.",
      );
    });
  });
});

const sharedDecorator = Str({ max: 3 });

@Dto('Field_Shared')
class Field_Shared {
  @sharedDecorator a!: string;
  @sharedDecorator b!: string;
}

describe('fieldDecorator', () => {
  describe('accepts', () => {
    it('records the builder, its name and the error code', () => {
      const build = () => z.string();
      class Target {
        @fieldDecorator<string>('Mine', build, { error: 'FIELD_MINE' }) value!: string;
      }
      expect(collectMeta(Target).fields.get('value')).toEqual({
        key: 'value',
        build,
        buildBy: 'Mine',
        error: 'FIELD_MINE',
      });
    });

    it('records only the builder without options', () => {
      const build = () => z.string();
      class Target {
        @fieldDecorator<string>('Mine', build) value!: string;
      }
      expect(collectMeta(Target).fields.get('value')).toEqual({ key: 'value', build, buildBy: 'Mine' });
    });

    it('records the info of the items', () => {
      const item = { error: 'FIELD_ITEM', item: { error: 'FIELD_INNER' } } as const;
      class Target {
        @fieldDecorator<string>('Mine', () => z.string(), { item }) value!: string;
      }
      expect(collectMeta(Target).fields.get('value')).toMatchObject({ item });
    });

    it('carries its lookup info under VALUE_INFO', () => {
      expect(fieldDecorator<string>('Mine', () => z.string(), { error: 'FIELD_INFO', item: {} })[VALUE_INFO]).toEqual({
        error: 'FIELD_INFO',
        item: {},
      });
      expect(fieldDecorator<string>('Mine', () => z.string())[VALUE_INFO]).toEqual({});
    });

    it('the same decorator instance on two fields', () => {
      expect(ok(Field_Shared, { a: 'x', b: 'y' })).toEqual({ a: 'x', b: 'y' });
    });
  });

  describe('rejects', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    it.each<[string, () => unknown, string]>([
      [
        'two type decorators on one field',
        () => {
          class Field_Two {
            @Str({ max: 3 }) @Field(z.string()) value!: string;
          }
          return Field_Two;
        },
        "nest-zod-kit: 'Field_Two.value' has two type decorators (@Field and @Str). Use one.",
      ],
      [
        'the same decorator twice',
        () => {
          class Field_Twice {
            @Field(z.string()) @Field(z.string()) value!: string;
          }
          return Field_Twice;
        },
        "nest-zod-kit: 'Field_Twice.value' has two type decorators (@Field and @Field). Use one.",
      ],
      [
        'a nested and a custom field',
        () => {
          class Field_Mixed {
            @Nested(() => Field_Child) @customField<Field_Child>(z.object({ label: z.string() })) value!: Field_Child;
          }
          return Field_Mixed;
        },
        "nest-zod-kit: 'Field_Mixed.value' has two type decorators (@customField and @Nested). Use one.",
      ],
    ])('%s', (_label, declare, message) => {
      expect(declare).toThrow(message);
    });

    it.each<[string, () => unknown]>([
      ['Field', () => Field(z.string(), { message: 'Oops' })],
      ['customField', () => customField(z.string(), { message: { en: 'Oops' } })],
      ['Str', () => Str({ max: 1, message: 'Oops' })],
      ['ArrayOf', () => ArrayOf(Str({ max: 1 }), { max: 1, message: 'Oops' })],
    ])("@%s: 'message' without 'error'", (name, create) => {
      expect(create).toThrow(`nest-zod-kit: @${name}: 'message' needs 'error'.`);
    });

    it.each<[string, () => unknown, string]>([
      ['Field', () => Field(z.string(), { error: 'TOO_LONG', message: 'Oops' }), 'TOO_LONG'],
      ['customField', () => customField(z.string(), { error: 'REQUIRED', message: { en: 'Oops' } }), 'REQUIRED'],
      ['Str', () => Str({ max: 1, error: 'INVALID', message: 'Oops' }), 'INVALID'],
    ])("@%s: 'message' with a built-in code (it would reword it for every field)", (name, create, code) => {
      expect(create).toThrow(
        `nest-zod-kit: @${name}: 'message' needs a code of your own: '${code}' is built in and its message is app-wide. Reword built-in codes in messages.catalog.`,
      );
      expect(decoratorMessages().has(code)).toBe(false);
    });

    it.each<[string, string]>([
      ['empty', ''],
      ['with a space', 'bad code'],
      ['lower case', 'too_long'],
      ['camel case', 'tooLong'],
      ['a leading digit', '1_CODE'],
      ['a leading underscore', '_CODE'],
      ['a dash', 'BAD-CODE'],
    ])('an error code that is not UPPER_SNAKE_CASE (%s) throws when the decorator is created', (_label, code) => {
      for (const create of [
        () => Field(z.string(), { error: code }),
        () => customField(z.string(), { error: code }),
        () => Str({ max: 2, error: code }),
      ]) {
        expect(create).toThrow(`error '${code}' must be an UPPER_SNAKE_CASE code, e.g. 'INVALID_PHONE'.`);
      }
    });

    it.each<[string, () => unknown, string]>([
      [
        'a type decorator',
        () => {
          class Field_Static {
            @Int() static count: number;
            other?: string;
          }
          return Field_Static;
        },
        "nest-zod-kit: @Int cannot decorate a static property ('Field_Static.count'). Decorate an instance property.",
      ],
      [
        'Field',
        () => {
          class Field_StaticRaw {
            @Field(z.string()) static label: string;
            other?: string;
          }
          return Field_StaticRaw;
        },
        "nest-zod-kit: @Field cannot decorate a static property ('Field_StaticRaw.label'). Decorate an instance property.",
      ],
    ])('%s on a static property', (_label, declare, message) => {
      expect(declare).toThrow(message);
    });

    it('two different messages for one code (in production)', () => {
      vi.stubEnv('NODE_ENV', 'production');
      Field(z.string(), { error: 'FIELD_CLASH', message: 'One' });
      expect(() => Field(z.string(), { error: 'FIELD_CLASH', message: 'Two' })).toThrow(
        "nest-zod-kit: code 'FIELD_CLASH' was given two different messages.",
      );
    });
  });

  describe('edge cases', () => {
    it('two different messages for one code outside production: a warning, and the new message is used (hot reload)', () => {
      vi.stubEnv('NODE_ENV', 'development');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        Field(z.string(), { error: 'FIELD_RELOADED', message: 'One' });
        expect(() => Field(z.string(), { error: 'FIELD_RELOADED', message: 'Two' })).not.toThrow();
        expect(warn.mock.calls).toEqual([
          [
            "nest-zod-kit: code 'FIELD_RELOADED' was given another message (hot reload?); the new one is used. In production two different messages for one code are an error.",
          ],
        ]);
      } finally {
        vi.unstubAllEnvs();
        warn.mockRestore();
      }
    });

    it('static properties of two classes do not collide: each throws on its own', () => {
      const declare = (): unknown => {
        class Field_StaticTwin {
          @Int() static count: number;
          other?: string;
        }
        return Field_StaticTwin;
      };
      expect(declare).toThrow('cannot decorate a static property');
      expect(declare).toThrow('cannot decorate a static property');
      expect(collectMeta(Function).fields.size).toBe(0);
    });

    it('a message with a code of your own is app-wide: registered under the code', () => {
      Str({ max: 3, error: 'FIELD_APP_WIDE', message: 'Three at most.' });
      expect(decoratorMessages().get('FIELD_APP_WIDE')).toBe('Three at most.');
    });

    it('the same message for one code twice is fine', () => {
      Field(z.string(), { error: 'FIELD_SAME', message: 'Same' });
      expect(() => Field(z.string(), { error: 'FIELD_SAME', message: 'Same' })).not.toThrow();
    });

    it('a field without a type decorator fails when the schema is built, not when declared', () => {
      class Field_Untyped {
        @Optional() value?: string | null;
      }
      expect(() => schemaOf(Field_Untyped)).toThrow(
        "nest-zod-kit: 'Field_Untyped.value' has no type decorator (@Str, @Int, @Nested, @Field, …).",
      );
    });
  });

  describe('types', () => {
    it('the property type must accept the value type', () => {
      class Typed {
        @Field(z.string()) ok!: string;
        @Field(z.enum(['a', 'b'])) wider!: string;
        @Optional() @Field(z.string()) optional?: string | null;
        // @ts-expect-error a string field on a number property
        @Field(z.string()) wrong!: number;
        // @ts-expect-error a wider value than the property allows
        @Field(z.string()) narrow!: 'a';
      }
      expect(Typed).toBeTypeOf('function');
    });
  });
});

describe('helpers', () => {
  const schema = z.string();
  const carrier = Field(z.number());

  it.each<[string, unknown, boolean, boolean]>([
    ['a field decorator', carrier, true, false],
    ['oneOf(...)', oneOf('type', [Field_Text]), true, false],
    ['a zod schema', schema, false, true],
    ['a DTO thunk', () => Field_Child, false, false],
    ['a class', Field_Child, false, false],
    ['null', null, false, false],
    ['undefined', undefined, false, false],
    ['a string', 'x', false, false],
    ['a plain object', {}, false, false],
  ])('%s: isCarrier → %s, isZodSchema → %s', (_label, value, carrierExpected, schemaExpected) => {
    expect(isCarrier(value)).toBe(carrierExpected);
    expect(isZodSchema(value)).toBe(schemaExpected);
  });

  it('toSchema: a zod schema adapted to the mode (unchanged when nothing applies), a carrier built for the mode', () => {
    expect(toSchema(schema, 'request')).toBe(schema);
    expect(toSchema(z.object({ a: z.string() }), 'request').safeParse({ a: 'x', b: 1 }).success).toBe(false);
    expect(toSchema(carrier, 'response').safeParse(1).success).toBe(true);
  });

  describe('itemInfoOf', () => {
    const thunk = () => Field_Child;
    it.each<[string, () => unknown, unknown]>([
      ['a decorator: its own info', () => itemInfoOf(Str({ max: 1, error: 'FIELD_ITEM' })), { error: 'FIELD_ITEM' }],
      ['a decorator without error: empty', () => itemInfoOf(Str({ max: 1 })), {}],
      ['a DTO thunk: nothing (its fields keep their own codes)', () => itemInfoOf(thunk), undefined],
      ['a zod schema: nothing', () => itemInfoOf(z.string()), undefined],
    ])('%s', (_label, get, expected) => {
      expect(get()).toEqual(expected);
    });

    it('oneOf: nothing (its variants keep their own codes)', () => {
      expect(itemInfoOf(oneOf('type', [Field_Text, Field_Number]))).toBeUndefined();
    });
  });

  describe('extendedResponse: the response schema of a decorator with an extend callback', () => {
    const shape = z.string();
    const base = (): z.ZodString => z.string().min(3);
    const bool = (): ReturnType<typeof z.stringbool> => z.stringbool();

    it.each<[string, ((schema: z.ZodString) => z.ZodType) | undefined]>([
      ['no callback', undefined],
      ['a check', (s) => s.max(5)],
      ['a refinement', (s) => s.refine((v) => v !== 'x')],
      ['an overwrite (same type)', (s) => s.overwrite((v) => v.toUpperCase())],
      ['a brand', (s) => s.brand('Name')],
    ])('keeps the type (%s): the decorator response schema itself', (_label, fn) => {
      expect(extendedResponse(shape, base, fn)).toBe(shape);
    });

    it('a codec base keeps its type with a refinement: the decorator response schema itself', () => {
      const boolShape = z.boolean();
      expect(extendedResponse(boolShape, bool, (b) => b.refine((v) => v))).toBe(boolShape);
    });

    it.each<[string, (schema: ReturnType<typeof z.stringbool>) => z.ZodType]>([
      ['a preprocess before it (what is sent changes, not the value)', (b) => z.preprocess((v) => v, b)],
      ['a pipe to the same type', (b) => b.pipe(z.boolean())],
    ])('a codec base keeps its type with %s: the decorator response schema itself', (_label, fn) => {
      const boolShape = z.boolean();
      expect(extendedResponse(boolShape, bool, fn)).toBe(boolShape);
    });

    it.each<[string, z.ZodType, (schema: never) => z.ZodType]>([
      ['a pipe to the same type (diff L13)', z.number(), (n: z.ZodNumber) => n.pipe(z.number().max(5))],
      ['an enum narrowed by .exclude()', z.enum(['a', 'b']), (e: z.ZodEnum<{ a: 'a'; b: 'b' }>) => e.exclude(['b'])],
      ['an array with a refinement', z.array(z.string()), (a: z.ZodArray<z.ZodString>) => a.refine(() => true)],
      [
        'an object with a refinement',
        z.object({ a: z.string() }),
        (o: z.ZodObject<{ a: z.ZodString }>) => o.refine(() => true),
      ],
    ])('keeps the type with %s: the decorator response schema itself', (_label, request, fn) => {
      const own = z.string();
      expect(extendedResponse(own, () => request as never, fn)).toBe(own);
    });

    it.each<[string, z.ZodType, (schema: never) => z.ZodType]>([
      ['.array() on an array (decorators N5)', z.array(z.string()), (a: z.ZodArray<z.ZodString>) => a.array()],
      ['another literal (decorators N5)', z.literal('a'), () => z.literal('b')],
      ['an enum with another value', z.enum(['a']), () => z.enum(['a', 'c'])],
      ['an object with another field type', z.object({ a: z.string() }), () => z.object({ a: z.number() })],
      ['an object with another field', z.object({ a: z.string() }), () => z.object({ b: z.string() })],
      ['a union with other options', z.union([z.string(), z.number()]), () => z.union([z.string(), z.boolean()])],
      ['a tuple with more items', z.tuple([z.string()]), () => z.tuple([z.string(), z.string()])],
    ])('changes the type inside (%s): throws (decorators N5)', (_label, request, fn) => {
      expect(() => extendedResponse(z.string(), () => request as never, fn)).toThrow(FieldSchemaError);
    });

    it('a recursive schema compared with itself, rebuilt: the same type', () => {
      const node: z.ZodType = z.object({
        get children() {
          return z.array(node);
        },
      });
      expect(
        extendedResponse(
          z.string(),
          () => node as never,
          (n: z.ZodObject) => n.refine(() => true),
        ),
      ).toBeInstanceOf(z.ZodString);
    });

    /** Callbacks that change the value's type: the decorator then needs { response }. */
    const CALLBACK_RESPONSE =
      "its extend callback changes the value's type, so a response cannot check it with the decorator's own rules: " +
      'give the decorator { response: z.… }, the schema of what a handler returns (e.g. { response: z.number().nullable() }).';

    it.each<[string, (schema: z.ZodString) => z.ZodType]>([
      ['.nullable()', (s) => s.nullable()],
      ['.or(z.number())', (s) => s.or(z.number())],
      ['.transform().pipe(z.number())', (s) => s.transform((v) => v.length).pipe(z.number().max(1))],
      ['a codec', (s) => z.codec(s, z.number(), { decode: Number, encode: String })],
      ['.transform()', (s) => s.transform((v) => v.length)],
      ['.transform() that keeps the type', (s) => s.transform((v) => v.trim())],
      ['.default()', (s) => s.default('abc')],
      ['.optional()', (s) => s.optional()],
    ])('changes the type (%s): throws, the decorator needs { response }', (_label, fn) => {
      expect(() => extendedResponse(shape, base, fn)).toThrow(FieldSchemaError);
      expect(() => extendedResponse(shape, base, fn)).toThrow(CALLBACK_RESPONSE);
    });

    it.each<[string, (schema: ReturnType<typeof z.stringbool>) => z.ZodType]>([
      ['.or(…)', (b) => b.or(z.literal('unknown'))],
      ['.nullable()', (b) => b.nullable()],
      ['.refine(…).nullable() (a copy of the base)', (b) => b.refine((v) => v).nullable()],
      ['a pipe to another type', (b) => b.pipe(z.literal(true))],
    ])('changes the type around a codec base (%s): throws', (_label, fn) => {
      expect(() => extendedResponse(z.boolean(), bool, fn)).toThrow(CALLBACK_RESPONSE);
    });

    it('a decorator whose callback changes the type builds its response from { response }', () => {
      @Dto('Field_CallbackResponse')
      class Field_CallbackResponse {
        @Str({ max: 3, response: z.string().nullable() }, (s) => s.nullable()) label!: string | null;
      }
      expect(ok(Field_CallbackResponse, { label: null })).toEqual({ label: null });
      expect(schemaOf(Field_CallbackResponse, 'response').parse({ label: null })).toEqual({ label: null });
    });

    it('a decorator whose callback changes the type, without { response }: the response schema throws', () => {
      @Dto('Field_CallbackNoResponse')
      class Field_CallbackNoResponse {
        @Str({ max: 3 }, (s) => s.nullable()) label!: string | null;
      }
      expect(ok(Field_CallbackNoResponse, { label: null })).toEqual({ label: null });
      expect(() => schemaOf(Field_CallbackNoResponse, 'response')).toThrow(CALLBACK_RESPONSE);
    });
  });

  it('extend: applies the callback when there is one', () => {
    expect(extend(schema)).toBe(schema);
    const extended = extend(schema, (s) => s.max(1));
    expect(extended.safeParse('ab').success).toBe(false);
  });

  it.each<[string, unknown, boolean]>([
    ['a value', 'a', true],
    ['""', '', false],
    ['"   "', '   ', false],
    ['null', null, false],
    ['undefined', undefined, false],
  ])('blankAsNull: %s → success %s', (_label, value, success) => {
    expect(blankAsNull(schema).safeParse(value).success).toBe(success);
  });
});
