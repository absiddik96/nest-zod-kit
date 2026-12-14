import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { SCHEMA, VALUE_INFO } from '../../../src/core/field.js';
import { fieldPath } from '../../../src/core/field-path.js';
import {
  ArrayOf,
  DateTime,
  Default,
  Dto,
  DtoValidationError,
  Enum,
  Field,
  Int,
  Literal,
  Nested,
  Nullable,
  ObjectId,
  oneOf,
  Optional,
  parseDto,
  QueryInt,
  RequiredIf,
  safeParseDto,
  schemaOf,
  Str,
  z,
} from '../../../src/core/index.js';
import { collectMeta, type DtoClass } from '../../../src/core/metadata.js';
import { fail, jsonDocument, jsonSchema, ok, respond, respondFail, uniqueName } from '../helpers.js';

@Dto('Struct_Link')
class Struct_Link {
  @Str({ max: 5 }) label!: string;
  @Optional() @Str({ max: 20 }) url?: string | null;
}

@Dto('Struct_Text')
class Struct_Text {
  @Literal('text') type!: 'text';
  @Str({ max: 3 }) body!: string;
}

@Dto('Struct_List')
class Struct_List {
  @Literal('list') type!: 'list';
  @ArrayOf(Str({ max: 3 }), { max: 2 }) items!: string[];
}

@Dto('Struct_Group')
class Struct_Group {
  @Literal('group') type!: 'group';
  @ArrayOf(oneOf('type', [Struct_Text, Struct_List]), { max: 2 }) children!: (Struct_Text | Struct_List)[];
}

@Dto('Struct_Node')
class Struct_Node {
  @Str({ max: 5 }) name!: string;
  @Optional() @Nested(() => Struct_Node) parent?: Struct_Node | null;
  @ArrayOf(() => Struct_Node, { max: 2 }) children!: Struct_Node[];
}

describe('Nested', () => {
  @Dto('Struct_Holder')
  class Struct_Holder {
    @Nested(() => Struct_Link) link!: Struct_Link;
    @Optional() @Nested(() => Struct_Link, { error: 'STRUCT_BAD_LINK' }) other?: Struct_Link | null;
  }

  describe('accepts', () => {
    it.each<[string, object, object]>([
      ['a valid object, normalized', { link: { label: ' a ', url: '' } }, { link: { label: 'a', url: null } }],
      ['an optional nested missing', { link: { label: 'a' } }, { link: { label: 'a' } }],
      ['an optional nested blank', { link: { label: 'a' }, other: '  ' }, { link: { label: 'a' }, other: null }],
    ])('%s', (_label, input, expected) => {
      expect(ok(Struct_Holder, input)).toEqual(expected);
    });

    it('a self-referencing DTO, three levels deep', () => {
      const input = {
        name: 'a',
        parent: { name: 'b', parent: { name: 'c', children: [] }, children: [] },
        children: [],
      };
      expect(ok(Struct_Node, input)).toEqual(input);
    });
  });

  describe('rejects', () => {
    it.each<[string, object, object[]]>([
      ['missing', {}, [{ field: 'link', code: 'REQUIRED' }]],
      ['null', { link: null }, [{ field: 'link', code: 'REQUIRED' }]],
      ['blank', { link: ' ' }, [{ field: 'link', code: 'REQUIRED' }]],
      ['a string', { link: 'x' }, [{ field: 'link', code: 'INVALID_TYPE', params: { expected: 'object' } }]],
      ['an array', { link: [] }, [{ field: 'link', code: 'INVALID_TYPE', params: { expected: 'object' } }]],
      [
        'a nested field',
        { link: { label: 'toolong' } },
        [{ field: 'link.label', code: 'TOO_LONG', params: { max: 5 } }],
      ],
      ['a nested unknown key', { link: { label: 'a', x: 1 } }, [{ field: 'link.x', code: 'UNKNOWN_FIELD' }]],
      [
        'a nested prototype key',
        { link: JSON.parse('{"label":"a","__proto__":1}') as object },
        [{ field: 'link.__proto__', code: 'UNKNOWN_FIELD' }],
      ],
      [
        'the field error on the object itself',
        { link: { label: 'a' }, other: 1 },
        [{ field: 'other', code: 'STRUCT_BAD_LINK', params: { expected: 'object' } }],
      ],
    ])('%s', (_label, input, expected) => {
      expect(fail(Struct_Holder, input)).toEqual(expected);
    });

    it('an error deep in a self-referencing DTO', () => {
      expect(
        fail(Struct_Node, { name: 'a', children: [{ name: 'b', children: [{ name: 'toolong', children: [] }] }] }),
      ).toEqual([{ field: 'children.0.children.0.name', code: 'TOO_LONG', params: { max: 5 } }]);
    });
  });

  describe('edge cases', () => {
    it('response mode strips unknown keys inside', () => {
      expect(respond(Struct_Holder, { link: { label: 'a', secret: 1 }, x: 1 })).toEqual({ link: { label: 'a' } });
    });

    it('OpenAPI: a reference to the nested component', () => {
      expect(jsonSchema(Struct_Holder, 'Struct_Holder').properties?.link).toEqual({
        allOf: [{ $ref: '#/definitions/Struct_Link' }],
      });
    });
  });
});

describe('ArrayOf', () => {
  @Dto('Struct_Arrays')
  class Struct_Arrays {
    @ArrayOf(Str({ max: 3 }), { min: 1, max: 3 }) tags!: string[];
    @Optional() @ArrayOf(() => Struct_Link, { max: 3, uniqueBy: 'label' }) links?: Struct_Link[] | null;
    @Optional() @ArrayOf(z.int(), { max: 3, unique: true }) numbers?: number[] | null;
    @Optional() @ArrayOf(Field(z.object({ a: z.array(z.int()) })), { max: 3, unique: true }) objects?:
      { a: number[] }[] | null;
    @Optional() @ArrayOf(oneOf('type', [Struct_Text, Struct_List]), { max: 2 }) blocks?:
      (Struct_Text | Struct_List)[] | null;
    @Optional()
    @ArrayOf(Int(), { max: 3 }, (array) => array.refine((xs) => xs.length % 2 === 0, { error: 'STRUCT_EVEN' }))
    pairs?: number[] | null;
    @Optional() @ArrayOf(() => Struct_Link, { max: 5, uniqueBy: 'url' }) byUrl?: Struct_Link[] | null;
    @Optional() @ArrayOf(Str({ max: 3, error: 'STRUCT_BAD_TAG' }), { max: 2 }) codes?: string[] | null;
    @Optional() @ArrayOf(Str({ max: 3, error: 'STRUCT_BAD_ITEM' }), { max: 1, error: 'STRUCT_BAD_LIST' }) both?:
      string[] | null;
    @Optional() @ArrayOf(Str({ max: 3 }), { max: 1, error: 'STRUCT_BAD_LIST' }) listOnly?: string[] | null;
  }

  it('uniqueBy on union items that may be no objects: only the objects are compared', () => {
    @Dto(uniqueName('Struct_UnionUniqueBy'))
    class Struct_UnionUniqueBy {
      @ArrayOf(z.union([z.object({ id: z.string() }), z.string()]), { max: 4, uniqueBy: 'id' as never }) rows!: (
        { id: string } | string
      )[];
    }
    expect(ok(Struct_UnionUniqueBy, { rows: ['a', 'a', { id: 'x' }] })).toEqual({ rows: ['a', 'a', { id: 'x' }] });
    expect(fail(Struct_UnionUniqueBy, { rows: [{ id: 'x' }, 'a', { id: 'x' }] })).toEqual([
      { field: 'rows.2.id', code: 'NOT_UNIQUE' },
    ]);
  });

  it('uniqueBy on items that are no objects: a compile error (the type), and a startup error (decorators N8)', () => {
    @Dto(uniqueName('Struct_ScalarUniqueBy'))
    class Struct_ScalarUniqueBy {
      // @ts-expect-error -- `uniqueBy` needs items that are objects: a compile error for numbers
      @ArrayOf(z.int(), { max: 3, uniqueBy: 'id' }) scalars!: number[];
    }
    expect(() => schemaOf(Struct_ScalarUniqueBy)).toThrow(
      `nest-zod-kit: '${Struct_ScalarUniqueBy.name}.scalars': uniqueBy 'id' needs items that are objects (a DTO or a zod object).`,
    );
  });

  @Dto('Struct_Matrix')
  class Struct_Matrix {
    @ArrayOf(ArrayOf(Int(), { max: 2 }), { max: 2 }) rows!: number[][];
  }

  const valid = { tags: ['a'] };

  describe('accepts', () => {
    it.each<[string, object, object]>([
      ['min items', valid, valid],
      ['max items', { tags: ['a', 'b', 'c'] }, { tags: ['a', 'b', 'c'] }],
      ['items are normalized', { tags: [' a '] }, { tags: ['a'] }],
      ['duplicates allowed without unique', { tags: ['a', 'a'] }, { tags: ['a', 'a'] }],
      [
        'DTO items',
        { ...valid, links: [{ label: 'a' }, { label: 'b', url: 'x' }] },
        { ...valid, links: [{ label: 'a' }, { label: 'b', url: 'x' }] },
      ],
      [
        'uniqueBy ignores other keys',
        {
          ...valid,
          links: [
            { label: 'a', url: 'x' },
            { label: 'b', url: 'x' },
          ],
        },
        {
          ...valid,
          links: [
            { label: 'a', url: 'x' },
            { label: 'b', url: 'x' },
          ],
        },
      ],
      ['unique zod items', { ...valid, numbers: [1, 2, 3] }, { ...valid, numbers: [1, 2, 3] }],
      [
        'unique objects',
        { ...valid, objects: [{ a: [1] }, { a: [2] }] },
        { ...valid, objects: [{ a: [1] }, { a: [2] }] },
      ],
      [
        'oneOf items',
        {
          ...valid,
          blocks: [
            { type: 'text', body: 'a' },
            { type: 'list', items: [] },
          ],
        },
        {
          ...valid,
          blocks: [
            { type: 'text', body: 'a' },
            { type: 'list', items: [] },
          ],
        },
      ],
      ['the extend callback', { ...valid, pairs: [1, 2] }, { ...valid, pairs: [1, 2] }],
      ['an optional array blank', { ...valid, numbers: '' }, { ...valid, numbers: null }],
      [
        'uniqueBy skips items without the key (missing, null, blank)',
        { ...valid, byUrl: [{ label: 'a' }, { label: 'b' }, { label: 'c', url: null }, { label: 'd', url: ' ' }] },
        { ...valid, byUrl: [{ label: 'a' }, { label: 'b' }, { label: 'c', url: null }, { label: 'd', url: null }] },
      ],
    ])('%s', (_label, input, expected) => {
      expect(ok(Struct_Arrays, input)).toEqual(expected);
    });
  });

  describe('rejects', () => {
    it.each<[string, object, object[]]>([
      ['min − 1 items', { tags: [] }, [{ field: 'tags', code: 'TOO_FEW', params: { min: 1 } }]],
      // Over max, zod stops before the items: only TOO_MANY, even with invalid items.
      [
        'max + 1 items',
        { tags: ['a', 'b', 'c', 'toolong'] },
        [{ field: 'tags', code: 'TOO_MANY', params: { max: 3 } }],
      ],
      ['missing', {}, [{ field: 'tags', code: 'REQUIRED' }]],
      ['null', { tags: null }, [{ field: 'tags', code: 'REQUIRED' }]],
      ['a string', { tags: 'a' }, [{ field: 'tags', code: 'INVALID_TYPE', params: { expected: 'array' } }]],
      ['an object', { tags: { 0: 'a' } }, [{ field: 'tags', code: 'INVALID_TYPE', params: { expected: 'array' } }]],
      [
        'blank and null items are REQUIRED, not null',
        { tags: ['', ' ', null] },
        [
          { field: 'tags.0', code: 'REQUIRED' },
          { field: 'tags.1', code: 'REQUIRED' },
          { field: 'tags.2', code: 'REQUIRED' },
        ],
      ],
      ['an invalid item', { tags: ['toolong'] }, [{ field: 'tags.0', code: 'TOO_LONG', params: { max: 3 } }]],
      ['a wrong item type', { tags: [1] }, [{ field: 'tags.0', code: 'INVALID_TYPE', params: { expected: 'string' } }]],
      [
        'duplicate zod items: every repeat',
        { ...valid, numbers: [1, 1, 1] },
        [
          { field: 'numbers.1', code: 'NOT_UNIQUE' },
          { field: 'numbers.2', code: 'NOT_UNIQUE' },
        ],
      ],
      [
        'duplicate objects by value',
        { ...valid, objects: [{ a: [1, 2] }, { a: [1, 2] }] },
        [{ field: 'objects.1', code: 'NOT_UNIQUE' }],
      ],
      [
        'duplicate uniqueBy key',
        { ...valid, links: [{ label: 'a' }, { label: 'b' }, { label: 'a', url: 'y' }] },
        [{ field: 'links.2.label', code: 'NOT_UNIQUE' }],
      ],
      [
        'a DTO item field',
        { ...valid, links: [{ label: 'toolong' }] },
        [{ field: 'links.0.label', code: 'TOO_LONG', params: { max: 5 } }],
      ],
      [
        'a DTO item unknown key',
        { ...valid, links: [{ label: 'a', x: 1 }] },
        [{ field: 'links.0.x', code: 'UNKNOWN_FIELD' }],
      ],
      ['a blank DTO item', { ...valid, links: [''] }, [{ field: 'links.0', code: 'REQUIRED' }]],
      ['the extend callback', { ...valid, pairs: [1] }, [{ field: 'pairs', code: 'STRUCT_EVEN' }]],
      [
        'a duplicate uniqueBy key among items without one',
        { ...valid, byUrl: [{ label: 'a' }, { label: 'b', url: 'x' }, { label: 'c' }, { label: 'd', url: 'x' }] },
        [{ field: 'byUrl.3.url', code: 'NOT_UNIQUE' }],
      ],
      [
        "an item decorator's own error",
        { ...valid, codes: ['abcd'] },
        [{ field: 'codes.0', code: 'STRUCT_BAD_TAG', params: { max: 3 } }],
      ],
      [
        "an item decorator's own error does not apply to the list",
        { ...valid, codes: ['a', 'b', 'c'] },
        [{ field: 'codes', code: 'TOO_MANY', params: { max: 2 } }],
      ],
      [
        "the item's error wins over the list's on items",
        { ...valid, both: ['abcd'] },
        [{ field: 'both.0', code: 'STRUCT_BAD_ITEM', params: { max: 3 } }],
      ],
      [
        "the list's error on the list",
        { ...valid, both: ['a', 'b'] },
        [{ field: 'both', code: 'STRUCT_BAD_LIST', params: { max: 1 } }],
      ],
      [
        "the list's error on items without their own",
        { ...valid, listOnly: ['abcd'] },
        [{ field: 'listOnly.0', code: 'STRUCT_BAD_LIST', params: { max: 3 } }],
      ],
    ])('%s', (_label, input, expected) => {
      expect(fail(Struct_Arrays, input)).toEqual(expected);
    });
  });

  describe('edge cases', () => {
    it('unique checks run only when the items are valid', () => {
      expect(fail(Struct_Arrays, { ...valid, numbers: [1, 1, 'x'] })).toEqual([
        { field: 'numbers.2', code: 'INVALID_TYPE', params: { expected: 'number' } },
      ]);
    });

    it('records what its items are: a decorator; nothing for a thunk DTO or zod', () => {
      const fields = collectMeta(Struct_Arrays).fields;
      expect(fields.get('links')?.item).toBeUndefined();
      expect(fields.get('tags')?.item).toEqual({});
      expect(fields.get('codes')?.item).toEqual({ error: 'STRUCT_BAD_TAG' });
      expect(fields.get('numbers')?.item).toBeUndefined();
      expect(fields.get('blocks')?.item).toBeUndefined();
    });

    it('can be used as an item: an array of arrays', () => {
      expect(ok(Struct_Matrix, { rows: [[1], [2, 3]] })).toEqual({ rows: [[1], [2, 3]] });
      expect(fail(Struct_Matrix, { rows: [[1, 2, 3]] })).toEqual([
        { field: 'rows.0', code: 'TOO_MANY', params: { max: 2 } },
      ]);
    });

    it('a very long array is cut off at max', () => {
      expect(fail(Struct_Arrays, { tags: Array.from({ length: 100_000 }, () => 'a') })).toEqual([
        { field: 'tags', code: 'TOO_MANY', params: { max: 3 } },
      ]);
    });

    it('response mode: DTO items strip unknown keys', () => {
      expect(respond(Struct_Arrays, { tags: ['a'], links: [{ label: 'a', secret: 1 }] })).toEqual({
        tags: ['a'],
        links: [{ label: 'a' }],
      });
    });

    it('response mode: the shape only (no size bounds, uniqueness, extend rules or blank items)', () => {
      const body = { tags: [], numbers: [1, 1, 1, 1], pairs: [1], codes: ['', 'toolong'] };
      expect(respond(Struct_Arrays, body)).toEqual(body);
      expect(() => respond(Struct_Arrays, { tags: [1] })).toThrow();
    });

    it('OpenAPI: items, minItems and maxItems', () => {
      expect(jsonSchema(Struct_Arrays, 'Struct_Arrays').properties?.tags).toEqual({
        type: 'array',
        items: { type: 'string', minLength: 1, maxLength: 3 },
        minItems: 1,
        maxItems: 3,
      });
    });
  });
});

describe('ArrayOf: unique and uniqueBy whatever the order of object keys', () => {
  @Dto('Struct_OpenItems')
  class Struct_OpenItems {
    @Optional() @ArrayOf(z.record(z.string(), z.int()), { max: 5, unique: true }) maps?:
      Record<string, number>[] | null;
    @Optional() @ArrayOf(z.looseObject({ a: z.int() }), { max: 5, unique: true }) loose?: { a: number }[] | null;
    @Optional() @ArrayOf(z.object({ a: z.int() }).catchall(z.int()), { max: 5, unique: true }) caught?:
      { a: number }[] | null;
    @Optional() @ArrayOf(z.record(z.string(), z.unknown()), { max: 5, uniqueBy: 'id' }) byId?:
      Record<string, unknown>[] | null;
    @Optional() @ArrayOf(z.union([z.string(), z.bigint()]), { max: 5, unique: true }) marks?:
      (string | bigint)[] | null;
    @Optional() @ArrayOf(z.unknown(), { max: 5, unique: true }) anything?: unknown[] | null;
  }

  describe('accepts', () => {
    it.each<[string, Record<string, unknown>]>([
      [
        'different records',
        {
          maps: [
            { a: 1, b: 2 },
            { a: 1, b: 3 },
          ],
        },
      ],
      ['a record and the same keys plus one', { maps: [{ a: 1 }, { a: 1, b: 2 }] }],
      ['different nested uniqueBy keys', { byId: [{ id: { x: 1, y: 2 } }, { id: { x: 2, y: 1 } }] }],
      ['a string that looks like the bigint marker, and the bigint', { marks: ['\u0000bigint:1', 1n] }],
      ['a string written like a bigint, and the bigint', { marks: ['n1', 1n, 's1', '1'] }],
      ['an array and an object with index keys', { anything: [['a'], { 0: 'a' }] }],
      ['a key "__proto__" and an empty object', { anything: [JSON.parse('{"__proto__":1}'), {}] }],
    ])('%s', (_label, input) => {
      expect(ok(Struct_OpenItems, input)).toStrictEqual(input);
    });
  });

  describe('rejects', () => {
    it.each<[string, Record<string, unknown>, string]>([
      [
        'a record with the keys in another order',
        {
          maps: [
            { a: 1, b: 2 },
            { b: 2, a: 1 },
          ],
        },
        'maps.1',
      ],
      [
        'a loose object with the keys in another order',
        {
          loose: [
            { a: 1, b: 'x' },
            { b: 'x', a: 1 },
          ],
        },
        'loose.1',
      ],
      [
        'a catchall object with the keys in another order',
        {
          caught: [
            { a: 1, b: 2 },
            { b: 2, a: 1 },
          ],
        },
        'caught.1',
      ],
      [
        'a uniqueBy key that is an object, keys reordered',
        { byId: [{ id: { x: 1, y: 2 } }, { id: { y: 2, x: 1 } }] },
        'byId.1.id',
      ],
      [
        'objects reordered deep inside arrays',
        { anything: [[{ a: { c: 1, d: 2 }, b: 1 }], [{ b: 1, a: { d: 2, c: 1 } }]] },
        'anything.1',
      ],
      [
        'index keys in another order',
        {
          anything: [
            { 1: 'a', x: 1 },
            { x: 1, 1: 'a' },
          ],
        },
        'anything.1',
      ],
      [
        'the same key "__proto__" twice',
        { anything: [JSON.parse('{"__proto__":1}'), JSON.parse('{"__proto__":1}')] },
        'anything.1',
      ],
    ])('%s: NOT_UNIQUE', (_label, input, field) => {
      expect(fail(Struct_OpenItems, input)).toStrictEqual([{ field, code: 'NOT_UNIQUE' }]);
    });
  });
});

describe('ArrayOf: unique and uniqueBy on values JSON cannot write', () => {
  @Dto('Struct_BigId')
  class Struct_BigId {
    @Field(z.bigint()) id!: bigint;
  }

  @Dto('Struct_BigArrays')
  class Struct_BigArrays {
    @Optional() @ArrayOf(z.bigint(), { max: 5, unique: true }) ids?: bigint[] | null;
    @Optional() @ArrayOf(() => Struct_BigId, { max: 5, uniqueBy: 'id' }) rows?: Struct_BigId[] | null;
    @Optional() @ArrayOf(z.union([z.bigint(), z.string(), z.int()]), { max: 5, unique: true }) mixed?:
      (bigint | string | number)[] | null;
    @Optional() @ArrayOf(z.any(), { max: 5, unique: true }) anything?: unknown[] | null;
  }

  /** A class instance (a leaf for the depth guard, as zod never reads it) that holds itself. */
  class Struct_Loop {
    readonly self: Struct_Loop = this;
  }
  const cyclic = (): Struct_Loop => new Struct_Loop();
  const throwing = {
    toJSON: (): never => {
      throw new Error('no JSON');
    },
  };

  describe('accepts', () => {
    it.each<[string, Record<string, unknown>]>([
      ['different bigints', { ids: [1n, 2n, 10n ** 30n] }],
      ['different bigint keys', { rows: [{ id: 1n }, { id: 2n }] }],
      ['a bigint, its string and its number differ', { mixed: [1n, '1', 1, '1n'] }],
      ['two different cyclic objects', { anything: [cyclic(), cyclic()] }],
      ['a value whose toJSON throws, once', { anything: [throwing, 1] }],
    ])('%s', (_label, input) => {
      expect(ok(Struct_BigArrays, input)).toEqual(input);
    });
  });

  describe('rejects', () => {
    it.each<[string, Record<string, unknown>, string]>([
      ['a repeated bigint', { ids: [1n, 2n, 1n] }, 'ids.2'],
      ['a repeated bigint uniqueBy key', { rows: [{ id: 5n }, { id: 5n }] }, 'rows.1.id'],
      [
        'the same cyclic object twice',
        {
          anything: (() => {
            const value = cyclic();
            return [value, 1, value];
          })(),
        },
        'anything.2',
      ],
      ['the same throwing toJSON twice', { anything: [throwing, throwing] }, 'anything.1'],
    ])('%s: NOT_UNIQUE, never a TypeError', (_label, input, field) => {
      expect(fail(Struct_BigArrays, input)).toEqual([{ field, code: 'NOT_UNIQUE' }]);
    });

    it('parseDto throws a DtoValidationError for a repeated bigint, not a TypeError', () => {
      expect(() => parseDto(Struct_BigArrays, { ids: [1n, 1n] })).toThrow(DtoValidationError);
    });
  });
});

describe('ArrayOf in a response: an extend callback that changes the type', () => {
  @Dto('Struct_ResponseTyped')
  class Struct_ResponseTyped {
    @ArrayOf(Str({ max: 3 }), { max: 2, response: z.int() }, (array) =>
      array.transform((items) => items.length).pipe(z.int()),
    )
    count!: number;
    @ArrayOf(Int(), { max: 2, response: z.union([z.array(z.int()), z.literal(false)]) }, (array) =>
      array.or(z.literal(false)),
    )
    maybe!: number[] | false;
  }

  describe('accepts', () => {
    it.each<[string, Record<string, unknown>]>([
      ['with { response }: the output types', { count: 7, maybe: false }],
      ['with { response }: as written (no bounds)', { count: 0, maybe: [1, 2, 3] }],
    ])('%s', (_label, sent) => {
      expect(respond(Struct_ResponseTyped, sent)).toStrictEqual(sent);
    });

    it('the request still runs the callback on the parsed array', () => {
      expect(ok(Struct_ResponseTyped, { count: ['a', 'b'], maybe: false })).toStrictEqual({ count: 2, maybe: false });
    });
  });

  describe('rejects', () => {
    it('with { response }: what the response schema rejects', () => {
      expect(respondFail(Struct_ResponseTyped, { count: ['a'], maybe: 'x' })).toStrictEqual([
        { field: 'count', code: 'INVALID_TYPE', params: { expected: 'number' } },
        { field: 'maybe', code: 'INVALID_TYPE', params: { expected: 'union' } },
      ]);
    });

    it.each<[string, unknown]>([
      ['.transform()', ArrayOf(Str({ max: 3 }), { max: 2 }, (array) => array.transform((items) => new Set(items)))],
      ['.or()', ArrayOf(Str({ max: 3 }), { max: 2 }, (array) => array.or(z.literal('none')))],
      [
        '.nullable()',
        ArrayOf(
          () => Struct_Link,
          { max: 2 },
          (array) => array.nullable(),
        ),
      ],
    ])(
      '%s without { response }: the response schema throws, naming the field; the request works',
      (_label, decorator) => {
        class Struct_Untyped {
          value!: unknown;
        }
        (decorator as (target: object, key: string) => void)(Struct_Untyped.prototype, 'value');
        Dto(uniqueName('Struct_Untyped'))(Struct_Untyped);
        expect(() => schemaOf(Struct_Untyped, 'response')).toThrow(
          "nest-zod-kit: 'Struct_Untyped.value': its extend callback changes the value's type",
        );
        expect(safeParseDto(Struct_Untyped, { value: [] }).success).toBe(true);
      },
    );
  });

  describe('edge cases', () => {
    it('a callback that keeps the type (refine, superRefine) leaves the response the plain shape', () => {
      @Dto(uniqueName('Struct_ResponseSame'))
      class Struct_ResponseSame {
        @ArrayOf(() => Struct_Link, { max: 1 }, (array) => array.refine((items) => items.length > 5))
        links!: Struct_Link[];
      }
      const sent = { links: [{ label: 'toolong', url: null, secret: 1 }, { label: 'b' }] };
      expect(respond(Struct_ResponseSame, sent)).toStrictEqual({
        links: [{ label: 'toolong', url: null }, { label: 'b' }],
      });
    });
  });
});

describe('oneOf', () => {
  @Dto('Struct_Page')
  class Struct_Page {
    @Field(oneOf('type', [Struct_Text, Struct_List, Struct_Group])) main!: Struct_Text | Struct_List | Struct_Group;
  }

  describe('accepts', () => {
    it.each<[string, object]>([
      ['the first variant', { type: 'text', body: 'a' }],
      ['the second variant', { type: 'list', items: ['a'] }],
      [
        'a nested oneOf',
        {
          type: 'group',
          children: [
            { type: 'text', body: 'a' },
            { type: 'list', items: [] },
          ],
        },
      ],
    ])('%s', (_label, main) => {
      expect(ok(Struct_Page, { main })).toEqual({ main });
    });
  });

  describe('rejects', () => {
    const options = ['text', 'list', 'group'];
    it.each<[string, unknown, object[]]>([
      ['a missing discriminator', { body: 'a' }, [{ field: 'main.type', code: 'REQUIRED' }]],
      ['a null discriminator', { type: null }, [{ field: 'main.type', code: 'REQUIRED' }]],
      ['a blank discriminator', { type: '' }, [{ field: 'main.type', code: 'REQUIRED' }]],
      ['a whitespace discriminator', { type: '   ' }, [{ field: 'main.type', code: 'REQUIRED' }]],
      [
        'a wrong discriminator',
        { type: 'video' },
        [{ field: 'main.type', code: 'INVALID_OPTION', params: { options } }],
      ],
      [
        'a discriminator of another type',
        { type: 1 },
        [{ field: 'main.type', code: 'INVALID_OPTION', params: { options } }],
      ],
      ['a string', 'text', [{ field: 'main', code: 'INVALID_TYPE', params: { expected: 'object' } }]],
      ['an array', [], [{ field: 'main', code: 'INVALID_TYPE', params: { expected: 'object' } }]],
      ['missing', undefined, [{ field: 'main', code: 'REQUIRED' }]],
      [
        'a field of the matched variant',
        { type: 'text', body: 'long' },
        [{ field: 'main.body', code: 'TOO_LONG', params: { max: 3 } }],
      ],
      [
        'an unknown key in the matched variant',
        { type: 'text', body: 'a', items: [] },
        [{ field: 'main.items', code: 'UNKNOWN_FIELD' }],
      ],
      [
        'a wrong discriminator in a nested oneOf',
        { type: 'group', children: [{ type: 'group' }] },
        [{ field: 'main.children.0.type', code: 'INVALID_OPTION', params: { options: ['text', 'list'] } }],
      ],
      [
        'a field in a nested oneOf',
        { type: 'group', children: [{ type: 'list', items: ['a', 'b', 'c'] }] },
        [{ field: 'main.children.0.items', code: 'TOO_MANY', params: { max: 2 } }],
      ],
    ])('%s', (_label, main, expected) => {
      expect(fail(Struct_Page, { main })).toEqual(expected);
    });
  });

  describe('edge cases', () => {
    it('builds the schema of each mode', () => {
      const union = oneOf('type', [Struct_Text, Struct_List]);
      expect(union[SCHEMA]('response').parse({ type: 'text', body: 'a', x: 1 })).toEqual({ type: 'text', body: 'a' });
      expect(union[SCHEMA]('request').safeParse({ type: 'text', body: 'a', x: 1 }).success).toBe(false);
    });

    it('OpenAPI: oneOf of the variant components', () => {
      expect(jsonSchema(Struct_Page, 'Struct_Page').properties?.main).toEqual({
        oneOf: [
          { $ref: '#/definitions/Struct_Text' },
          { $ref: '#/definitions/Struct_List' },
          { $ref: '#/definitions/Struct_Group' },
        ],
      });
    });

    it("carries no lookup info: its variants mark their fields' issues as their own", () => {
      expect(oneOf('type', [Struct_Text, Struct_List])[VALUE_INFO]).toBeUndefined();
    });
  });

  describe('rejects: a discriminator that cannot tell the variants apart, when the schema is built', () => {
    @Dto('Struct_NoType')
    class Struct_NoType {
      @Str({ max: 3 }) body!: string;
    }
    @Dto('Struct_OptionalType')
    class Struct_OptionalType {
      @Optional() @Literal('opt') type?: 'opt' | null;
    }
    @Dto('Struct_NullableType')
    class Struct_NullableType {
      @Nullable() @Literal('nul') type!: 'nul' | null;
    }
    @Dto('Struct_DefaultType')
    class Struct_DefaultType {
      @Default('def') @Literal('def') type!: 'def';
    }
    @Dto('Struct_RequiredIfType')
    class Struct_RequiredIfType {
      @RequiredIf(() => true) @Literal('rif') type?: 'rif' | null;
    }
    @Dto('Struct_StrType')
    class Struct_StrType {
      @Str({ max: 5 }) type!: string;
    }

    /** A DTO holding `oneOf('type', [Struct_Text, variant])`. */
    function holderOf(variant: DtoClass): DtoClass {
      @Dto(`Struct_BadUnion_${variant.name}`)
      class Struct_BadUnion {
        // `variant` is any DTO here (some lack `type`): the key is checked at runtime, not by the compiler.
        @Field(oneOf('type', [Struct_Text, variant as DtoClass<{ type: unknown }>])) main!: unknown;
      }
      return Struct_BadUnion;
    }

    it.each<[string, DtoClass, DtoClass, string]>([
      ['a variant without it', Struct_NoType, holderOf(Struct_NoType), "Struct_NoType has no field 'type'"],
      ['@Optional', Struct_OptionalType, holderOf(Struct_OptionalType), 'it is @Optional'],
      ['@Nullable', Struct_NullableType, holderOf(Struct_NullableType), 'it is @Nullable'],
      ['@Default', Struct_DefaultType, holderOf(Struct_DefaultType), 'it is @Default'],
      ['@RequiredIf', Struct_RequiredIfType, holderOf(Struct_RequiredIfType), 'it is @RequiredIf'],
      ['not a literal', Struct_StrType, holderOf(Struct_StrType), 'it is @Str'],
    ])('%s', (_label, cls, holder, problem) => {
      expect(() => schemaOf(holder)).toThrow(
        `nest-zod-kit: 'Struct_BadUnion.main': oneOf('type', …): '${cls.name}.type' must be a required @Literal or @Enum to tell the variants apart (${problem}).`,
      );
    });

    @Dto('Struct_EnumXY')
    class Struct_EnumXY {
      @Enum(['x', 'y']) k!: 'x' | 'y';
    }
    @Dto('Struct_LiteralY')
    class Struct_LiteralY {
      @Literal('y') k!: 'y';
    }
    @Dto('Struct_LiteralOne')
    class Struct_LiteralOne {
      @Literal(1) k!: 1;
    }
    @Dto('Struct_EnumOne')
    class Struct_EnumOne {
      @Enum({ One: 1 }) k!: 1;
    }

    it.each<[string, readonly DtoClass[], string]>([
      [
        'an enum and a literal sharing a value',
        [Struct_EnumXY, Struct_LiteralY],
        "'Struct_EnumXY.k' and 'Struct_LiteralY.k' both accept 'y'",
      ],
      [
        'the same variant twice',
        [Struct_LiteralY, Struct_LiteralY],
        "'Struct_LiteralY.k' and 'Struct_LiteralY.k' both accept 'y'",
      ],
      [
        'a numeric literal and a numeric enum',
        [Struct_LiteralOne, Struct_EnumOne],
        "'Struct_LiteralOne.k' and 'Struct_EnumOne.k' both accept 1",
      ],
    ])('two variants that accept one value (%s): the schema build throws, in both modes', (_label, variants, both) => {
      @Dto(uniqueName('Struct_Clash'))
      class Struct_Clash {
        @Field(oneOf('k', variants as readonly DtoClass<{ k: unknown }>[])) main!: unknown;
      }
      const message = `nest-zod-kit: 'Struct_Clash.main': oneOf('k', …): ${both}, so the variants cannot be told apart.`;
      expect(() => schemaOf(Struct_Clash)).toThrow(message);
      expect(() => schemaOf(Struct_Clash, 'response')).toThrow(message);
    });
  });
});

describe('oneOf: a tree (a variant holds the union itself)', () => {
  @Dto('Struct_TreeLeaf')
  class Struct_TreeLeaf {
    @Literal('leaf') kind!: 'leaf';
    @Str({ max: 5 }) value!: string;
  }

  @Dto('Struct_TreeBranch')
  class Struct_TreeBranch {
    @Literal('branch') kind!: 'branch';
    @ArrayOf(oneOf('kind', [Struct_TreeBranch, Struct_TreeLeaf]), { max: 3 }) children!: (
      Struct_TreeBranch | Struct_TreeLeaf
    )[];
  }

  @Dto('Struct_TreeHolder')
  class Struct_TreeHolder {
    @Field(oneOf('kind', [Struct_TreeBranch, Struct_TreeLeaf])) root!: Struct_TreeBranch | Struct_TreeLeaf;
  }

  const leaf = { kind: 'leaf', value: 'a' };
  /** A branch nesting `levels` branches, the innermost holding a leaf. */
  function branches(levels: number): object {
    let node: object = { kind: 'branch', children: [leaf] };
    for (let level = 1; level < levels; level += 1) node = { kind: 'branch', children: [node] };
    return node;
  }

  describe('accepts', () => {
    it.each<[string, object]>([
      ['a leaf', leaf],
      ['a branch of leaves', { kind: 'branch', children: [leaf, leaf] }],
      ['branches in branches', branches(5)],
    ])('%s (request)', (_label, root) => {
      expect(ok(Struct_TreeHolder, { root })).toStrictEqual({ root });
    });

    it('a response strips unknown keys at every level', () => {
      const root = { kind: 'branch', secret: 1, children: [{ kind: 'branch', children: [{ ...leaf, secret: 2 }] }] };
      expect(respond(Struct_TreeHolder, { root })).toStrictEqual({
        root: { kind: 'branch', children: [{ kind: 'branch', children: [leaf] }] },
      });
    });

    it('OpenAPI: the branch refers back to the variant components', () => {
      const variants = {
        oneOf: [{ $ref: '#/definitions/Struct_TreeBranch' }, { $ref: '#/definitions/Struct_TreeLeaf' }],
      };
      const document = jsonDocument(Struct_TreeHolder);
      expect(document.definitions.Struct_TreeHolder?.properties?.root).toStrictEqual(variants);
      expect(document.definitions.Struct_TreeBranch?.properties?.children).toStrictEqual({
        maxItems: 3,
        type: 'array',
        items: variants,
      });
      expect(Object.keys(document.definitions).sort()).toStrictEqual([
        'Struct_TreeBranch',
        'Struct_TreeHolder',
        'Struct_TreeLeaf',
      ]);
    });
  });

  describe('rejects', () => {
    it.each<[string, object, object[]]>([
      [
        'a wrong discriminator deep down',
        { kind: 'branch', children: [{ kind: 'branch', children: [{ kind: 'twig' }] }] },
        [{ field: 'root.children.0.children.0.kind', code: 'INVALID_OPTION', params: { options: ['branch', 'leaf'] } }],
      ],
      [
        'a leaf field deep down',
        { kind: 'branch', children: [{ kind: 'branch', children: [{ kind: 'leaf', value: 'toolong' }] }] },
        [{ field: 'root.children.0.children.0.value', code: 'TOO_LONG', params: { max: 5 } }],
      ],
      [
        'an unknown key in a branch',
        { kind: 'branch', children: [], extra: 1 },
        [{ field: 'root.extra', code: 'UNKNOWN_FIELD' }],
      ],
    ])('%s', (_label, root, expected) => {
      expect(fail(Struct_TreeHolder, { root })).toStrictEqual(expected);
    });

    it('a request nested deeper than DEFAULT_MAX_DEPTH levels of objects is TOO_DEEP, without a stack overflow', () => {
      const details = fail(Struct_TreeHolder, { root: branches(5000) });
      expect(details).toHaveLength(1);
      expect(details[0]).toStrictEqual({
        field: asField(`root.${repeated('children.0', 32)}`),
        code: 'TOO_DEEP',
        params: { max: 32 },
      });
    });
  });

  describe('edge cases', () => {
    it('a response is not depth-limited (it comes from the server)', () => {
      expect(respond(Struct_TreeHolder, { root: branches(40) })).toStrictEqual({ root: branches(40) });
    });

    it('the discriminator is checked when the schema is built, before any variant schema', () => {
      @Dto(uniqueName('Struct_BadTree'))
      class Struct_BadTree {
        @Str({ max: 5 }) kind!: string;
        @ArrayOf(oneOf('kind', [Struct_BadTree, Struct_TreeLeaf]), { max: 3 }) children!: unknown[];
      }
      expect(() => schemaOf(Struct_BadTree)).toThrow(
        "nest-zod-kit: 'Struct_BadTree.children': oneOf('kind', …): 'Struct_BadTree.kind' must be a required @Literal or @Enum to tell the variants apart (it is @Str).",
      );
    });
  });
});

/** `levels` objects, each `{ name, ...link(inner) }`, the innermost `{ name, ...innermost }`. */
function chain(levels: number, link: (inner: object) => object, innermost: object = {}): object {
  let value: object = { name: 'a', ...innermost };
  for (let level = 1; level < levels; level += 1) value = { name: 'a', ...link(value) };
  return value;
}

/** `segment` repeated `times`, joined into a dot path. */
function repeated(segment: string, times: number): string {
  return Array.from({ length: times }, () => segment).join('.');
}

/** A dotted path as a detail's `field`: cut to `MAX_FIELD_LENGTH` (300) characters, ending in `.…`, when longer. */
function asField(path: string): string | null {
  return fieldPath(path.split('.'));
}

describe('depth limit (@Nested, @ArrayOf of a DTO): the root DTO says how deep a request may nest', () => {
  @Dto('Struct_Tree', { maxDepth: 3 })
  class Struct_Tree {
    @Str({ max: 5 }) name!: string;
    @Optional() @Nested(() => Struct_Tree) child?: Struct_Tree | null;
  }

  @Dto('Struct_Thread', { maxDepth: 3 })
  class Struct_Thread {
    @Str({ max: 5 }) name!: string;
    @Optional() @ArrayOf(() => Struct_Thread, { max: 3 }) replies?: Struct_Thread[] | null;
  }

  @Dto('Struct_DeepError', { maxDepth: 2 })
  class Struct_DeepError {
    @Str({ max: 5 }) name!: string;
    @Optional() @Nested(() => Struct_DeepError, { error: 'STRUCT_BAD' }) child?: Struct_DeepError | null;
  }

  const child = (inner: object): object => ({ child: inner });
  const reply = (inner: object): object => ({ replies: [inner] });

  describe('accepts', () => {
    it.each<[string, DtoClass, object]>([
      ['@Nested: maxDepth levels, the root included', Struct_Tree, chain(3, child)],
      ['@ArrayOf: maxDepth levels (arrays do not count)', Struct_Thread, chain(3, reply)],
      [
        'the default (32) levels',
        Struct_Node,
        chain(32, (inner) => ({ parent: inner, children: [] }), { children: [] }),
      ],
    ])('%s', (_label, dto, input) => {
      expect(ok(dto, input)).toEqual(input);
    });

    it('the same object in two places is not nested deeper', () => {
      const shared = { name: 'b', children: [] };
      const input = { name: 'a', parent: shared, children: [shared, shared] };
      expect(ok(Struct_Node, input)).toEqual(input);
    });

    it('a limit given to the parse applies when the root DTO has none', () => {
      const input = chain(5, (inner) => ({ parent: inner, children: [] }), { children: [] });
      expect(safeParseDto(Struct_Node, input, { maxDepth: 5 })).toEqual({ success: true, data: input });
    });

    it('response schemas are not depth-limited (the server builds them)', () => {
      const input = chain(6, child);
      expect(respond(Struct_Tree, input)).toEqual(input);
    });
  });

  describe('rejects', () => {
    it.each<[string, DtoClass, object, string, number]>([
      ['@Nested: maxDepth + 1', Struct_Tree, chain(4, child), repeated('child', 3), 3],
      ['@ArrayOf: maxDepth + 1', Struct_Thread, chain(4, reply), repeated('replies.0', 3), 3],
      [
        'the default (32) + 1, through @Nested',
        Struct_Node,
        chain(33, (inner) => ({ parent: inner, children: [] })),
        repeated('parent', 32),
        32,
      ],
    ])('%s', (_label, dto, input, field, max) => {
      expect(fail(dto, input)).toEqual([{ field, code: 'TOO_DEEP', params: { max } }]);
    });

    it('a limit given to the parse, when the root DTO has none', () => {
      const input = chain(6, (inner) => ({ parent: inner, children: [] }), { children: [] });
      expect(safeParseDto(Struct_Node, input, { maxDepth: 5 })).toEqual({
        success: false,
        details: [{ field: repeated('parent', 5), code: 'TOO_DEEP', params: { max: 5 } }],
      });
    });

    it("the root DTO's own limit wins over the parse's", () => {
      expect(safeParseDto(Struct_Tree, chain(4, child), { maxDepth: 100 })).toEqual({
        success: false,
        details: [{ field: repeated('child', 3), code: 'TOO_DEEP', params: { max: 3 } }],
      });
    });

    it('a 5000-level body is stopped before it is parsed, without a stack overflow', () => {
      const input = chain(5000, (inner) => ({ children: [inner] }));
      // Count the levels with a loop: JSON.stringify of 10,000 nested values overflows the
      // smaller stack of Node 22 and 24.
      interface Level {
        children?: Level[];
      }
      let levels = 1;
      for (let node = (input as Level).children?.[0]; node; node = node.children?.[0]) levels += 1;
      expect(levels).toBe(5000);
      expect(fail(Struct_Node, input)).toEqual([
        { field: asField(repeated('children.0', 32)), code: 'TOO_DEEP', params: { max: 32 } },
      ]);
    });

    it('a cyclic object given in code ends with TOO_DEEP', () => {
      const input: { name: string; replies: unknown[] } = { name: 'a', replies: [] };
      input.replies.push(input);
      expect(fail(Struct_Thread, input)).toEqual([
        { field: repeated('replies.0', 3), code: 'TOO_DEEP', params: { max: 3 } },
      ]);
    });
  });

  describe('edge cases', () => {
    it("a nested DTO's own limit does not apply inside another DTO: only the root's does", () => {
      @Dto(uniqueName('Struct_TreeHolder'))
      class Struct_TreeHolder {
        @Nested(() => Struct_Tree) tree!: Struct_Tree;
      }
      const input = { tree: chain(5, child) };
      expect(ok(Struct_TreeHolder, input)).toEqual(input);
    });

    it('TOO_DEEP is not replaced by the field error', () => {
      expect(fail(Struct_DeepError, chain(3, child))).toEqual([
        { field: 'child.child', code: 'TOO_DEEP', params: { max: 2 } },
      ]);
    });
  });
});

describe('misuse', () => {
  const makeStr = (): unknown => Str({ max: 1 });

  @Dto('Struct_CircularNested')
  class Struct_CircularNested {
    @Nested(() => undefined as unknown as typeof Struct_Link) link!: Struct_Link;
  }

  @Dto('Struct_CircularArray')
  class Struct_CircularArray {
    @ArrayOf(() => undefined as unknown as typeof Struct_Link, { max: 1 }) links!: Struct_Link[];
  }

  @Dto('Struct_Later')
  class Struct_Later {
    @Nested((): typeof Struct_Link => {
      throw new Error('STRUCT_NOT_YET');
    })
    link!: Struct_Link;
  }

  it.each<[string, () => unknown, string]>([
    [
      '@ArrayOf(Str): an uncalled factory',
      () => ArrayOf(Str as never, { max: 2 }),
      '@ArrayOf(Str): Str makes a decorator; call it: Str({ … }).',
    ],
    [
      '@ArrayOf(item) without options',
      () => (ArrayOf as (item: unknown) => unknown)(Str({ max: 1 })),
      '@ArrayOf needs { max }.',
    ],
    [
      '@Nested(Str): an uncalled factory',
      () => Nested(Str as never),
      '@Nested(Str): Str makes a decorator; call it: Str({ … }).',
    ],
    [
      'a factory without parameters',
      () => Nested(makeStr as never),
      '@Nested(makeStr): makeStr makes a decorator; call it: makeStr({ … }).',
    ],
    [
      'an anonymous function with a parameter',
      () => ArrayOf(((_options: unknown) => undefined) as never, { max: 1 }),
      '@ArrayOf(the item): the item makes a decorator; call it: the item({ … }).',
    ],
    [
      '@ArrayOf(Class): a class instead of a thunk',
      () => ArrayOf(Struct_Link as never, { max: 2 }),
      '@ArrayOf(Struct_Link): pass a thunk, () => Struct_Link, so the class may be declared later.',
    ],
    [
      '@ArrayOf: min > max',
      () => ArrayOf(Str({ max: 3 }), { min: 3, max: 2 }),
      '@ArrayOf: min (3) is greater than max (2).',
    ],
    [
      '@ArrayOf: unique and uniqueBy together',
      () => ArrayOf(() => Struct_Link, { max: 2, unique: true, uniqueBy: 'label' }),
      "@ArrayOf: use 'unique' or 'uniqueBy', not both.",
    ],
    ['@ArrayOf: no max (plain JavaScript)', () => ArrayOf(Str({ max: 3 }), {} as never), '@ArrayOf needs { max }.'],
    ['@ArrayOf: max 0', () => ArrayOf(Str({ max: 3 }), { max: 0 }), '@ArrayOf: max must be a whole number >= 1.'],
    [
      '@ArrayOf: max Infinity',
      () => ArrayOf(Str({ max: 3 }), { max: Number.POSITIVE_INFINITY }),
      '@ArrayOf: max must be a whole number >= 1.',
    ],
    ['@ArrayOf: max 2.5', () => ArrayOf(Str({ max: 3 }), { max: 2.5 }), '@ArrayOf: max must be a whole number >= 1.'],
    [
      '@ArrayOf: min -1',
      () => ArrayOf(Str({ max: 3 }), { min: -1, max: 2 }),
      '@ArrayOf: min must be a whole number >= 0.',
    ],
    [
      '@ArrayOf: min 0.5',
      () => ArrayOf(Str({ max: 3 }), { min: 0.5, max: 2 }),
      '@ArrayOf: min must be a whole number >= 0.',
    ],
  ])('%s throws when the decorator is created', (_label, create, message) => {
    expect(create).toThrow(`nest-zod-kit: ${message}`);
  });

  it.each<[string, DtoClass, object]>([
    ['@Nested', Struct_CircularNested, { link: { label: 'a' } }],
    ['@ArrayOf', Struct_CircularArray, { links: [{ label: 'a' }] }],
  ])('%s: a thunk that returns undefined fails on parse, the same way every time', (decorator, dto, input) => {
    const message = `nest-zod-kit: ${decorator}(() => …): the thunk returned undefined (a circular import? The class is not defined yet when the thunk runs).`;
    const parse = (): unknown => safeParseDto(dto, input);
    expect(parse).toThrow(message);
    expect(parse).toThrow(message);
  });

  it('a thunk that returns null names it', () => {
    @Dto(uniqueName('Struct_NullThunk'))
    class Struct_NullThunk {
      @Nested(() => null as never) link!: unknown;
    }
    expect(() => safeParseDto(Struct_NullThunk, { link: {} })).toThrow('the thunk returned null (a circular import?');
  });

  it('uniqueBy with a thunk that gives no class yet: the schema builds, the thunk fails on parse', () => {
    @Dto(uniqueName('Struct_UniqueLater'))
    class Struct_UniqueLater {
      @ArrayOf(() => undefined as never, { max: 2, uniqueBy: 'id' as never }) rows!: unknown[];
    }
    expect(() => schemaOf(Struct_UniqueLater)).not.toThrow();
    expect(() => safeParseDto(Struct_UniqueLater, { rows: [{}] })).toThrow('the thunk returned undefined');
  });

  it('a thunk that cannot run yet when the decorator is applied is called again on parse', () => {
    expect(() => safeParseDto(Struct_Later, { link: { label: 'a' } })).toThrow('STRUCT_NOT_YET');
  });

  it('min equal to max is fine', () => {
    expect(() => ArrayOf(Str({ max: 3 }), { min: 2, max: 2 })).not.toThrow();
  });
});

describe('ArrayOf: uniqueBy names a field of the items', () => {
  @Dto('Struct_KeyedA')
  class Struct_KeyedA {
    @Literal('a') kind!: 'a';
    @Str({ max: 9 }) id!: string;
  }

  @Dto('Struct_KeyedB')
  class Struct_KeyedB {
    @Literal('b') kind!: 'b';
    @Str({ max: 9 }) id!: string;
  }

  @Dto('Struct_KeyedVariants')
  class Struct_KeyedVariants {
    @ArrayOf(oneOf('kind', [Struct_KeyedA, Struct_KeyedB]), { max: 3, uniqueBy: 'id' }) rows!: (
      Struct_KeyedA | Struct_KeyedB
    )[];
  }

  it('oneOf items are compared by the key (not checked against the variants)', () => {
    expect(
      fail(Struct_KeyedVariants, {
        rows: [
          { kind: 'a', id: 'x' },
          { kind: 'b', id: 'x' },
        ],
      }),
    ).toEqual([{ field: 'rows.1.id', code: 'NOT_UNIQUE' }]);
  });

  @Dto('Struct_KeyedRow')
  class Struct_KeyedRow {
    @Default('main') @Str({ max: 9 }) slot!: string;
    @Str({ max: 9 }) label!: string;
  }

  @Dto('Struct_KeyedRows')
  class Struct_KeyedRows {
    @ArrayOf(() => Struct_KeyedRow, { max: 3, uniqueBy: 'slot' }) rows!: Struct_KeyedRow[];
  }

  describe('accepts', () => {
    it("a field of a DTO item, after the item's @Default filled it in", () => {
      expect(ok(Struct_KeyedRows, { rows: [{ label: 'a' }, { slot: 'side', label: 'b' }] })).toEqual({
        rows: [
          { slot: 'main', label: 'a' },
          { slot: 'side', label: 'b' },
        ],
      });
    });
  });

  describe('rejects', () => {
    it('two items whose key is the same once @Default filled it in', () => {
      expect(fail(Struct_KeyedRows, { rows: [{ label: 'a' }, { slot: 'main', label: 'b' }] })).toEqual([
        { field: 'rows.1.slot', code: 'NOT_UNIQUE' },
      ]);
    });

    it.each<[string, () => DtoClass, string, string]>([
      [
        'a DTO item (a thunk)',
        () => {
          @Dto(uniqueName('Struct_TypoThunk'))
          class Struct_TypoThunk {
            @ArrayOf(() => Struct_Link, { max: 2, uniqueBy: 'lable' as never }) links!: Struct_Link[];
          }
          return Struct_TypoThunk;
        },
        'links',
        "uniqueBy 'lable' is not a field of the items (label, url).",
      ],
      [
        'a zod object item',
        () => {
          @Dto(uniqueName('Struct_TypoObject'))
          class Struct_TypoObject {
            @ArrayOf(z.object({ id: z.string(), name: z.string() }), { max: 2, uniqueBy: 'ID' as never }) rows!: {
              id: string;
              name: string;
            }[];
          }
          return Struct_TypoObject;
        },
        'rows',
        "uniqueBy 'ID' is not a field of the items (id, name).",
      ],
      [
        'a @Field(z.object(…)) item',
        () => {
          @Dto(uniqueName('Struct_TypoFieldObject'))
          class Struct_TypoFieldObject {
            @ArrayOf(Field(z.object({ id: z.string() })), { max: 2, uniqueBy: 'ID' as never }) rows!: { id: string }[];
          }
          return Struct_TypoFieldObject;
        },
        'rows',
        "uniqueBy 'ID' is not a field of the items (id).",
      ],
      [
        'decorator items that are no objects (decorators N8: compared nothing before)',
        () => {
          @Dto(uniqueName('Struct_UniqueByScalars'))
          class Struct_UniqueByScalars {
            @ArrayOf(Str({ max: 3 }), { max: 2, uniqueBy: 'id' as never }) tags!: string[];
          }
          return Struct_UniqueByScalars;
        },
        'tags',
        "uniqueBy 'id' needs items that are objects (a DTO or a zod object).",
      ],
      [
        'query items, whose values are numbers after a preprocess (decorators N8)',
        () => {
          @Dto(uniqueName('Struct_UniqueByQueryInts'))
          class Struct_UniqueByQueryInts {
            @ArrayOf(QueryInt(), { max: 2, uniqueBy: 'id' as never }) ids!: number[];
          }
          return Struct_UniqueByQueryInts;
        },
        'ids',
        "uniqueBy 'id' needs items that are objects (a DTO or a zod object).",
      ],
    ])('a key that is no field of %s throws when the schema is built', (_label, declare, field, message) => {
      const dto = declare();
      expect(() => schemaOf(dto, 'request')).toThrow(`nest-zod-kit: '${dto.name}.${field}': ${message}`);
    });
  });
});

describe('ArrayOf: a value with a length that is not an array', () => {
  @Dto('Struct_LengthList')
  class Struct_LengthList {
    @ArrayOf(Str({ max: 3 }), { min: 1, max: 2 }) tags!: string[];
    @Optional() @ArrayOf(Str({ max: 3 }), { max: 2 }, (array) => array.min(1)) more?: string[] | null;
  }

  it.each<[string, unknown]>([
    ['a length that cannot be written as a string', { length: { toString: null } }],
    ['a length that is a number', { length: 1 }],
    ['a string', 'ab'],
  ])('%s is INVALID_TYPE, and never throws', (_label, value) => {
    expect(fail(Struct_LengthList, { tags: value, more: value })).toEqual([
      { field: 'tags', code: 'INVALID_TYPE', params: { expected: 'array' } },
      { field: 'more', code: 'INVALID_TYPE', params: { expected: 'array' } },
    ]);
  });

  it('a string too short for the array min is INVALID_TYPE only, not also TOO_SHORT (decorators N4)', () => {
    @Dto(uniqueName('Struct_MinTwo'))
    class Struct_MinTwo {
      @ArrayOf(Str({ max: 3 }), { min: 2, max: 2 }) tags!: string[];
    }
    expect(fail(Struct_MinTwo, { tags: 'a' })).toEqual([
      { field: 'tags', code: 'INVALID_TYPE', params: { expected: 'array' } },
    ]);
  });
});

describe('ArrayOf: an extend callback that changes the type inside needs { response } (decorators N5)', () => {
  it('.array() on the array: the response build throws; the request uses the callback', () => {
    @Dto(uniqueName('Struct_ArrayOfArray'))
    class Struct_ArrayOfArray {
      @ArrayOf(Str({ max: 2 }), { max: 2 }, (array) => array.array()) grid!: string[][];
    }
    expect(ok(Struct_ArrayOfArray, { grid: [['a']] })).toEqual({ grid: [['a']] });
    expect(() => schemaOf(Struct_ArrayOfArray, 'response')).toThrow("its extend callback changes the value's type");
  });

  it('a literal replaced by another: the response build throws', () => {
    @Dto(uniqueName('Struct_OtherLiteral'))
    class Struct_OtherLiteral {
      // @ts-expect-error -- the callback's literal is not the property's type
      @Literal('a', {}, () => z.literal('b')) k!: 'a';
    }
    expect(() => schemaOf(Struct_OtherLiteral, 'response')).toThrow("its extend callback changes the value's type");
  });

  it('a refinement or a pipe to the same type keeps the decorator response (diff L13)', () => {
    @Dto(uniqueName('Struct_SameTypeCallbacks'))
    class Struct_SameTypeCallbacks {
      @ArrayOf(Str({ max: 2 }), { max: 2 }, (array) => array.refine((xs) => xs.length > 0)) tags!: string[];
      @Int({}, (n) => n.pipe(z.number().max(5))) n!: number;
    }
    expect(respond(Struct_SameTypeCallbacks, { tags: [], n: 9 })).toEqual({ tags: [], n: 9 });
  });
});

describe('ArrayOf in a response: the items keep their own response rules', () => {
  /** What a bson / mongoose `ObjectId` looks like to a response. */
  class Struct_FakeObjectId {
    constructor(private readonly hex: string) {}
    toHexString(): string {
      return this.hex;
    }
  }
  const HEX = '65a1f0c2e4b0a1b2c3d4e5f6';
  const AT = new Date('2025-01-02T03:04:05.000Z');

  @Dto('Struct_ConvertedItem')
  class Struct_ConvertedItem {
    @DateTime() at!: string;
    @ObjectId() id!: string;
  }

  @Dto('Struct_ConvertedList')
  class Struct_ConvertedList {
    @ArrayOf(() => Struct_ConvertedItem, { max: 2 }, (array) => array.min(1)) items!: Struct_ConvertedItem[];
    @ArrayOf(DateTime(), { max: 2 }, (array) => array.min(1)) dates!: string[];
    @ArrayOf(
      ObjectId(),
      { max: 2, response: z.union([z.array(ObjectId()[SCHEMA]('response')), z.literal('none')]) },
      (array) => array.or(z.literal('none')),
    )
    ids!: string[] | 'none';
  }

  describe('accepts', () => {
    it('a Date is sent as an ISO string and an ObjectId as its hex string, in DTO items and as items', () => {
      const sent = {
        items: [{ at: AT, id: new Struct_FakeObjectId(HEX), secret: 1 }],
        dates: [AT],
        ids: [new Struct_FakeObjectId(HEX)],
      };
      expect(respond(Struct_ConvertedList, sent)).toStrictEqual({
        items: [{ at: AT.toISOString(), id: HEX }],
        dates: [AT.toISOString()],
        ids: [HEX],
      });
    });

    it('the other side of a { response } union passes too', () => {
      expect(respond(Struct_ConvertedList, { items: [], dates: [], ids: 'none' })).toStrictEqual({
        items: [],
        dates: [],
        ids: 'none',
      });
    });
  });

  describe('rejects', () => {
    it('an item of the wrong type is still an error', () => {
      expect(respondFail(Struct_ConvertedList, { items: [{ at: 5, id: HEX }], dates: [5], ids: [5] })).toStrictEqual([
        { field: 'items.0.at', code: 'INVALID_TYPE', params: { expected: 'string' } },
        { field: 'dates.0', code: 'INVALID_TYPE', params: { expected: 'string' } },
        { field: 'ids.0', code: 'INVALID_TYPE', params: { expected: 'string' } },
      ]);
    });
  });
});

describe('ArrayOf: OpenAPI uniqueItems', () => {
  @Dto('Struct_UniqueDoc')
  class Struct_UniqueDoc {
    @ArrayOf(Int(), { max: 3, unique: true }) unique!: number[];
    @ArrayOf(() => Struct_Link, { max: 3, uniqueBy: 'url' }) byUrl!: Struct_Link[];
    @ArrayOf(Int(), { max: 3 }) plain!: number[];
    @Optional() @ArrayOf(Int(), { max: 3, unique: true }, (array) => array.refine((xs) => xs.length > 0)) refined?:
      number[] | null;
  }

  describe('accepts', () => {
    it('unique: the request documents uniqueItems: true', () => {
      expect(jsonSchema(Struct_UniqueDoc, 'Struct_UniqueDoc').properties?.unique).toMatchObject({
        type: 'array',
        maxItems: 3,
        uniqueItems: true,
      });
    });

    it('an extend callback keeps it', () => {
      expect(jsonSchema(Struct_UniqueDoc, 'Struct_UniqueDoc').properties?.refined).toMatchObject({ uniqueItems: true });
    });
  });

  describe('rejects', () => {
    it.each<[keyof Struct_UniqueDoc]>([['plain'], ['byUrl']])(
      '%s: an array without unique does not say it (uniqueBy compares one key, uniqueItems whole items)',
      (key) => {
        expect(jsonSchema(Struct_UniqueDoc, 'Struct_UniqueDoc').properties?.[key]).not.toHaveProperty('uniqueItems');
      },
    );
  });

  describe('edge cases', () => {
    it('a response checks no uniqueness, and does not document it', () => {
      const response = z.toJSONSchema(schemaOf(Struct_UniqueDoc, 'response'), { io: 'output', target: 'openapi-3.0' });
      expect(JSON.stringify(response)).not.toContain('uniqueItems');
      expect(respond(Struct_UniqueDoc, { unique: [1, 1], byUrl: [], plain: [] })).toStrictEqual({
        unique: [1, 1],
        byUrl: [],
        plain: [],
      });
    });
  });
});
