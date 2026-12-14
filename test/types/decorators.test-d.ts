import { describe, expectTypeOf, it } from 'vitest';
import type { ClassTarget } from '../../src/core/metadata.js';
import {
  ArrayOf,
  Bool,
  DateOnly,
  DateTime,
  Default,
  Doc,
  Dto,
  Email,
  Enum,
  type FieldDecorator,
  Field,
  Format,
  Int,
  Literal,
  Locale,
  Matches,
  Nested,
  Nullable,
  Num,
  ObjectId,
  oneOf,
  Optional,
  parseDto,
  PartialDto,
  QueryArray,
  QueryBool,
  QueryInt,
  RequiredIf,
  safeParseDto,
  type SchemaCarrier,
  schemaOf,
  Str,
  TimeZone,
  Url,
  Uuid,
  z,
} from '../../src/core/index.js';
import { uniqueName } from '../core/helpers.js';

/**
 * The instance type of a DTO class. (`InstanceType<typeof P>` is `any` for a `DtoClass`,
 * because its constructor takes `never[]`; see the report on DtoClass.)
 */
type Instance<C> = C extends abstract new (...args: never[]) => infer R ? R : never;

@Dto('T_Item')
class T_Item {
  @Str({ max: 10 }) name!: string;
  @Optional() @Int() qty?: number | null;
}

describe('presence decorators', () => {
  it('@Optional() needs `key?: T | null`', () => {
    @Dto(uniqueName('T_Optional'))
    class T_Optional {
      @Optional() @Str({ max: 5 }) ok?: string | null;
      @Optional() @Int() count?: number | null;
      // @ts-expect-error the property is not optional
      @Optional() @Str({ max: 5 }) notOptional!: string | null;
      // @ts-expect-error the property is not nullable
      @Optional() @Str({ max: 5 }) notNullable?: string;
      // @ts-expect-error neither optional nor nullable
      @Optional() @Str({ max: 5 }) plain!: string;
      // @ts-expect-error optional and nullable, but the wrong value type
      @Optional() @Int() wrongType?: string | null;
    }
    expectTypeOf<T_Optional['ok']>().toEqualTypeOf<string | null | undefined>();
    expectTypeOf<T_Optional['count']>().toEqualTypeOf<number | null | undefined>();
  });

  it('@Nullable() needs `key: T | null`', () => {
    @Dto(uniqueName('T_Nullable'))
    class T_Nullable {
      @Nullable() @Str({ max: 5 }) ok!: string | null;
      // @ts-expect-error the property is not nullable
      @Nullable() @Str({ max: 5 }) plain!: string;
    }
    expectTypeOf<T_Nullable['ok']>().toEqualTypeOf<string | null>();
  });

  it('@Nullable() rejects an optional key (`key?: T | null` is @Optional)', () => {
    @Dto(uniqueName('T_NullableOptional'))
    class T_NullableOptional {
      @Nullable() @Str({ max: 5 }) ok!: string | null;
      // @ts-expect-error optional: use @Optional()
      @Nullable() @Str({ max: 5 }) optional?: string | null;
      // @ts-expect-error optional without null
      @Nullable() @Str({ max: 5 }) undefinedOnly?: string;
      // @ts-expect-error `| undefined` written out is optional too
      @Nullable() @Str({ max: 5 }) explicitUndefined!: string | null | undefined;
    }
    expectTypeOf<T_NullableOptional['ok']>().toEqualTypeOf<string | null>();
  });

  it('@Default rejects an optional or nullable key: the parsed value is never missing or null', () => {
    @Dto(uniqueName('T_DefaultPresence'))
    class T_DefaultPresence {
      @Default('a') @Str({ max: 5 }) ok!: string;
      // @ts-expect-error optional and nullable
      @Default('a') @Str({ max: 5 }) optionalNullable?: string | null;
      // @ts-expect-error optional, without null
      @Default('a') @Str({ max: 5 }) optional?: string;
      // @ts-expect-error nullable, not optional
      @Default('a') @Str({ max: 5 }) nullable!: string | null;
    }
    expectTypeOf<T_DefaultPresence['ok']>().toEqualTypeOf<string>();
  });

  it('two presence decorators on one field are a compile error where the types tell them apart', () => {
    @Dto(uniqueName('T_PresencePairs'))
    class T_PresencePairs {
      // @ts-expect-error @Optional needs `key?:`, which @Default rejects
      @Optional() @Default('a') @Str({ max: 5 }) optionalDefault?: string | null;
      // @ts-expect-error @Nullable needs `| null`, which @Default rejects
      @Nullable() @Default('a') @Str({ max: 5 }) nullableDefault!: string | null;
      // @ts-expect-error @RequiredIf needs `key?:`, which @Default rejects
      @RequiredIf(() => true) @Default('a') @Str({ max: 5 }) requiredIfDefault?: string | null;
      // @ts-expect-error @Optional needs `key?:`, which @Nullable rejects
      @Optional() @Nullable() @Str({ max: 5 }) optionalNullable?: string | null;
      // @ts-expect-error @RequiredIf needs `key?:`, which @Nullable rejects
      @RequiredIf(() => true) @Nullable() @Str({ max: 5 }) requiredIfNullable?: string | null;
      // Both need `key?: T | null`: only the decoration-time check catches this pair.
      @Optional() @RequiredIf(() => true) @Str({ max: 5 }) optionalRequiredIf?: string | null;
    }
    expectTypeOf<T_PresencePairs['optionalRequiredIf']>().toEqualTypeOf<string | null | undefined>();
  });

  it('@Default(value) must match the property type', () => {
    @Dto(uniqueName('T_Default'))
    class T_Default {
      @Default('applied') @Str({ max: 20 }) status!: string;
      @Default(1) @Int() page!: number;
      @Default(false) @Bool() archived!: boolean;
      @Default(1) @QueryInt() limit!: number;
      @Default('draft') @Enum(['draft', 'live']) state!: 'draft' | 'live';
      // @ts-expect-error number default on a string
      @Default(1) @Str({ max: 5 }) wrong!: string;
      // @ts-expect-error string default on a boolean
      @Default('false') @Bool() flag!: boolean;
      // @ts-expect-error a default outside a literal union (`V` is inferred as the literal `'gone'`)
      @Default('gone') @Enum(['draft', 'live']) gone!: 'draft' | 'live';
    }
    expectTypeOf<T_Default['page']>().toEqualTypeOf<number>();
    expectTypeOf<T_Default['state']>().toEqualTypeOf<'draft' | 'live'>();
  });

  it('@Default(value) infers the value as written (`const`) and checks it against the property', () => {
    @Dto(uniqueName('T_DefaultConst'))
    class T_DefaultConst {
      @Default('draft') @Enum(['draft', 'live']) state!: 'draft' | 'live';
      @Default('applied') @Str({ max: 20 }) wide!: string;
      @Default(['x']) @ArrayOf(Str({ max: 5 }), { max: 3 }) tags!: string[];
      @Default([]) @ArrayOf(Str({ max: 5 }), { max: 3 }) empty!: string[];
      @Default(['a']) @ArrayOf(Enum(['a', 'b']), { max: 2 }) modes!: ('a' | 'b')[];
      @Default(true) @Bool() flag!: boolean;
      @Default(1) @Num() amount!: number;
      @Default(false) @QueryBool() remote!: boolean;
      // @ts-expect-error a literal outside the union
      @Default('LIVE') @Enum(['draft', 'live']) upper!: 'draft' | 'live';
      // @ts-expect-error an array item outside the union
      @Default(['c']) @ArrayOf(Enum(['a', 'b']), { max: 2 }) badModes!: ('a' | 'b')[];
      // @ts-expect-error a number inside a string array
      @Default(['x', 1]) @ArrayOf(Str({ max: 5 }), { max: 3 }) mixed!: string[];
      // @ts-expect-error `false` does not fit `true`
      @Default(false) @Literal(true) onlyTrue!: true;
      // @ts-expect-error a null default: use @Optional() or @Nullable() instead
      @Default(null) @Str({ max: 5 }) none!: string | null;
      // @ts-expect-error a string default on a number
      @Default('1') @QueryInt() page!: number;
    }
    expectTypeOf<T_DefaultConst['tags']>().toEqualTypeOf<string[]>();
  });
});

describe('type decorators', () => {
  it('required options', () => {
    // @ts-expect-error max is required
    Str({});
    // @ts-expect-error max is required
    Str({ min: 1 });
    // @ts-expect-error max is required
    Matches(/x/, {});
    // @ts-expect-error max is required
    QueryArray(Str({ max: 1 }), {});
    // @ts-expect-error the regex is required
    Matches({ max: 1 });
  });

  it('option types', () => {
    // @ts-expect-error max is a number
    Str({ max: '5' });
    // @ts-expect-error not a normalization form
    Str({ max: 5, normalize: 'NFX' });
    // @ts-expect-error not a UUID version
    Uuid({ version: 'v9' });
    // @ts-expect-error protocols is a list
    Url({ protocols: 'https' });
    // @ts-expect-error decimals is a number
    Num({ decimals: '2' });
    // @ts-expect-error offset is a boolean
    DateTime({ offset: 'yes' });
    // @ts-expect-error truthy is a list of strings
    QueryBool({ truthy: [1] });
    // @ts-expect-error error is a string
    Int({ error: 1 });
    // @ts-expect-error message is a string or a per-locale record
    Email({ error: 'X', message: 1 });
    // @ts-expect-error unknown option
    TimeZone({ max: 5 });
    // @ts-expect-error description is a string
    Doc({ description: 1 });
    DateOnly({ min: 'now', max: '2030-01-01' });
    Locale({ error: 'BAD_LANG', message: { en: 'Bad', bn: 'ভুল' } });
  });

  it('a decorator only fits a property of its value type', () => {
    @Dto(uniqueName('T_Mismatch'))
    class T_Mismatch {
      // @ts-expect-error string decorator on a number
      @Str({ max: 5 }) age!: number;
      // @ts-expect-error number decorator on a string
      @Int() name!: string;
      // @ts-expect-error number decorator on a string
      @Num() price!: string;
      // @ts-expect-error boolean decorator on a string
      @Bool() flag!: string;
      // @ts-expect-error string decorator on a boolean
      @Email() remote!: boolean;
      // @ts-expect-error string decorator on a Date
      @DateTime() at!: Date;
      // @ts-expect-error boolean decorator on a string
      @QueryBool() query!: string;
      // @ts-expect-error number[] decorator on a string[]
      @QueryArray(QueryInt(), { max: 3 }) ids!: string[];
      // @ts-expect-error a list decorator on a single value
      @QueryArray(Str({ max: 3 }), { max: 3 }) one!: string;
      @QueryBool() archived!: boolean;
      @DateOnly() day!: string;
      @Url() site!: string;
      @Format('ipv4') ip!: string;
      @TimeZone() zone!: string;
      @Locale() locale!: string;
      @Uuid() id!: string;
    }
    expectTypeOf<T_Mismatch['ids']>().toEqualTypeOf<string[]>();
  });

  it('value types of decorators', () => {
    expectTypeOf(Str({ max: 5 })).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(Matches(/x/, { max: 5 })).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(Email()).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(Url()).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(Uuid()).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(Format('jwt')).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(TimeZone()).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(Locale()).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(Int()).toEqualTypeOf<FieldDecorator<number>>();
    expectTypeOf(Num()).toEqualTypeOf<FieldDecorator<number>>();
    expectTypeOf(Bool()).toEqualTypeOf<FieldDecorator<boolean>>();
    expectTypeOf(DateOnly()).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(DateTime()).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(QueryBool()).toEqualTypeOf<FieldDecorator<boolean>>();
    expectTypeOf(QueryInt()).toEqualTypeOf<FieldDecorator<number>>();
    expectTypeOf(QueryArray(QueryInt(), { max: 3 })).toEqualTypeOf<FieldDecorator<number[]>>();
    expectTypeOf(QueryArray(z.string(), { max: 3 })).toEqualTypeOf<FieldDecorator<string[]>>();
    expectTypeOf(QueryArray(Enum(['a', 'b']), { max: 3 })).toEqualTypeOf<FieldDecorator<('a' | 'b')[]>>();
  });

  it('the extend callback gets the built schema and sets the value type', () => {
    expectTypeOf(Str({ max: 5 }, (s) => s.transform((v) => v.length))).toEqualTypeOf<FieldDecorator<number>>();
    expectTypeOf(Str({ max: 5 }, (s) => s.toLowerCase())).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(Int({}, (n) => n.nullable())).toEqualTypeOf<FieldDecorator<number | null>>();
    expectTypeOf(Int({}, (n) => n.transform(String))).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(Num({}, (n) => n.positive())).toEqualTypeOf<FieldDecorator<number>>();
    expectTypeOf(Email({}, (s) => s.endsWith('.bd'))).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(Bool({}, (b) => b.transform((v) => (v ? 1 : 0)))).toEqualTypeOf<FieldDecorator<0 | 1>>();
    expectTypeOf(DateOnly({}, (d) => d.transform((v) => new Date(v)))).toEqualTypeOf<FieldDecorator<Date>>();
    expectTypeOf(QueryBool({}, (b) => b.refine((v) => v))).toEqualTypeOf<FieldDecorator<boolean>>();
    expectTypeOf(QueryArray(QueryInt(), { max: 3 }, (a) => a.transform((v) => new Set(v)))).toEqualTypeOf<
      FieldDecorator<Set<number>>
    >();
    expectTypeOf(Literal(1, {}, (l) => l.or(z.literal(2)))).toEqualTypeOf<FieldDecorator<1 | 2>>();
    expectTypeOf(Enum(['x', 'y'], {}, (e) => e.exclude(['y']))).toEqualTypeOf<FieldDecorator<'x'>>();
    Str({ max: 5 }, (s) => {
      expectTypeOf(s).toEqualTypeOf<z.ZodString>();
      return s;
    });
    Int({}, (n) => {
      expectTypeOf(n).toEqualTypeOf<z.ZodInt>();
      return n;
    });
  });

  it('a transformed value type must fit the property', () => {
    @Dto(uniqueName('T_Transformed'))
    class T_Transformed {
      @Str({ max: 5 }, (s) => s.transform((v) => v.length)) length!: number;
      // @ts-expect-error the transform outputs a number, not a string
      @Str({ max: 5 }, (s) => s.transform((v) => v.length)) text!: string;
    }
    expectTypeOf<T_Transformed['length']>().toEqualTypeOf<number>();
  });
});

describe('inference', () => {
  it('ArrayOf(() => Item) infers Item[]', () => {
    expectTypeOf(ArrayOf(() => T_Item, { max: 3 })).toEqualTypeOf<FieldDecorator<T_Item[]>>();
    expectTypeOf(ArrayOf(Str({ max: 3 }), { max: 3 })).toEqualTypeOf<FieldDecorator<string[]>>();

    @Dto(uniqueName('T_Order'))
    class T_Order {
      @ArrayOf(() => T_Item, { max: 3 }) items!: T_Item[];
      // @ts-expect-error items are T_Item, not string
      @ArrayOf(() => T_Item, { max: 3 }) wrong!: string[];
    }
    expectTypeOf<T_Order['items']>().toEqualTypeOf<T_Item[]>();
  });

  it('PartialDto(X) makes every prop `?: T | null`', () => {
    expectTypeOf<Instance<ReturnType<typeof PartialDto<T_Item>>>>().toEqualTypeOf<{
      name?: string | null;
      qty?: number | null;
    }>();

    @Dto(uniqueName('T_UpdateItem'))
    class T_UpdateItem extends PartialDto(T_Item) {
      @Int() version!: number;
    }
    expectTypeOf<T_UpdateItem['name']>().toEqualTypeOf<string | null | undefined>();
    expectTypeOf<T_UpdateItem['qty']>().toEqualTypeOf<number | null | undefined>();
    expectTypeOf<T_UpdateItem['version']>().toEqualTypeOf<number>();
  });

  it('Enum infers the union', () => {
    expectTypeOf(Enum(['a', 'b'] as const)).toEqualTypeOf<FieldDecorator<'a' | 'b'>>();
    expectTypeOf(Enum(['a', 'b'])).toEqualTypeOf<FieldDecorator<'a' | 'b'>>();
    expectTypeOf(Enum(['only'])).toEqualTypeOf<FieldDecorator<'only'>>();
    enum Mode {
      Remote = 'remote',
      Onsite = 'onsite',
    }
    enum Level {
      Low,
      High,
    }
    // The union of the members; mutually assignable with `Mode` (see the class below).
    expectTypeOf(Enum(Mode)).toEqualTypeOf<FieldDecorator<Mode.Remote | Mode.Onsite>>();
    expectTypeOf(Enum(Level)).toEqualTypeOf<FieldDecorator<Level.Low | Level.High>>();
    expectTypeOf(Enum({ S: 'small', L: 'large' } as const)).toEqualTypeOf<FieldDecorator<'small' | 'large'>>();
    // @ts-expect-error an empty tuple has no values
    Enum([]);
    // @ts-expect-error values are strings
    Enum([1, 2]);

    @Dto(uniqueName('T_Enum'))
    class T_Enum {
      @Enum(['draft', 'published']) status!: 'draft' | 'published';
      @Optional() @Enum(Mode) mode?: Mode | null;
      @Optional() @Enum(Level) level?: Level | null;
      @Enum(['draft', 'published']) wide!: string;
      // @ts-expect-error 'archived' is not a value of the enum
      @Enum(['draft', 'published']) wrong!: 'draft' | 'archived';
      // @ts-expect-error a string enum on a number
      @Enum(['1', '2']) count!: number;
    }
    expectTypeOf<T_Enum['status']>().toEqualTypeOf<'draft' | 'published'>();
  });

  it('Literal infers the literal type', () => {
    expectTypeOf(Literal('text')).toEqualTypeOf<FieldDecorator<'text'>>();
    expectTypeOf(Literal(42)).toEqualTypeOf<FieldDecorator<42>>();
    expectTypeOf(Literal(true)).toEqualTypeOf<FieldDecorator<true>>();
    expectTypeOf(Literal(false)).toEqualTypeOf<FieldDecorator<false>>();
    // @ts-expect-error null is not a literal value here
    Literal(null);
  });

  it('Format names are a closed union', () => {
    Format('sha256_base64url');
    Format('md5_hex');
    Format('cuid');
    Format('cuid2');
    // @ts-expect-error unknown format name
    Format('ipv5');
    // @ts-expect-error unknown hash algorithm
    Format('sha3_hex');
    // @ts-expect-error unknown hash encoding
    Format('sha256_base32');
  });
});

describe('@Default with a tuple', () => {
  it('checks each position: a wrong default for a tuple does not compile', () => {
    @Dto(uniqueName('T_DefaultTuple'))
    class T_DefaultTuple {
      @Default(['a', 1]) @Field(z.tuple([z.string(), z.number()])) pair!: [string, number];
      // @ts-expect-error the second position is a number, not a string
      @Default(['a', 'a']) @Field(z.tuple([z.string(), z.number()])) wrong!: [string, number];
      // @ts-expect-error one position short
      @Default(['a']) @Field(z.tuple([z.string(), z.number()])) short!: [string, number];
      @Default([]) @Field(z.tuple([])) empty!: [];
      @Default(['a', 'b']) @ArrayOf(Str({ max: 3 }), { max: 3 }) list!: string[];
    }
    expectTypeOf<T_DefaultTuple['pair']>().toEqualTypeOf<[string, number]>();
  });
});

describe('oneOf: the key must be a field of every variant', () => {
  class T_OneText {
    @Literal('text') type!: 'text';
    @Str({ max: 5 }) body!: string;
  }
  class T_OneList {
    @Literal('list') type!: 'list';
    @ArrayOf(Str({ max: 5 }), { max: 3 }) items!: string[];
  }

  it('a key every variant has compiles; a typo or a key of one variant only does not', () => {
    expectTypeOf(oneOf('type', [T_OneText, T_OneList])).toEqualTypeOf<SchemaCarrier<T_OneText | T_OneList>>();
    // @ts-expect-error a typo in the key
    oneOf('tpye', [T_OneText, T_OneList]);
    // @ts-expect-error `body` is a field of T_OneText only
    oneOf('body', [T_OneText, T_OneList]);
  });
});

describe('ClassTarget: what class decorators can be put on', () => {
  it('any class, also one with a protected or private constructor; T is what it makes', () => {
    class Open {
      a = 1;
    }
    class Guarded {
      protected constructor(readonly a: number) {}
    }
    class Hidden {
      private constructor(readonly a: number) {}
    }
    expectTypeOf(Open).toExtend<ClassTarget<Open>>();
    expectTypeOf(Guarded).toExtend<ClassTarget<Guarded>>();
    expectTypeOf(Hidden).toExtend<ClassTarget<{ a: number }>>();
    expectTypeOf(Open).not.toExtend<ClassTarget<{ b: string }>>();
    expectTypeOf({ a: 1 }).not.toExtend<ClassTarget>();
  });
});

// AUDIT5-types #8: `unknown` and `any` hold `null`, so `@Nullable()` fits them (as `@Optional()` does).
describe('@Nullable() on unknown and any', () => {
  it('compiles', () => {
    @Dto(uniqueName('T_NullableUnknown'))
    class T_NullableUnknown {
      @Nullable() @Field(z.json()) json!: unknown;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the case under test
      @Nullable() @Field(z.json()) loose!: any;
    }
    expectTypeOf<T_NullableUnknown['json']>().toBeUnknown();
  });
});

// AUDIT5-decorators #10: `uniqueBy` names a field of the items.
describe('ArrayOf uniqueBy: a key of the item type', () => {
  it('a field of the item compiles; a typo, or any key on items that are not objects, does not', () => {
    @Dto(uniqueName('T_Unique'))
    class T_Unique {
      @ArrayOf(() => T_Item, { max: 5, uniqueBy: 'name' }) byName!: T_Item[];
      @ArrayOf(z.object({ id: z.string() }), { max: 5, uniqueBy: 'id' }) byId!: { id: string }[];
      // @ts-expect-error a typo: T_Item has no field `nmae`
      @ArrayOf(() => T_Item, { max: 5, uniqueBy: 'nmae' }) typo!: T_Item[];
      // @ts-expect-error strings have no fields to compare by
      @ArrayOf(Str({ max: 5 }), { max: 5, uniqueBy: 'id' }) tags!: string[];
    }
    expectTypeOf<T_Unique['byName']>().toEqualTypeOf<T_Item[]>();
  });
});

// Decision 5: a decorator takes the schema of what a handler returns, `{ response }`.
describe('{ response }: the response schema of a field', () => {
  it('every decorator with an extend callback takes it, as Field and customField do', () => {
    const response = z.number().nullable();
    expectTypeOf(Str({ max: 5, response }, (s) => s.transform(Number))).toEqualTypeOf<FieldDecorator<number>>();
    expectTypeOf(Matches(/a/, { max: 5, response })).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(Email({ response })).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(Url({ response })).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(Uuid({ response })).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(Format('ipv4', { response })).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(TimeZone({ response })).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(Locale({ response })).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(ObjectId({ response })).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(Int({ response })).toEqualTypeOf<FieldDecorator<number>>();
    expectTypeOf(Num({ response })).toEqualTypeOf<FieldDecorator<number>>();
    expectTypeOf(Bool({ response })).toEqualTypeOf<FieldDecorator<boolean>>();
    expectTypeOf(Enum(['a'], { response })).toEqualTypeOf<FieldDecorator<'a'>>();
    expectTypeOf(Literal('a', { response })).toEqualTypeOf<FieldDecorator<'a'>>();
    expectTypeOf(DateOnly({ response })).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(DateTime({ response })).toEqualTypeOf<FieldDecorator<string>>();
    expectTypeOf(QueryInt({ response })).toEqualTypeOf<FieldDecorator<number>>();
    expectTypeOf(QueryBool({ response })).toEqualTypeOf<FieldDecorator<boolean>>();
    expectTypeOf(QueryArray(QueryInt(), { max: 3, response })).toEqualTypeOf<FieldDecorator<number[]>>();
    expectTypeOf(ArrayOf(Int(), { max: 3, response })).toEqualTypeOf<FieldDecorator<number[]>>();
    expectTypeOf(Field(z.string().transform(Number), { response: z.number() })).toEqualTypeOf<FieldDecorator<number>>();
  });

  it('it must be a zod schema', () => {
    // @ts-expect-error not a zod schema
    Str({ max: 5, response: 'number' });
  });
});

// Decision 4: the depth limit belongs to the root DTO (`@Dto`) and the parse, not to `@Nested`.
describe('maxDepth', () => {
  it('@Dto, safeParseDto and parseDto take it; @Nested and @ArrayOf do not', () => {
    @Dto(uniqueName('T_Depth'), { maxDepth: 8, description: 'A tree' })
    class T_Depth {
      @Optional() @Nested(() => T_Depth) parent?: T_Depth | null;
      // @ts-expect-error the limit is the root DTO's, not a field's
      @Optional() @Nested(() => T_Depth, { maxDepth: 3 }) other?: T_Depth | null;
      // @ts-expect-error nor an array's
      @ArrayOf(() => T_Depth, { max: 3, maxDepth: 3 }) children!: T_Depth[];
    }
    expectTypeOf(safeParseDto(T_Depth, {}, { maxDepth: 4 })).toEqualTypeOf<ReturnType<typeof safeParseDto<T_Depth>>>();
    expectTypeOf(parseDto(T_Depth, {}, { maxDepth: 4, errors: 'all' })).toEqualTypeOf<T_Depth>();
    // @ts-expect-error maxDepth is a number
    Dto('X', { maxDepth: '8' });
  });
});

// AUDIT5-types #4: a DTO with a protected or private constructor can be used, not only declared.
describe('a DTO with a protected constructor', () => {
  @Dto('T_Guarded')
  class T_Guarded {
    @Str({ max: 5 }) name!: string;
    protected constructor() {
      // Only the package reads the class; nothing constructs it.
    }
  }

  it('works with schemaOf, parseDto, safeParseDto, @Nested, @ArrayOf and oneOf', () => {
    expectTypeOf(schemaOf(T_Guarded)).toEqualTypeOf<z.ZodType<T_Guarded>>();
    expectTypeOf(schemaOf(T_Guarded, 'response')).toEqualTypeOf<z.ZodType<T_Guarded>>();
    expectTypeOf(parseDto(T_Guarded, {})).toEqualTypeOf<T_Guarded>();
    const result = safeParseDto(T_Guarded, {});
    if (result.success) expectTypeOf(result.data).toEqualTypeOf<T_Guarded>();
    @Dto(uniqueName('T_GuardedHost'))
    class T_GuardedHost {
      @Nested(() => T_Guarded) one!: T_Guarded;
      @ArrayOf(() => T_Guarded, { max: 3 }) many!: T_Guarded[];
    }
    expectTypeOf<T_GuardedHost['one']>().toEqualTypeOf<T_Guarded>();
  });

  it('works as a oneOf variant', () => {
    class T_GuardedVariant {
      @Literal('g') type!: 'g';
      private constructor() {
        // Only the package reads the class; nothing constructs it.
      }
    }
    expectTypeOf(oneOf('type', [T_GuardedVariant])).toEqualTypeOf<SchemaCarrier<T_GuardedVariant>>();
  });
});
