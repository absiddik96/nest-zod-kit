import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import {
  ArrayOf,
  Bool,
  Default,
  Dto,
  Enum,
  Literal,
  Nullable,
  oneOf,
  Optional,
  schemaOf,
  Str,
  z,
} from '../../../src/core/index.js';
import { fail, ok, prop, respond, respondFail, uniqueName } from '../helpers.js';

const BOOLEAN = { code: 'INVALID_TYPE', params: { expected: 'boolean' } };

describe('@Bool', () => {
  @Dto('Sc_Bool')
  class Sc_Bool {
    @Bool() remote!: boolean;
    @Default(false) @Bool() archived!: boolean;
    @Optional() @Bool({}, (b) => b.refine((v) => v, 'MUST_ACCEPT')) terms?: boolean | null;
    @Optional() @Bool({}, (b) => b.transform((v) => (v ? 'yes' : 'no'))) word?: string | null;
    @Optional() @Bool({ error: 'SC_BAD_FLAG' }) custom?: boolean | null;
    @Nullable() @Bool() nullable!: boolean | null;
  }
  const valid = { remote: true, nullable: false };

  describe('accepts', () => {
    it.each([true, false])('%j', (remote) => {
      expect(ok(Sc_Bool, { ...valid, remote })).toEqual({ remote, nullable: false, archived: false });
    });
    it('every field set', () => {
      expect(ok(Sc_Bool, { ...valid, archived: true, terms: true, word: false, custom: false })).toEqual({
        remote: true,
        nullable: false,
        archived: true,
        terms: true,
        word: 'no',
        custom: false,
      });
    });
  });

  describe('rejects', () => {
    it.each<[unknown]>([['true'], ['false'], [1], [0], ['1'], ['yes'], [[true]], [{}], [Number.NaN]])(
      '%j → INVALID_TYPE',
      (remote) => {
        expect(fail(Sc_Bool, { ...valid, remote })).toEqual([{ field: 'remote', ...BOOLEAN }]);
      },
    );
    it('a custom error replaces INVALID_TYPE', () => {
      expect(fail(Sc_Bool, { ...valid, custom: 'true' })).toEqual([
        { field: 'custom', code: 'SC_BAD_FLAG', params: { expected: 'boolean' } },
      ]);
    });
  });

  describe('edge cases', () => {
    it('the extend callback narrows', () => {
      expect(fail(Sc_Bool, { ...valid, terms: false })).toEqual([{ field: 'terms', code: 'MUST_ACCEPT' }]);
    });
    it.each<[string, unknown]>([
      ['missing', undefined],
      ['null', null],
      ['""', ''],
      ['whitespace', ' '],
    ])('required: %s → REQUIRED', (_, remote) => {
      expect(fail(Sc_Bool, { ...valid, remote })).toEqual([{ field: 'remote', code: 'REQUIRED' }]);
    });
    it.each([undefined, null, '', '  '])('default: %j → false', (archived) => {
      expect(ok(Sc_Bool, { ...valid, archived }).archived).toBe(false);
    });
    it.each([null, '', ' '])('optional: %j → null', (terms) => {
      expect(ok(Sc_Bool, { ...valid, terms }).terms).toBeNull();
    });
    it('nullable: the key must be present', () => {
      expect(fail(Sc_Bool, { remote: true })).toEqual([{ field: 'nullable', code: 'REQUIRED' }]);
      expect(ok(Sc_Bool, { remote: true, nullable: '' }).nullable).toBeNull();
    });
  });

  describe('OpenAPI', () => {
    it.each<[keyof Sc_Bool, object]>([
      ['remote', { type: 'boolean' }],
      ['archived', { type: 'boolean', default: false }],
      ['terms', { type: 'boolean', nullable: true }],
    ])('%s → %j', (key, schema) => {
      expect(prop(Sc_Bool, 'Sc_Bool', key)).toEqual(schema);
    });
  });
});

enum WorkMode {
  Remote = 'remote',
  Onsite = 'onsite',
}
enum Level {
  Low,
  High,
}
/** Mixed string and number values, as an `as const` object (a mixed TS enum is a lint error). */
const Mixed = { A: 'a', B: 2 } as const;
const Size = { S: 'small', L: 'large' } as const;

describe('@Enum', () => {
  @Dto('Sc_Enum')
  class Sc_Enum {
    @Enum(['draft', 'published']) status!: 'draft' | 'published';
    @Optional() @Enum(WorkMode) mode?: WorkMode | null;
    @Optional() @Enum(Level) level?: Level | null;
    @Optional() @Enum(Mixed) mixed?: 'a' | 2 | null;
    @Optional() @Enum(Size, { error: 'SC_BAD_SIZE' }) size?: 'small' | 'large' | null;
    @Nullable() @Enum(['a', 'b']) pick!: 'a' | 'b' | null;
    @Optional() @Enum(['x', 'y'], {}, (e) => e.exclude(['y'])) onlyX?: 'x' | null;
    @Default('draft') @Enum(['draft', 'live']) withDefault!: 'draft' | 'live';
  }
  const valid = { status: 'draft', pick: 'a' };

  describe('accepts', () => {
    it.each<[keyof Sc_Enum, unknown]>([
      ['status', 'draft'],
      ['status', 'published'],
      ['mode', 'remote'],
      ['mode', WorkMode.Onsite],
      ['level', 0],
      ['level', Level.High],
      ['mixed', 'a'],
      ['mixed', 2],
      ['size', 'small'],
      ['size', 'large'],
      ['pick', 'b'],
      ['onlyX', 'x'],
      ['withDefault', 'live'],
    ])('%s = %j', (key, value) => {
      expect(ok(Sc_Enum, { ...valid, [key]: value })[key]).toBe(value);
    });
  });

  describe('rejects', () => {
    it.each<[keyof Sc_Enum, unknown, (string | number)[]]>([
      ['status', 'Draft', ['draft', 'published']],
      ['status', 'DRAFT', ['draft', 'published']],
      ['status', ' draft', ['draft', 'published']],
      ['status', 'draft ', ['draft', 'published']],
      ['status', 'archived', ['draft', 'published']],
      ['status', 0, ['draft', 'published']],
      ['status', ['draft'], ['draft', 'published']],
      ['status', true, ['draft', 'published']],
      ['mode', 'Remote', ['remote', 'onsite']],
      ['mode', 'Onsite', ['remote', 'onsite']],
      ['level', 'Low', [0, 1]],
      ['level', 'High', [0, 1]],
      ['level', '0', [0, 1]],
      ['level', 2, [0, 1]],
      ['level', 0.5, [0, 1]],
      ['mixed', 'A', ['a', 2]],
      ['mixed', 'B', ['a', 2]],
      ['mixed', '2', ['a', 2]],
      ['pick', 'c', ['a', 'b']],
      ['onlyX', 'y', ['x']],
    ])('%s = %j → INVALID_OPTION %j', (key, value, options) => {
      expect(fail(Sc_Enum, { ...valid, [key]: value })).toEqual([
        { field: key, code: 'INVALID_OPTION', params: { options } },
      ]);
    });
    it('a custom error replaces INVALID_OPTION', () => {
      expect(fail(Sc_Enum, { ...valid, size: 'medium' })).toEqual([
        { field: 'size', code: 'SC_BAD_SIZE', params: { options: ['small', 'large'] } },
      ]);
    });
    it('the keys of an as-const object are not values', () => {
      expect(fail(Sc_Enum, { ...valid, size: 'S' })).toEqual([
        { field: 'size', code: 'SC_BAD_SIZE', params: { options: ['small', 'large'] } },
      ]);
    });
  });

  describe('edge cases', () => {
    it.each<[string, unknown]>([
      ['missing', undefined],
      ['null', null],
      ['""', ''],
      ['whitespace', '  '],
    ])('required: %s → REQUIRED', (_, status) => {
      expect(fail(Sc_Enum, { ...valid, status })).toEqual([{ field: 'status', code: 'REQUIRED' }]);
    });
    it.each([null, '', ' '])('optional: %j → null', (mode) => {
      expect(ok(Sc_Enum, { ...valid, mode }).mode).toBeNull();
    });
    it('nullable: the key must be present, blank becomes null', () => {
      expect(fail(Sc_Enum, { status: 'draft' })).toEqual([{ field: 'pick', code: 'REQUIRED' }]);
      expect(ok(Sc_Enum, { status: 'draft', pick: '' }).pick).toBeNull();
    });
    it.each([undefined, null, ''])('default: %j → draft', (withDefault) => {
      expect(ok(Sc_Enum, { ...valid, withDefault }).withDefault).toBe('draft');
    });
    it.each<[string, unknown]>([
      ['an empty tuple', []],
      ['an empty object', {}],
    ])('%s throws at declaration', (_, values) => {
      expect(() => Enum(values as never)).toThrow('nest-zod-kit: @Enum: values must not be empty.');
    });
  });

  describe('OpenAPI', () => {
    it.each<[keyof Sc_Enum, object]>([
      ['status', { type: 'string', enum: ['draft', 'published'] }],
      ['mode', { type: 'string', enum: ['remote', 'onsite'], nullable: true }],
      ['size', { type: 'string', enum: ['small', 'large'], nullable: true }],
      ['withDefault', { type: 'string', enum: ['draft', 'live'], default: 'draft' }],
    ])('%s → %j', (key, schema) => {
      expect(prop(Sc_Enum, 'Sc_Enum', key)).toEqual(schema);
    });
    it('a numeric enum lists its numbers', () => {
      expect(prop(Sc_Enum, 'Sc_Enum', 'level')).toMatchObject({ type: 'number', enum: [0, 1] });
    });
  });
});

describe('@Literal', () => {
  @Dto('Sc_Text')
  class Sc_Text {
    @Literal('text') type!: 'text';
    @Str({ max: 10 }) body!: string;
  }
  @Dto('Sc_Count')
  class Sc_Count {
    @Literal('count') type!: 'count';
    @Literal(1, {}, (l) => l.or(z.literal(2))) n!: 1 | 2;
  }
  @Dto('Sc_Literal')
  class Sc_Literal {
    @Literal(true) agree!: true;
    @Optional() @Literal(false) off?: false | null;
    @Optional() @Literal(42, { error: 'SC_NOT_42' }) answer?: 42 | null;
    @Optional() @Literal('') empty?: '' | null;
    @ArrayOf(oneOf('type', [Sc_Text, Sc_Count]), { max: 2 }) blocks!: (Sc_Text | Sc_Count)[];
  }
  const valid = { agree: true, blocks: [] };

  describe('accepts', () => {
    it('the exact values', () => {
      expect(ok(Sc_Literal, { ...valid, off: false, answer: 42 })).toEqual({ ...valid, off: false, answer: 42 });
    });
    it('works as a oneOf discriminator', () => {
      const blocks = [
        { type: 'text', body: 'hi' },
        { type: 'count', n: 2 },
      ];
      expect(ok(Sc_Literal, { ...valid, blocks }).blocks).toEqual(blocks);
    });
    it.each([1, 2])('extend with .or(): n = %j', (n) => {
      expect(ok(Sc_Count, { type: 'count', n }).n).toBe(n);
    });
  });

  describe('rejects', () => {
    it.each<[keyof Sc_Literal, unknown, string[]]>([
      ['agree', false, ['true']],
      ['agree', 'true', ['true']],
      ['agree', 1, ['true']],
      ['off', true, ['false']],
      ['off', 0, ['false']],
    ])('%s = %j → INVALID_OPTION %j', (key, value, options) => {
      expect(fail(Sc_Literal, { ...valid, [key]: value })).toEqual([
        { field: key, code: 'INVALID_OPTION', params: { options } },
      ]);
    });
    it.each([41, '42', 42.5])('a custom error: answer = %j', (answer) => {
      expect(fail(Sc_Literal, { ...valid, answer })).toEqual([
        { field: 'answer', code: 'SC_NOT_42', params: { options: [42] } },
      ]);
    });
    it('a wrong discriminator and a wrong variant field', () => {
      expect(fail(Sc_Literal, { ...valid, blocks: [{ type: 'list' }, { type: 'count', n: 3 }] })).toEqual([
        { field: 'blocks.0.type', code: 'INVALID_OPTION', params: { options: ['text', 'count'] } },
        // `.or()` makes a plain union, which reports the union, not the literals.
        { field: 'blocks.1.n', code: 'INVALID_TYPE', params: { expected: 'union' } },
      ]);
    });
  });

  describe('edge cases', () => {
    it.each<[string, unknown]>([
      ['missing', undefined],
      ['null', null],
      ['""', ''],
    ])('required: %s → REQUIRED', (_, agree) => {
      expect(fail(Sc_Literal, { ...valid, agree })).toEqual([{ field: 'agree', code: 'REQUIRED' }]);
    });
    it.each([null, '', ' '])('optional: %j → null', (answer) => {
      expect(ok(Sc_Literal, { ...valid, answer }).answer).toBeNull();
    });
    it('an empty-string literal under @Optional reads "" as null', () => {
      expect(ok(Sc_Literal, { ...valid, empty: '' }).empty).toBeNull();
    });
    it('a missing discriminator is REQUIRED', () => {
      expect(fail(Sc_Literal, { ...valid, blocks: [{ body: 'x' }] })).toEqual([
        { field: 'blocks.0.type', code: 'REQUIRED' },
      ]);
    });
  });

  describe('OpenAPI', () => {
    it.each<[keyof Sc_Literal, object]>([
      ['agree', { type: 'boolean', enum: [true] }],
      ['answer', { type: 'number', enum: [42], nullable: true }],
    ])('%s → %j', (key, schema) => {
      expect(prop(Sc_Literal, 'Sc_Literal', key)).toEqual(schema);
    });
    it('a string literal', () => {
      expect(prop(Sc_Text, 'Sc_Text', 'type')).toEqual({ type: 'string', enum: ['text'] });
    });
  });
});

describe('scalars in a response', () => {
  @Dto('Sc_Response')
  class Sc_Response {
    @Bool({}, (b) => b.refine((v) => v, 'MUST_ACCEPT')) terms!: boolean;
    @Enum(['x', 'y'], {}, (e) => e.exclude(['y'])) pick!: 'x' | 'y';
    @Enum(Mixed) mixed!: 'a' | 2;
    @Literal(1, { response: z.union([z.literal(1), z.literal(2)]) }, (l) => l.or(z.literal(2))) one!: 1 | 2;
    @Optional() @Literal('on') flag?: 'on' | null;
    @Optional() @Enum(['s', 'm'], { response: z.enum(['s', 'm', 'legacy']) }, (e) => e.or(z.literal('legacy'))) size?:
      's' | 'm' | 'legacy' | null;
  }
  const sent = { terms: false, pick: 'y', mixed: 2, one: 1 };

  describe('accepts', () => {
    it('checks the type and membership only: the extend callbacks do not run', () => {
      expect(respond(Sc_Response, sent)).toEqual(sent);
    });

    it.each<[string, unknown]>([
      ['one', 2],
      ['size', 'legacy'],
    ])('with { response }: what the response schema says, as written (%s %j passes)', (field, value) => {
      expect(respond(Sc_Response, { ...sent, [field]: value })).toStrictEqual({ ...sent, [field]: value });
    });

    it('an extend callback piped to another type, with { response }: a value of that type passes', () => {
      @Dto(uniqueName('Sc_ResponsePiped'))
      class Sc_ResponsePiped {
        @Bool({ response: z.union([z.literal(0), z.literal(1)]) }, (b) =>
          b.transform((v) => (v ? 1 : 0)).pipe(z.union([z.literal(0), z.literal(1)])),
        )
        flag!: 0 | 1;
      }
      expect(respond(Sc_ResponsePiped, { flag: 1 })).toStrictEqual({ flag: 1 });
      expect(ok(Sc_ResponsePiped, { flag: true })).toStrictEqual({ flag: 1 });
    });

    it('an optional literal may be null or missing', () => {
      expect(respond(Sc_Response, { ...sent, flag: null })).toEqual({ ...sent, flag: null });
    });
  });

  describe('rejects', () => {
    it.each<[string, unknown, object]>([
      ['terms', 'true', { code: 'INVALID_TYPE', params: { expected: 'boolean' } }],
      ['pick', 'z', { code: 'INVALID_OPTION', params: { options: ['x', 'y'] } }],
      ['mixed', 'b', { code: 'INVALID_OPTION', params: { options: ['a', 2] } }],
      ['flag', 'off', { code: 'INVALID_OPTION', params: { options: ['on'] } }],
      ['size', 'xl', { code: 'INVALID_OPTION', params: { options: ['s', 'm', 'legacy'] } }],
    ])('%s %j → %j', (field, value, detail) => {
      expect(respondFail(Sc_Response, { ...sent, [field]: value })).toEqual([{ field, ...detail }]);
    });

    it('with { response }: what the response schema rejects (3 is no option)', () => {
      expect(respondFail(Sc_Response, { ...sent, one: 3 })).toStrictEqual([
        { field: 'one', code: 'INVALID_TYPE', params: { expected: 'union' } },
      ]);
    });

    it.each<[string, unknown]>([
      ['@Bool .transform()', Bool({}, (b) => b.transform((v) => (v ? 'yes' : 'no')))],
      ['@Enum .transform()', Enum(['a', 'b'], {}, (e) => e.transform((v) => v.length))],
      ['@Literal .transform()', Literal('x', {}, (l) => l.transform(() => 1))],
      ['@Bool .or()', Bool({}, (b) => b.or(z.literal(0)))],
      ['@Enum .nullable()', Enum(['a', 'b'], {}, (e) => e.nullable())],
      ['@Literal .or()', Literal('x', {}, (l) => l.or(z.literal(0)))],
    ])('%s without { response }: the response schema throws', (_label, decorator) => {
      class Sc_Untyped {
        value!: unknown;
      }
      (decorator as (target: object, key: string) => void)(Sc_Untyped.prototype, 'value');
      Dto(uniqueName('Sc_Untyped'))(Sc_Untyped);
      expect(() => schemaOf(Sc_Untyped, 'response')).toThrow(
        "nest-zod-kit: 'Sc_Untyped.value': its extend callback changes the value's type",
      );
    });
  });
});
