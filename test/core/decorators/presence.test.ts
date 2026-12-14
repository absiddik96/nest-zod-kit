import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import {
  ArrayOf,
  Bool,
  DateTime,
  Default,
  Dto,
  type DtoClass,
  Email,
  Enum,
  Field,
  Int,
  Nested,
  Nullable,
  Optional,
  PartialDto,
  QueryBool,
  QueryInt,
  RequiredIf,
  safeParseDto,
  schemaOf,
  Str,
  z,
} from '../../../src/core/index.js';
import { fail, jsonSchema, ok, uniqueName } from '../helpers.js';

@Dto('Presence_Required')
class Presence_Required {
  @Str({ max: 5 }) s!: string;
  @Int() n!: number;
  @Bool() b!: boolean;
  @ArrayOf(Str({ max: 5 }), { max: 3 }) a!: string[];
}

@Dto('Presence_Optional')
class Presence_Optional {
  @Optional() @Str({ max: 5 }) s?: string | null;
  @Optional() @Int() n?: number | null;
  @Optional() @Bool() b?: boolean | null;
  @Optional() @ArrayOf(Str({ max: 5 }), { max: 3 }) a?: string[] | null;
}

@Dto('Presence_Nullable')
class Presence_Nullable {
  @Nullable() @Str({ max: 5 }) s!: string | null;
  @Nullable() @Int() n!: number | null;
  @Nullable() @Bool() b!: boolean | null;
  @Nullable() @ArrayOf(Str({ max: 5 }), { max: 3 }) a!: string[] | null;
}

@Dto('Presence_Default')
class Presence_Default {
  @Default('dflt') @Str({ max: 5 }) s!: string;
  @Default(7) @Int() n!: number;
  @Default(true) @Bool() b!: boolean;
  @Default(['x']) @ArrayOf(Str({ max: 5 }), { max: 3 }) a!: string[];
}

@Dto('Presence_RequiredIfTrue')
class Presence_RequiredIfTrue {
  @RequiredIf(() => true) @Str({ max: 5 }) s?: string | null;
  @RequiredIf(() => true) @Int() n?: number | null;
  @RequiredIf(() => true) @Bool() b?: boolean | null;
  @RequiredIf(() => true) @ArrayOf(Str({ max: 5 }), { max: 3 }) a?: string[] | null;
}

@Dto('Presence_RequiredIfFalse')
class Presence_RequiredIfFalse {
  @RequiredIf(() => false) @Str({ max: 5 }) s?: string | null;
  @RequiredIf(() => false) @Int() n?: number | null;
  @RequiredIf(() => false) @Bool() b?: boolean | null;
  @RequiredIf(() => false) @ArrayOf(Str({ max: 5 }), { max: 3 }) a?: string[] | null;
}

type Kind = 'required' | '@Optional' | '@Nullable' | '@Default' | '@RequiredIf(true)' | '@RequiredIf(false)';

const dtos: Record<Kind, DtoClass> = {
  required: Presence_Required,
  '@Optional': Presence_Optional,
  '@Nullable': Presence_Nullable,
  '@Default': Presence_Default,
  '@RequiredIf(true)': Presence_RequiredIfTrue,
  '@RequiredIf(false)': Presence_RequiredIfFalse,
};

/** Valid values for every field; each case replaces (or removes) one of them. */
const valid = { s: 'ok', n: 1, b: true, a: ['y'] };

const MISSING = Symbol('missing');

type Key = keyof typeof valid;
type Input = [label: string, key: Key, value: unknown];

const inputs: Input[] = [
  ['missing', 's', MISSING],
  ['undefined', 's', undefined],
  ['null', 's', null],
  ['""', 's', ''],
  ['"  "', 's', '  '],
  ['0', 'n', 0],
  ['false', 'b', false],
  ['[]', 'a', []],
];

/** `absent`: the key is not in the parsed value. */
type Outcome = { value: unknown } | 'absent' | { error: string };

const defaults: Record<Key, unknown> = { s: 'dflt', n: 7, b: true, a: ['x'] };

/** What a request parse makes of each input, per presence kind. */
function requestOutcome(kind: Kind, [label, key, value]: Input): Outcome {
  const blank = ['missing', 'undefined', 'null', '""', '"  "'].includes(label);
  if (!blank) return { value };
  const missing = label === 'missing' || label === 'undefined';
  const table: Record<Kind, Outcome> = {
    required: { error: 'REQUIRED' },
    '@Optional': missing ? 'absent' : { value: null },
    '@Nullable': missing ? { error: 'REQUIRED' } : { value: null },
    '@Default': { value: defaults[key] },
    '@RequiredIf(true)': { error: 'REQUIRED' },
    '@RequiredIf(false)': missing ? 'absent' : { value: null },
  };
  return table[kind];
}

function inputOf(key: Key, value: unknown): Record<string, unknown> {
  if (value !== MISSING) return { ...valid, [key]: value };
  return Object.fromEntries(Object.entries(valid).filter(([name]) => name !== key));
}

const kinds = Object.keys(dtos) as Kind[];
const requestCases = kinds.flatMap((kind) =>
  inputs.map((input) => [kind, input[0], input, requestOutcome(kind, input)] as const),
);

describe('presence decorators', () => {
  describe('request mode', () => {
    it.each(requestCases)('%s, %s', (kind, _label, [, key, value], outcome) => {
      const result = safeParseDto(dtos[kind], inputOf(key, value));
      if (typeof outcome === 'object' && 'error' in outcome) {
        expect(result).toEqual({ success: false, details: [{ field: key, code: outcome.error }] });
        return;
      }
      expect(result.success).toBe(true);
      if (!result.success) return;
      const data = result.data as Record<string, unknown>;
      if (outcome === 'absent') {
        // `undefined` sent explicitly is dropped like a missing key (exactOptionalPropertyTypes).
        expect(key in data).toBe(false);
      } else {
        expect(data).toEqual({ ...valid, [key]: outcome.value });
      }
    });
  });

  describe('response mode', () => {
    type ResponseOutcome = { value: unknown } | 'fails';
    const responseCases: [Kind, string, Key, unknown, ResponseOutcome][] = [
      ['required', 'missing', 's', MISSING, 'fails'],
      ['required', 'null', 's', null, 'fails'],
      ['required', '""', 's', '', { value: '' }],
      ['required', '0', 'n', 0, { value: 0 }],
      ['required', 'false', 'b', false, { value: false }],
      ['required', '[]', 'a', [], { value: [] }],
      ['@Optional', 'missing', 's', MISSING, { value: undefined }],
      ['@Optional', 'null', 's', null, { value: null }],
      ['@Optional', '""', 's', '', { value: '' }],
      ['@Nullable', 'missing', 's', MISSING, 'fails'],
      ['@Nullable', 'null', 's', null, { value: null }],
      ['@Nullable', '""', 's', '', { value: '' }],
      ['@Default', 'missing', 's', MISSING, 'fails'],
      ['@Default', 'null', 's', null, 'fails'],
      ['@Default', '""', 's', '', { value: '' }],
      ['@RequiredIf(true)', 'missing', 's', MISSING, { value: undefined }],
      ['@RequiredIf(true)', 'null', 's', null, { value: null }],
      ['@RequiredIf(false)', 'missing', 's', MISSING, { value: undefined }],
      ['@RequiredIf(false)', 'null', 's', null, { value: null }],
    ];

    it.each(responseCases)('%s, %s', (kind, _label, key, value, outcome) => {
      const result = schemaOf(dtos[kind], 'response').safeParse(inputOf(key, value));
      if (outcome === 'fails') {
        expect(result.success).toBe(false);
        expect(result.error?.issues.map((issue) => [issue.path.join('.'), issue.code])).toEqual([
          [key, 'invalid_type'],
        ]);
        return;
      }
      expect(result.success).toBe(true);
      expect((result.data as Record<string, unknown>)[key]).toEqual(outcome.value);
    });

    it('does not apply a default', () => {
      expect(schemaOf(Presence_Default, 'response').parse(valid)).toEqual(valid);
    });
  });

  describe('@Default', () => {
    describe('accepts', () => {
      it.each<[string, unknown, unknown]>([
        ['a given value over the default', 'mine', 'mine'],
        ['a blank, as the default', ' ', 'dflt'],
      ])('%s', (_label, value, expected) => {
        expect(ok(Presence_Default, { ...valid, s: value }).s).toBe(expected);
      });

      @Dto('Presence_NormalizedDefaults')
      class Presence_NormalizedDefaults {
        @Default(' A@B.COM ') @Email() email!: string;
        @Default('  hi  ') @Str({ max: 5 }) trimmed!: string;
        @Default(1) @QueryInt({ min: 1, max: 10 }) page!: number;
        @Default(true) @QueryBool() remote!: boolean;
        @Default('live') @Enum(['draft', 'live']) state!: 'draft' | 'live';
      }

      it('what the field makes of the default is used (normalized once, at build time)', () => {
        expect(ok(Presence_NormalizedDefaults, {})).toEqual({
          email: 'a@b.com',
          trimmed: 'hi',
          page: 1,
          remote: true,
          state: 'live',
        });
      });

      it('a query field checks its default as the parsed value (a number, a boolean), not as a string', () => {
        expect(ok(Presence_NormalizedDefaults, { page: ' 3 ', remote: 'no' })).toEqual({
          email: 'a@b.com',
          trimmed: 'hi',
          page: 3,
          remote: false,
          state: 'live',
        });
      });
    });

    describe('rejects', () => {
      it.each<[string, () => unknown]>([
        [
          'Optional',
          () => {
            class Presence_Static {
              @Optional() static value?: string | null;
              other?: string;
            }
            return Presence_Static;
          },
        ],
        [
          'Nullable',
          () => {
            class Presence_Static {
              @Nullable() static value: string | null;
              other?: string;
            }
            return Presence_Static;
          },
        ],
        [
          'Default',
          () => {
            class Presence_Static {
              @Default('x') static value: string;
              other?: string;
            }
            return Presence_Static;
          },
        ],
      ])('@%s on a static property throws', (name, declare) => {
        expect(declare).toThrow(
          `nest-zod-kit: @${name} cannot decorate a static property ('Presence_Static.value'). Decorate an instance property.`,
        );
      });

      it('a given value that is invalid (the default does not hide it)', () => {
        expect(fail(Presence_Default, { ...valid, s: 'toolong' })).toEqual([
          { field: 's', code: 'TOO_LONG', params: { max: 5 } },
        ]);
      });

      @Dto('Presence_BadDefault_Short')
      class Presence_BadDefault_Short {
        @Default('') @Str({ min: 1, max: 5 }) name!: string;
      }
      @Dto('Presence_BadDefault_Long')
      class Presence_BadDefault_Long {
        @Default('toolong') @Str({ max: 5 }) name!: string;
      }
      @Dto('Presence_BadDefault_Small')
      class Presence_BadDefault_Small {
        @Default(0) @Int({ min: 1 }) count!: number;
      }
      @Dto('Presence_BadDefault_Email')
      class Presence_BadDefault_Email {
        @Default('x') @Email() email!: string;
      }
      @Dto('Presence_BadDefault_QueryInt')
      class Presence_BadDefault_QueryInt {
        @Default(0) @QueryInt({ min: 1 }) page!: number;
      }
      @Dto('Presence_BadDefault_Fraction')
      class Presence_BadDefault_Fraction {
        @Default(1.5) @QueryInt() page!: number;
      }
      @Dto('Presence_BadDefault_Array')
      class Presence_BadDefault_Array {
        @Default(['a', 'b', 'c', 'd']) @ArrayOf(Str({ max: 5 }), { max: 3 }) tags!: string[];
      }
      @Dto('Presence_BadDefault_Two')
      class Presence_BadDefault_Two {
        @Default('ab') @Field(z.string().max(1).regex(/^\d+$/)) code!: string;
      }
      @Dto('Presence_BadDefault_Null')
      class Presence_BadDefault_Null {
        // @ts-expect-error a null default does not fit the type, and the field rejects it too
        @Default(null) @Str({ max: 5 }) name!: string | null;
      }
      @Dto('Presence_BadDefault_Bigint')
      class Presence_BadDefault_Bigint {
        @Default(5n) @Field(z.bigint().max(3n)) big!: bigint;
      }
      @Dto('Presence_BadDefault_Undefined')
      class Presence_BadDefault_Undefined {
        @Default(undefined as unknown as string) @Str({ max: 5 }) name!: string;
      }

      it.each<[string, DtoClass, string]>([
        [
          'Short',
          Presence_BadDefault_Short,
          `'Presence_BadDefault_Short.name' has @Default(""), which the field rejects (TOO_SHORT).`,
        ],
        [
          'Long',
          Presence_BadDefault_Long,
          `'Presence_BadDefault_Long.name' has @Default("toolong"), which the field rejects (TOO_LONG).`,
        ],
        [
          'Small',
          Presence_BadDefault_Small,
          `'Presence_BadDefault_Small.count' has @Default(0), which the field rejects (TOO_SMALL).`,
        ],
        [
          'Email',
          Presence_BadDefault_Email,
          `'Presence_BadDefault_Email.email' has @Default("x"), which the field rejects (INVALID_EMAIL).`,
        ],
        [
          'QueryInt',
          Presence_BadDefault_QueryInt,
          `'Presence_BadDefault_QueryInt.page' has @Default(0), which the field rejects (TOO_SMALL).`,
        ],
        [
          'Fraction',
          Presence_BadDefault_Fraction,
          `'Presence_BadDefault_Fraction.page' has @Default(1.5), which the field rejects (INVALID_TYPE).`,
        ],
        [
          'Array',
          Presence_BadDefault_Array,
          `'Presence_BadDefault_Array.tags' has @Default(["a","b","c","d"]), which the field rejects (TOO_MANY).`,
        ],
        [
          'Two',
          Presence_BadDefault_Two,
          `'Presence_BadDefault_Two.code' has @Default("ab"), which the field rejects (TOO_LONG, INVALID_FORMAT).`,
        ],
        [
          'Null',
          Presence_BadDefault_Null,
          `'Presence_BadDefault_Null.name' has @Default(null), which the field rejects (REQUIRED).`,
        ],
        [
          'Bigint',
          Presence_BadDefault_Bigint,
          `'Presence_BadDefault_Bigint.big' has @Default(5n), which the field rejects (TOO_BIG).`,
        ],
        [
          'Undefined',
          Presence_BadDefault_Undefined,
          `'Presence_BadDefault_Undefined.name' has @Default(undefined), which the field rejects (REQUIRED).`,
        ],
      ])('an invalid default throws when the request schema is built: %s', (_label, cls, message) => {
        expect(() => schemaOf(cls)).toThrow(`nest-zod-kit: ${message}`);
        // Nothing half-built is cached: it throws again, and so does parsing.
        expect(() => schemaOf(cls)).toThrow(message);
        expect(() => safeParseDto(cls, {})).toThrow(message);
      });

      it('the response schema does not apply defaults, so it does not check them', () => {
        expect(schemaOf(Presence_BadDefault_Short, 'response').parse({ name: 'a' })).toEqual({ name: 'a' });
      });
    });

    describe('edge cases', () => {
      @Dto('Presence_FalsyDefaults')
      class Presence_FalsyDefaults {
        @Default(0) @Int() zero!: number;
        @Default(false) @Bool() no!: boolean;
        // `@Str` rejects `""` (its `min` is at least 1); a plain zod string accepts it.
        @Default('') @Field(z.string().max(5)) empty!: string;
      }

      it('falsy defaults that pass the field are applied', () => {
        expect(ok(Presence_FalsyDefaults, {})).toEqual({ zero: 0, no: false, empty: '' });
      });

      it('falsy defaults: a given falsy value is kept', () => {
        expect(ok(Presence_FalsyDefaults, { zero: 0, no: false, empty: 'a' })).toEqual({
          zero: 0,
          no: false,
          empty: 'a',
        });
      });

      it.each<[string, unknown]>([
        ['""', ''],
        ['whitespace', ' \t'],
        ['null', null],
      ])('a blank sent value (%s) takes the normalized default', (_label, email) => {
        @Dto(uniqueName('Presence_BlankToDefault'))
        class Presence_BlankToDefault {
          @Default(' Me@Example.COM ') @Email() email!: string;
        }
        expect(ok(Presence_BlankToDefault, { email })).toEqual({ email: 'me@example.com' });
      });

      @Dto('Presence_UnicodeDefault')
      class Presence_UnicodeDefault {
        @Default('বাংলা') @Str({ max: 5 }) bn!: string;
        @Default('👍🏽') @Str({ max: 2 }) emoji!: string;
      }

      it('a default with unicode is checked in code points and kept as written', () => {
        expect(ok(Presence_UnicodeDefault, {})).toEqual({ bn: 'বাংলা', emoji: '👍🏽' });
      });

      @Dto('Presence_DefaultChild')
      class Presence_DefaultChild {
        @Str({ max: 3 }) code!: string;
      }
      @Dto('Presence_DefaultParent')
      class Presence_DefaultParent {
        @Default({ code: ' abc ' }) @Nested(() => Presence_DefaultChild) child!: Presence_DefaultChild;
      }
      @Dto('Presence_BadDefaultParent')
      class Presence_BadDefaultParent {
        @Default({ code: 'abcd' }) @Nested(() => Presence_DefaultChild) child!: Presence_DefaultChild;
      }

      it('an object default is checked against the nested DTO', () => {
        expect(ok(Presence_DefaultParent, {})).toEqual({ child: { code: 'abc' } });
        expect(() => schemaOf(Presence_BadDefaultParent)).toThrow(
          `nest-zod-kit: 'Presence_BadDefaultParent.child' has @Default({"code":"abcd"}), which the field rejects (TOO_LONG).`,
        );
      });

      @Dto('Presence_PipedDefault')
      class Presence_PipedDefault {
        @Default('abc') @Field(z.string().trim().pipe(z.string().max(3))) code!: string;
      }
      @Dto('Presence_BadPipedDefault')
      class Presence_BadPipedDefault {
        @Default('abcd') @Field(z.string().trim().pipe(z.string().max(3))) code!: string;
      }

      it('a field piped into another schema checks the default through both', () => {
        expect(ok(Presence_PipedDefault, {})).toEqual({ code: 'abc' });
        expect(() => schemaOf(Presence_BadPipedDefault)).toThrow(
          `nest-zod-kit: 'Presence_BadPipedDefault.code' has @Default("abcd"), which the field rejects (TOO_LONG).`,
        );
      });

      @Dto('Presence_BadDefault_ForPartial')
      class Presence_BadDefault_ForPartial {
        @Default('') @Str({ min: 1, max: 5 }) name!: string;
      }

      it('PartialDto drops the default, and with it the check', () => {
        expect(() => schemaOf(Presence_BadDefault_ForPartial)).toThrow('which the field rejects (TOO_SHORT)');
        expect(ok(PartialDto(Presence_BadDefault_ForPartial), {})).toEqual({});
      });

      it('a default array is equal on every parse', () => {
        const first = ok(Presence_Default, { ...valid, a: undefined });
        const second = ok(Presence_Default, { ...valid, a: null });
        expect(first.a).toEqual(['x']);
        expect(second.a).toEqual(['x']);
      });

      @Dto('Presence_PipedCallbackDefault')
      class Presence_PipedCallbackDefault {
        @Default(1) @Str({ max: 5 }, (s) => s.transform(Number).pipe(z.number())) n!: number;
      }
      @Dto('Presence_BadPipedCallbackDefault')
      class Presence_BadPipedCallbackDefault {
        @Default(1) @Str({ max: 5 }, (s) => s.transform(Number).pipe(z.number().min(2))) n!: number;
      }

      it('a callback that pipes a string into a number checks a number default after the conversion', () => {
        expect(ok(Presence_PipedCallbackDefault, {})).toEqual({ n: 1 });
        expect(ok(Presence_PipedCallbackDefault, { n: '7' })).toEqual({ n: 7 });
        expect(() => schemaOf(Presence_BadPipedCallbackDefault)).toThrow(
          "nest-zod-kit: 'Presence_BadPipedCallbackDefault.n' has @Default(1), which the field rejects (TOO_SMALL).",
        );
      });

      @Dto('Presence_TransformDefault')
      class Presence_TransformDefault {
        @Default(-1) @Str({ max: 5 }, (s) => s.transform(Number)) n!: number;
      }

      it('a bare .transform() default of the type it gives cannot be checked by the field, so it is used as written', () => {
        expect(ok(Presence_TransformDefault, {})).toEqual({ n: -1 });
        expect(ok(Presence_TransformDefault, { n: '7' })).toEqual({ n: 7 });
      });

      it('a default of the type a same-type .transform() takes runs through the field, its rules first (decorators N3)', () => {
        @Dto(uniqueName('Presence_UpperDefault'))
        class Presence_UpperDefault {
          @Default('ab') @Str({ max: 2, response: z.string() }, (s) => s.transform((x) => x.toUpperCase())) s!: string;
        }
        expect(ok(Presence_UpperDefault, {})).toEqual({ s: 'AB' });
        @Dto(uniqueName('Presence_LongUpperDefault'))
        class Presence_LongUpperDefault {
          @Default('toolong')
          @Str({ max: 2, response: z.string() }, (s) => s.transform((x) => x.toUpperCase()))
          s!: string;
        }
        expect(() => schemaOf(Presence_LongUpperDefault)).toThrow(
          `nest-zod-kit: '${Presence_LongUpperDefault.name}.s' has @Default("toolong"), which the field rejects (TOO_LONG).`,
        );
      });

      it('a default given as what a client sends, which the transform turns into another type, throws (fuzz info)', () => {
        @Dto(uniqueName('Presence_InputDefault'))
        class Presence_InputDefault {
          // @ts-expect-error -- the property is a number: TypeScript rejects the string default too
          @Default('abc') @Field(z.string().transform((s) => s.length)) n!: number;
        }
        expect(() => schemaOf(Presence_InputDefault)).toThrow(
          `nest-zod-kit: '${Presence_InputDefault.name}.n' has @Default("abc"), a value the field turns into number: give the default as the field's value, not as what a client sends.`,
        );
      });

      it('a default of the type a transform gives is checked against { response } (fuzz info)', () => {
        @Dto(uniqueName('Presence_ResponseCheckedDefault'))
        class Presence_ResponseCheckedDefault {
          @Default(3) @Field(z.string().transform((s) => s.length), { response: z.number().max(2) }) n!: number;
        }
        expect(() => schemaOf(Presence_ResponseCheckedDefault)).toThrow(
          `nest-zod-kit: '${Presence_ResponseCheckedDefault.name}.n' has @Default(3), which the field rejects (TOO_BIG).`,
        );
        @Dto(uniqueName('Presence_ResponseOkDefault'))
        class Presence_ResponseOkDefault {
          @Default(2) @Field(z.string().transform((s) => s.length), { response: z.number().max(2) }) n!: number;
        }
        expect(ok(Presence_ResponseOkDefault, {})).toEqual({ n: 2 });
      });

      describe('a transform that starts from an enum or a literal (recheck 7 R1)', () => {
        it('a default of the type the transform gives is checked against { response }, and kept', () => {
          @Dto(uniqueName('Presence_EnumBoolDefault'))
          class Presence_EnumBoolDefault {
            @Default(false)
            @Enum(['yes', 'no'], { response: z.boolean() }, (e) => e.transform((v) => v === 'yes'))
            flag!: boolean;
          }
          expect(ok(Presence_EnumBoolDefault, {})).toEqual({ flag: false });
          expect(ok(Presence_EnumBoolDefault, { flag: 'yes' })).toEqual({ flag: true });
          @Dto(uniqueName('Presence_RawEnumDefault'))
          class Presence_RawEnumDefault {
            @Default(false)
            @Field(z.enum(['true', 'false']).transform((v) => v === 'true'), { response: z.boolean() })
            flag!: boolean;
          }
          expect(ok(Presence_RawEnumDefault, {})).toEqual({ flag: false });
          @Dto(uniqueName('Presence_LiteralDefault'))
          class Presence_LiteralDefault {
            @Default(1) @Field(z.literal('one').transform(() => 1), { response: z.number() }) n!: number;
          }
          expect(ok(Presence_LiteralDefault, {})).toEqual({ n: 1 });
        });

        it('also when it has the type the enum takes, but is not one of its options', () => {
          @Dto(uniqueName('Presence_EnumUpperDefault'))
          class Presence_EnumUpperDefault {
            @Default('USER')
            @Field(z.enum(['admin', 'user']).transform((v) => v.toUpperCase()), { response: z.string() })
            role!: string;
          }
          expect(ok(Presence_EnumUpperDefault, {})).toEqual({ role: 'USER' });
          @Dto(uniqueName('Presence_NestedEnumDefault'))
          class Presence_NestedEnumDefault {
            @Default({ role: 'ADMIN' })
            @Field(z.object({ role: z.enum(['admin', 'user']) }).transform((o) => ({ role: o.role.toUpperCase() })), {
              response: z.object({ role: z.string() }),
            })
            o!: { role: string };
          }
          expect(ok(Presence_NestedEnumDefault, {})).toEqual({ o: { role: 'ADMIN' } });
        });

        it('an option is run through the transform; a value { response } rejects still throws', () => {
          @Dto(uniqueName('Presence_EnumOptionDefault'))
          class Presence_EnumOptionDefault {
            @Default('user')
            @Field(z.enum(['admin', 'user']).transform((v) => v.toUpperCase()), { response: z.string() })
            role!: string;
          }
          expect(ok(Presence_EnumOptionDefault, {})).toEqual({ role: 'USER' });
          @Dto(uniqueName('Presence_EnumWrongDefault'))
          class Presence_EnumWrongDefault {
            // @ts-expect-error -- the property is a boolean: TypeScript rejects the string default too
            @Default('maybe')
            @Enum(['yes', 'no'], { response: z.boolean() }, (e) => e.transform((v) => v === 'yes'))
            flag!: boolean;
          }
          expect(() => schemaOf(Presence_EnumWrongDefault)).toThrow(
            `nest-zod-kit: '${Presence_EnumWrongDefault.name}.flag' has @Default("maybe"), which the field rejects (INVALID_TYPE).`,
          );
        });
      });

      it('a transform that throws on the default throws a build error that names the field (recheck 7 R4)', () => {
        @Dto(uniqueName('Presence_ThrowingDefault'))
        class Presence_ThrowingDefault {
          @Default('{bad')
          @Field(z.string().transform((s) => JSON.parse(s) as unknown), { response: z.object({}) })
          settings!: unknown;
        }
        expect(() => schemaOf(Presence_ThrowingDefault)).toThrow(
          new RegExp(
            `^nest-zod-kit: '${Presence_ThrowingDefault.name}\\.settings' has @Default\\("\\{bad"\\), which the field's transform throws on: .*JSON`,
          ),
        );
        @Dto(uniqueName('Presence_ThrowingResponseDefault'))
        class Presence_ThrowingResponseDefault {
          @Default(5)
          @Field(z.string().transform(Number), {
            response: z.number().transform((): number => {
              // eslint-disable-next-line @typescript-eslint/only-throw-error -- a transform may throw anything
              throw 'not an Error';
            }),
          })
          n!: number;
        }
        expect(() => schemaOf(Presence_ThrowingResponseDefault)).toThrow(
          `nest-zod-kit: '${Presence_ThrowingResponseDefault.name}.n' has @Default(5), which the field's transform throws on: not an Error`,
        );
      });

      it('an object default through an object-to-object transform gets what the transform adds (fuzz info)', () => {
        @Dto(uniqueName('Presence_ObjectTransformDefault'))
        class Presence_ObjectTransformDefault {
          // A value of what the transform takes, not of the property type: only a cast lets TypeScript accept it.
          @Default({ a: 'x' } as never)
          @Field(z.object({ a: z.string() }).transform((o) => ({ ...o, b: 1 })), {
            response: z.object({ a: z.string(), b: z.number() }),
          })
          o!: { a: string; b: number };
        }
        expect(ok(Presence_ObjectTransformDefault, {})).toEqual({ o: { a: 'x', b: 1 } });
      });
    });
  });

  describe('@Optional and @Nullable', () => {
    describe('edge cases', () => {
      it('they do not relax the type: a wrong type is still rejected', () => {
        expect(fail(Presence_Optional, { s: 1 })).toEqual([
          { field: 's', code: 'INVALID_TYPE', params: { expected: 'string' } },
        ]);
        expect(fail(Presence_Nullable, { ...valid, n: '1' })).toEqual([
          { field: 'n', code: 'INVALID_TYPE', params: { expected: 'number' } },
        ]);
      });

      it('blank items inside an optional array are not turned into null', () => {
        expect(fail(Presence_Optional, { a: ['a', ' '] })).toEqual([{ field: 'a.1', code: 'REQUIRED' }]);
      });
    });
  });

  describe('@RequiredIf', () => {
    @Dto('Presence_Conditional')
    class Presence_Conditional {
      @Optional() @Str({ max: 5 }) kind?: string | null;
      @RequiredIf((o: Presence_Conditional) => o.kind === 'paid') @Int({ min: 1 }) price?: number | null;
    }

    it.each<[string, object, object]>([
      ['condition false', { kind: 'free' }, { success: true, data: { kind: 'free' } }],
      ['condition true', { kind: 'paid' }, { success: false, details: [{ field: 'price', code: 'REQUIRED' }] }],
      ['condition true, given', { kind: 'paid', price: 2 }, { success: true, data: { kind: 'paid', price: 2 } }],
    ])('%s', (_label, input, expected) => {
      expect(safeParseDto(Presence_Conditional, input)).toEqual(expected);
    });

    @Dto('Presence_RequiredIfChild')
    class Presence_RequiredIfChild {
      @Str({ max: 3 }) code!: string;
    }

    @Dto('Presence_RequiredIfSiblings')
    class Presence_RequiredIfSiblings {
      @RequiredIf(() => true) @Str({ max: 5 }) need?: string | null;
      @Optional() @Str({ max: 3 }) str?: string | null;
      @Optional() @Int({ max: 5 }) int?: number | null;
      @Optional() @DateTime() at?: string | null;
      @Optional() @Email({ max: 10 }) email?: string | null;
      @Optional() @Nested(() => Presence_RequiredIfChild) child?: Presence_RequiredIfChild | null;
      @Optional() @QueryBool() flag?: boolean | null;
      @Optional() @ArrayOf(Str({ max: 3 }), { max: 1 }) list?: string[] | null;
    }

    it.each<[string, object, object]>([
      ['Str too long', { str: 'abcd' }, { field: 'str', code: 'TOO_LONG', params: { max: 3 } }],
      ['Int over max', { int: 6 }, { field: 'int', code: 'TOO_BIG', params: { max: 5 } }],
      ['Int 1.5', { int: 1.5 }, { field: 'int', code: 'INVALID_TYPE', params: { expected: 'int' } }],
      ['DateTime x', { at: 'x' }, { field: 'at', code: 'INVALID_DATE', params: { format: 'datetime' } }],
      ['Email too long', { email: 'abcdef@b.com' }, { field: 'email', code: 'TOO_LONG', params: { max: 10 } }],
      [
        'a nested Str too long',
        { child: { code: 'abcd' } },
        { field: 'child.code', code: 'TOO_LONG', params: { max: 3 } },
      ],
      [
        'QueryBool maybe',
        { flag: 'maybe' },
        {
          field: 'flag',
          code: 'INVALID_OPTION',
          params: { options: ['true', '1', 'yes', 'on', 'y', 'enabled', 'false', '0', 'no', 'off', 'n', 'disabled'] },
        },
      ],
      ['ArrayOf over max', { list: ['a', 'b'] }, { field: 'list', code: 'TOO_MANY', params: { max: 1 } }],
    ])('REQUIRED is reported alongside a sibling issue: %s', (_label, input, sibling) => {
      expect(fail(Presence_RequiredIfSiblings, input)).toEqual([sibling, { field: 'need', code: 'REQUIRED' }]);
    });

    it('the condition sees the parsed value (trimmed)', () => {
      expect(safeParseDto(Presence_Conditional, { kind: ' paid ' })).toEqual({
        success: false,
        details: [{ field: 'price', code: 'REQUIRED' }],
      });
    });
  });

  describe('combining presence decorators', () => {
    /** A property decorator, applied by hand (the typed key check is what test-d files cover). */
    type Apply = (target: object, key: string) => void;
    const presence: Record<string, () => Apply> = {
      Optional: () => Optional() as unknown as Apply,
      Nullable: () => Nullable() as unknown as Apply,
      Default: () => Default('x') as unknown as Apply,
      RequiredIf: () => RequiredIf(() => true) as unknown as Apply,
    };

    /** Applies the decorators as `@First() @Second() key` does: bottom-up. */
    function decorate(className: string, names: readonly string[]): DtoClass {
      // eslint-disable-next-line @typescript-eslint/no-extraneous-class -- the fields are metadata
      const cls = class {};
      Object.defineProperty(cls, 'name', { value: className });
      for (const name of [...names].reverse()) presence[name]?.()(cls.prototype, 'a');
      return cls;
    }

    describe('accepts', () => {
      it('different presence decorators on different fields', () => {
        const cls = decorate('Presence_Fields', ['Optional']);
        expect(() => {
          (Default('x') as unknown as Apply)(cls.prototype as object, 'b');
        }).not.toThrow();
      });

      @Dto('Presence_ParentDefault')
      class Presence_ParentDefault {
        @Default('x') @Str({ max: 5 }) a!: string;
      }

      it('a subclass may use another presence decorator than its parent', () => {
        expect(() => {
          class Presence_ChildOptional extends Presence_ParentDefault {}
          (Optional() as unknown as Apply)(Presence_ChildOptional.prototype, 'a');
        }).not.toThrow();
      });
    });

    describe('rejects', () => {
      it.each([['Optional'], ['Nullable'], ['Default'], ['RequiredIf']])('@%s twice on one field', (name) => {
        expect(() => decorate('Presence_Twice', [name, name])).toThrow(
          `nest-zod-kit: 'Presence_Twice.a' has @${name} twice. Use one.`,
        );
      });

      it('@Default twice, written on a class', () => {
        expect(() => {
          @Dto(uniqueName('Presence_TwoDefaults'))
          class Presence_TwoDefaults {
            @Default('b') @Default('a') @Str({ max: 5 }) s!: string;
          }
          return Presence_TwoDefaults;
        }).toThrow("nest-zod-kit: 'Presence_TwoDefaults.s' has @Default twice. Use one.");
      });

      it.each<[string, string, string]>([
        ['Optional', 'Nullable', 'Optional and @Nullable'],
        ['Nullable', 'Optional', 'Optional and @Nullable'],
        ['Optional', 'Default', 'Optional and @Default'],
        ['Default', 'Optional', 'Optional and @Default'],
        ['Optional', 'RequiredIf', 'Optional and @RequiredIf'],
        ['RequiredIf', 'Optional', 'Optional and @RequiredIf'],
        ['Nullable', 'Default', 'Nullable and @Default'],
        ['Default', 'Nullable', 'Nullable and @Default'],
        ['Nullable', 'RequiredIf', 'Nullable and @RequiredIf'],
        ['RequiredIf', 'Nullable', 'Nullable and @RequiredIf'],
        ['Default', 'RequiredIf', 'Default and @RequiredIf'],
        ['RequiredIf', 'Default', 'Default and @RequiredIf'],
      ])('@%s() @%s() on one field, when the class is decorated', (upper, lower, names) => {
        expect(() => decorate('Presence_Pair', [upper, lower])).toThrow(
          `nest-zod-kit: 'Presence_Pair.a' combines @${names}. Use one.`,
        );
      });
    });

    describe('edge cases', () => {
      it('three at once: the error names the first two applied (the lowest two)', () => {
        expect(() => decorate('Presence_Three', ['RequiredIf', 'Default', 'Optional'])).toThrow(
          "nest-zod-kit: 'Presence_Three.a' combines @Optional and @Default. Use one.",
        );
      });
    });
  });

  describe('OpenAPI', () => {
    it.each<[Kind, boolean, boolean]>([
      ['required', true, false],
      ['@Optional', false, true],
      ['@Nullable', true, true],
      ['@Default', false, false],
      ['@RequiredIf(true)', false, true],
    ])('%s: required %s, nullable %s', (kind, isRequired, isNullable) => {
      const schema = jsonSchema(dtos[kind], dtos[kind].name);
      expect(schema.required?.includes('s') ?? false).toBe(isRequired);
      expect(schema.properties?.s?.nullable ?? false).toBe(isNullable);
    });

    it('@Default shows the default', () => {
      expect(jsonSchema(Presence_Default, 'Presence_Default').properties?.s).toEqual({
        type: 'string',
        minLength: 1,
        maxLength: 5,
        default: 'dflt',
      });
    });
  });

  describe('types', () => {
    class Presence_Other {
      flag!: boolean;
    }

    @Dto('Presence_Types')
    class Presence_Types {
      // @ts-expect-error @Optional needs `key?: T | null`
      @Optional() @Str({ max: 5 }) optionalButRequired!: string;
      // @ts-expect-error @Nullable needs `key: T | null`
      @Nullable() @Str({ max: 5 }) nullableButUndefined?: string;
      // @ts-expect-error @Default's value must fit the property
      @Default(1) @Str({ max: 5 }) wrongDefault!: string;
      // @ts-expect-error @RequiredIf needs `key?: T | null`
      @RequiredIf(() => true) @Str({ max: 5 }) requiredIfButRequired!: string;
      // @ts-expect-error the condition must take the decorated class
      @RequiredIf((o: Presence_Other) => o.flag) @Int() otherClass?: number | null;
      @RequiredIf((o: Presence_Types) => o.ok === 1) @Int() sameClass?: number | null;
      @Optional() @Int() ok?: number | null;
    }

    it('the property type must match the presence decorator', () => {
      expect(Presence_Types.name).toBe('Presence_Types');
    });
  });
});
