import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import {
  ArrayOf,
  Bool,
  Check,
  Default,
  Doc,
  Dto,
  Enum,
  Field,
  Int,
  Literal,
  Nested,
  Nullable,
  oneOf,
  Optional,
  PartialDto,
  RequiredIf,
  schemaOf,
  Str,
  z,
} from '../../src/core/index.js';
import { forgetSchemas } from '../../src/core/schema.js';
import { SchemaReentryError } from '../../src/core/schema-builds.js';
import { schemaKind } from '../../src/core/zod-internals.js';
import { fail, jsonDocument, jsonSchema, ok, respond } from './helpers.js';

@Dto('Schema_Salary')
@Check((s: Schema_Salary) => s.max >= s.min, { error: 'SCHEMA_SALARY_RANGE', path: ['max'] })
class Schema_Salary {
  @Int({ min: 0 }) min!: number;
  @Int({ min: 0 }) max!: number;
}

@Dto('Schema_Text')
class Schema_Text {
  @Literal('text') type!: 'text';
  @Str({ max: 10 }) body!: string;
}

@Dto('Schema_List')
class Schema_List {
  @Literal('list') type!: 'list';
  @ArrayOf(Str({ max: 5 }), { max: 3 }) items!: string[];
}

@Dto('Schema_Job')
class Schema_Job {
  @Str({ min: 1, max: 5 }) company!: string;
  @Optional() @Str({ max: 20 }) link?: string | null;
  @Default('applied') @Str({ max: 20 }) status!: string;
  @Optional() @Nested(() => Schema_Salary) salary?: Schema_Salary | null;
  @ArrayOf(Str({ max: 5 }), { max: 2, unique: true }) tags!: string[];
  @ArrayOf(oneOf('type', [Schema_Text, Schema_List]), { max: 3 }) sections!: (Schema_Text | Schema_List)[];
  @Optional() @Str({ max: 5 }) kind?: string | null;
  @RequiredIf((o: Schema_Job) => o.kind === 'paid') @Str({ max: 5 }) price?: string | null;
}

/** `list.includes(item)` as a careless condition writes it: throws when `list` is not an array. */
function unguardedIncludes(list: unknown, item: string): boolean {
  return (list as string[]).includes(item);
}

/** `text.length` as a careless check writes it: throws when `text` is missing. */
function unguardedLength(text: unknown): number {
  return (text as string).length;
}

const minimalJob = { company: 'Acme', tags: [], sections: [] };

describe('schemaOf', () => {
  describe('accepts', () => {
    it('normalizes blanks, trims and applies defaults', () => {
      expect(ok(Schema_Job, { company: ' Acme ', link: '  ', status: '', tags: [], sections: [] })).toEqual({
        company: 'Acme',
        link: null,
        status: 'applied',
        tags: [],
        sections: [],
      });
    });

    it('a full, valid object, nested and in arrays', () => {
      const input = {
        company: 'Acme',
        link: 'x',
        status: 'offer',
        salary: { min: 1, max: 2 },
        tags: ['a', 'b'],
        sections: [
          { type: 'text', body: 'hi' },
          { type: 'list', items: ['a'] },
        ],
        kind: 'paid',
        price: '5',
      };
      expect(ok(Schema_Job, input)).toEqual(input);
    });

    it('returns a plain object, not a class instance', () => {
      expect(Object.getPrototypeOf(ok(Schema_Salary, { min: 1, max: 2 }))).toBe(Object.prototype);
    });
  });

  describe('rejects', () => {
    // zod stops at an array over its max without parsing its items (a denial-of-service guard): the
    // items ('' at tags.2) are not checked then, but @RequiredIf (price) still is.
    it('reports every issue with its path and code', () => {
      expect(
        fail(Schema_Job, {
          company: '',
          extra: 1,
          salary: { min: 5, max: 1 },
          tags: ['a', 'a', ''],
          sections: [{ type: 'x' }, { type: 'list', items: ['toolong'] }],
          kind: 'paid',
        }),
      ).toEqual([
        { field: 'company', code: 'REQUIRED' },
        { field: 'salary.max', code: 'SCHEMA_SALARY_RANGE' },
        { field: 'tags', code: 'TOO_MANY', params: { max: 2 } },
        { field: 'sections.0.type', code: 'INVALID_OPTION', params: { options: ['text', 'list'] } },
        { field: 'sections.1.items.0', code: 'TOO_LONG', params: { max: 5 } },
        { field: 'extra', code: 'UNKNOWN_FIELD' },
        { field: 'price', code: 'REQUIRED' },
      ]);
    });

    it('with no array over its max, blank items and @RequiredIf are reported too', () => {
      expect(fail(Schema_Job, { ...minimalJob, tags: ['a', ''], kind: 'paid' })).toEqual([
        { field: 'tags.1', code: 'REQUIRED' },
        { field: 'price', code: 'REQUIRED' },
      ]);
    });

    it.each<[string, unknown, { field: string | null; code: string; params?: object }[]]>([
      ['a string', 'text', [{ field: null, code: 'INVALID_TYPE', params: { expected: 'object' } }]],
      ['a number', 1, [{ field: null, code: 'INVALID_TYPE', params: { expected: 'object' } }]],
      ['an array', [], [{ field: null, code: 'INVALID_TYPE', params: { expected: 'object' } }]],
      ['null', null, [{ field: null, code: 'REQUIRED' }]],
      ['undefined', undefined, [{ field: null, code: 'REQUIRED' }]],
    ])('a body that is %s', (_label, input, expected) => {
      expect(fail(Schema_Salary, input)).toEqual(expected);
    });
  });

  describe('strict unknown keys (request)', () => {
    @Dto('Schema_Leaf')
    class Schema_Leaf {
      @Str({ max: 5 }) name!: string;
    }
    @Dto('Schema_LeafA')
    class Schema_LeafA {
      @Literal('a') type!: 'a';
    }
    @Dto('Schema_LeafB')
    class Schema_LeafB {
      @Literal('b') type!: 'b';
      @Int() n!: number;
    }
    @Dto('Schema_Tree')
    class Schema_Tree {
      @Nested(() => Schema_Leaf) one!: Schema_Leaf;
      @ArrayOf(() => Schema_Leaf, { max: 3 }) many!: Schema_Leaf[];
      @ArrayOf(oneOf('type', [Schema_LeafA, Schema_LeafB]), { max: 3 }) variants!: (Schema_LeafA | Schema_LeafB)[];
    }
    const tree = { one: { name: 'a' }, many: [{ name: 'b' }], variants: [{ type: 'a' }, { type: 'b', n: 1 }] };

    it('accepts an object with only declared keys', () => {
      expect(ok(Schema_Tree, tree)).toEqual(tree);
    });

    it.each<[string, unknown, string]>([
      ['the root', { ...tree, x: 1 }, 'x'],
      ['a nested object', { ...tree, one: { name: 'a', x: 1 } }, 'one.x'],
      ['an array item', { ...tree, many: [{ name: 'b' }, { name: 'c', x: 1 }] }, 'many.1.x'],
      ['a oneOf variant', { ...tree, variants: [{ type: 'b', n: 1, x: 1 }] }, 'variants.0.x'],
    ])('rejects an unknown key in %s', (_label, input, field) => {
      expect(fail(Schema_Tree, input)).toEqual([{ field, code: 'UNKNOWN_FIELD' }]);
    });

    it.each<[string, unknown]>([
      ['__proto__', JSON.parse('{"name":"a","__proto__":{"admin":true}}')],
      ['constructor', { name: 'a', constructor: 'x' }],
      ['toString', { name: 'a', toString: 'x' }],
      ['hasOwnProperty', { name: 'a', hasOwnProperty: 1 }],
    ])('rejects the prototype key %s as unknown', (key, input) => {
      expect(fail(Schema_Leaf, input)).toEqual([{ field: key, code: 'UNKNOWN_FIELD' }]);
    });

    it('reports one detail per unknown key', () => {
      expect(fail(Schema_Leaf, { name: 'a', x: 1, y: 2 })).toEqual([
        { field: 'x', code: 'UNKNOWN_FIELD' },
        { field: 'y', code: 'UNKNOWN_FIELD' },
      ]);
    });
  });

  describe('response mode', () => {
    @Dto('Schema_RespChild')
    class Schema_RespChild {
      @Str({ max: 5 }) label!: string;
    }
    @Dto('Schema_Resp')
    class Schema_Resp {
      @Str({ max: 5 }) name!: string;
      @Optional() @Str({ max: 5 }) note?: string | null;
      @Default('d') @Str({ max: 5 }) status!: string;
      @Nested(() => Schema_RespChild) child!: Schema_RespChild;
      @ArrayOf(() => Schema_RespChild, { max: 2 }) items!: Schema_RespChild[];
    }
    const valid = { name: 'a', status: 's', child: { label: 'c' }, items: [{ label: 'i' }] };

    it('strips unknown keys at every level', () => {
      expect(
        respond(Schema_Resp, {
          ...valid,
          passwordHash: 'x',
          child: { label: 'c', __v: 0 },
          items: [{ label: 'i', secret: 1 }],
        }),
      ).toEqual(valid);
    });

    it('does not turn blanks into null', () => {
      expect(respond(Schema_Resp, { ...valid, name: '', note: '' })).toEqual({ ...valid, name: '', note: '' });
    });

    it('does not apply defaults: a missing default field fails', () => {
      expect(schemaOf(Schema_Resp, 'response').safeParse({ ...valid, status: undefined }).success).toBe(false);
    });

    it('still checks the type of the declared fields', () => {
      expect(schemaOf(Schema_Resp, 'response').safeParse({ ...valid, name: 1 }).success).toBe(false);
    });

    it('does not check bounds (the shape only)', () => {
      expect(respond(Schema_Resp, { ...valid, name: 'too long for max 5' })).toEqual({
        ...valid,
        name: 'too long for max 5',
      });
    });

    it('carries the OpenAPI id, like the request schema', () => {
      expect(schemaOf(Schema_Resp, 'response').meta()).toEqual({ id: 'Schema_Resp' });
      expect(schemaOf(Schema_Resp).meta()).toEqual({ id: 'Schema_Resp' });
    });
  });

  describe('caching', () => {
    it('builds one schema per class and mode', () => {
      expect(schemaOf(Schema_Salary)).toBe(schemaOf(Schema_Salary));
      expect(schemaOf(Schema_Salary, 'request')).toBe(schemaOf(Schema_Salary));
      expect(schemaOf(Schema_Salary, 'response')).toBe(schemaOf(Schema_Salary, 'response'));
      expect(schemaOf(Schema_Salary, 'response')).not.toBe(schemaOf(Schema_Salary));
    });
  });

  describe('misconfiguration', () => {
    @Dto('Schema_NoType')
    class Schema_NoType {
      @Optional() name?: string | null;
    }
    @Dto('Schema_DocOnly')
    class Schema_DocOnly {
      @Doc({ description: 'x' }) name!: string;
    }

    it('a field without a type decorator', () => {
      expect(() => schemaOf(Schema_NoType)).toThrow(
        "nest-zod-kit: 'Schema_NoType.name' has no type decorator (@Str, @Int, @Nested, @Field, …).",
      );
    });

    it('a field with only @Doc', () => {
      expect(() => schemaOf(Schema_DocOnly)).toThrow("'Schema_DocOnly.name' has no type decorator");
    });

    it('a class with no decorators at all', () => {
      class Schema_Plain {
        name!: string;
      }
      expect(() => schemaOf(Schema_Plain)).toThrow(
        "nest-zod-kit: Schema_Plain is not a DTO. Add @Dto('Schema_Plain') to it.",
      );
    });

    it('an anonymous class with no decorators', () => {
      const anonymous = (() =>
        class {
          name?: string;
        })();
      expect(anonymous.name).toBe('');
      expect(() => schemaOf(anonymous)).toThrow(
        "nest-zod-kit: an anonymous class is not a DTO. Give it a name and add @Dto('Name') to it.",
      );
    });

    it('a subclass of a DTO without decorators of its own', () => {
      class Schema_BareChild extends Schema_Salary {}
      expect(() => schemaOf(Schema_BareChild)).toThrow(
        "nest-zod-kit: Schema_BareChild is not a DTO. Add @Dto('Schema_BareChild') to it.",
      );
    });
  });

  describe('edge cases', () => {
    it('a class with field decorators but no @Dto still builds (no OpenAPI id)', () => {
      class Schema_Undecorated {
        @Str({ max: 5 }) name!: string;
      }
      expect(ok(Schema_Undecorated, { name: 'a' })).toEqual({ name: 'a' });
      expect(schemaOf(Schema_Undecorated).meta()).toBeUndefined();
    });

    it('a class derived with PartialDto, without @Dto, builds', () => {
      const Partial = PartialDto(Schema_Salary);
      expect(ok(Partial, {})).toEqual({});
      expect(ok(Partial, { min: 3, max: 1 })).toEqual({ min: 3, max: 1 });
    });

    @Dto('Schema_Empty')
    class Schema_Empty {
      // Not decorated, so not a field.
      note?: string;
    }
    @Dto('Schema_EnumA')
    class Schema_EnumA {
      @Enum(['a1', 'a2']) kind!: 'a1' | 'a2';
    }
    @Dto('Schema_EnumB')
    class Schema_EnumB {
      @Literal('b') kind!: 'b';
      @Bool() flag!: boolean;
    }
    @Dto('Schema_EnumHolder')
    class Schema_EnumHolder {
      @Field(oneOf('kind', [Schema_EnumA, Schema_EnumB])) item!: Schema_EnumA | Schema_EnumB;
    }

    it('a DTO with no fields accepts only {}', () => {
      expect(ok(Schema_Empty, {})).toEqual({});
      expect(fail(Schema_Empty, { a: 1 })).toEqual([{ field: 'a', code: 'UNKNOWN_FIELD' }]);
    });

    it('a required literal or enum stays unwrapped, so it can be a oneOf discriminator', () => {
      const shape = (schemaOf(Schema_EnumA) as unknown as z.ZodObject).shape;
      expect(shape.kind && schemaKind(shape.kind)).toBe('enum');
      expect(ok(Schema_EnumHolder, { item: { kind: 'a2' } })).toEqual({ item: { kind: 'a2' } });
      expect(ok(Schema_EnumHolder, { item: { kind: 'b', flag: false } })).toEqual({
        item: { kind: 'b', flag: false },
      });
      expect(fail(Schema_EnumHolder, { item: { kind: 'c' } })).toEqual([
        { field: 'item.kind', code: 'INVALID_OPTION', params: { options: ['a1', 'a2', 'b'] } },
      ]);
    });

    it('a blank required literal is REQUIRED', () => {
      expect(fail(Schema_Text, { type: '  ', body: 'x' })).toEqual([{ field: 'type', code: 'REQUIRED' }]);
    });
  });

  describe('an optional key sent as undefined is absent from the result (types #6)', () => {
    @Dto('Schema_Undefined')
    class Schema_Undefined {
      @Str({ max: 5 }) name!: string;
      @Optional() @Str({ max: 5 }) note?: string | null;
    }

    // toStrictEqual tells a key holding undefined from a missing key.
    it.each<[string, () => object, object]>([
      ['request', () => ok(Schema_Undefined, { name: 'a', note: undefined }), { name: 'a' }],
      ['response', () => respond(Schema_Undefined, { name: 'a', note: undefined }), { name: 'a' }],
      ['PartialDto', () => ok(PartialDto(Schema_Undefined), { name: undefined, note: undefined }), {}],
    ])('%s', (_label, parse, expected) => {
      expect(parse()).toStrictEqual(expected);
    });

    it('a null stays', () => {
      expect(ok(Schema_Undefined, { name: 'a', note: null })).toStrictEqual({ name: 'a', note: null });
    });
  });

  describe('forgetSchemas', () => {
    @Dto('Schema_Forget')
    class Schema_Forget {
      @Str({ max: 5 }) name!: string;
    }

    it('drops both built schemas: the next schemaOf builds new ones', () => {
      const request = schemaOf(Schema_Forget);
      const response = schemaOf(Schema_Forget, 'response');
      expect(schemaOf(Schema_Forget)).toBe(request);
      forgetSchemas(Schema_Forget);
      expect(schemaOf(Schema_Forget)).not.toBe(request);
      expect(schemaOf(Schema_Forget, 'response')).not.toBe(response);
      expect(ok(Schema_Forget, { name: 'a' })).toEqual({ name: 'a' });
    });

    it('a class never built: nothing happens', () => {
      expect(() => {
        forgetSchemas({});
      }).not.toThrow();
    });
  });
});

describe('inheritance', () => {
  @Dto('Schema_Base')
  @Check((b: Schema_Base) => b.code !== 'BAD', { error: 'SCHEMA_BASE_CHECK' })
  class Schema_Base {
    @Str({ max: 10 }) code!: string;
    @Int() count!: number;
  }

  @Dto('Schema_Derived')
  @Check((d: Schema_Derived) => d.count < 100, { error: 'SCHEMA_DERIVED_CHECK', path: ['count'] })
  class Schema_Derived extends Schema_Base {
    @Bool() extra!: boolean;
  }

  @Dto('Schema_Retyped')
  class Schema_Retyped extends Schema_Base {
    // Overrides the type: only upper-case letters, at most 3.
    @Str({ max: 3 }, (s) => s.regex(/^[A-Z]+$/)) declare code: string;
  }

  @Dto('Schema_Relaxed')
  class Schema_Relaxed extends Schema_Base {}
  // A child cannot redeclare a required property as optional in TypeScript, so the decorator is applied by hand.
  Optional()(Schema_Relaxed.prototype as { count?: number | null }, 'count');

  @Dto('Schema_GrandChild')
  class Schema_GrandChild extends Schema_Derived {
    @Optional() @Str({ max: 5 }) note?: string | null;
  }

  describe('accepts', () => {
    it('a child has its parent fields and its own', () => {
      expect(ok(Schema_Derived, { code: 'a', count: 1, extra: true })).toEqual({ code: 'a', count: 1, extra: true });
    });

    it('a grand-child has the fields of every ancestor, parents first', () => {
      const data = ok(Schema_GrandChild, { note: 'n', extra: false, count: 2, code: 'c' });
      expect(Object.keys(data)).toEqual(['code', 'count', 'extra', 'note']);
    });

    it('a child may make an inherited field optional', () => {
      expect(ok(Schema_Relaxed, { code: 'a' })).toEqual({ code: 'a' });
      expect(ok(Schema_Relaxed, { code: 'a', count: null })).toEqual({ code: 'a', count: null });
      expect(fail(Schema_Base, { code: 'a' })).toEqual([{ field: 'count', code: 'REQUIRED' }]);
    });

    it('a child may change the type of an inherited field', () => {
      expect(ok(Schema_Retyped, { code: 'ABC', count: 1 })).toEqual({ code: 'ABC', count: 1 });
      expect(ok(Schema_Base, { code: 'abcdef', count: 1 })).toEqual({ code: 'abcdef', count: 1 });
    });
  });

  describe('rejects', () => {
    it.each<[string, string, object[]]>([
      ['too long (the regex is not run then)', 'abcd', [{ field: 'code', code: 'TOO_LONG', params: { max: 3 } }]],
      ['not upper-case', 'ab', [{ field: 'code', code: 'INVALID_FORMAT' }]],
    ])('with the overridden type: %s', (_label, code, expected) => {
      expect(fail(Schema_Retyped, { code, count: 1 })).toEqual(expected);
    });

    it('the parent schema does not know the child fields', () => {
      expect(fail(Schema_Base, { code: 'a', count: 1, extra: true })).toEqual([
        { field: 'extra', code: 'UNKNOWN_FIELD' },
      ]);
    });

    it('runs the inherited @Check and its own, parents first', () => {
      expect(fail(Schema_GrandChild, { code: 'BAD', count: 100, extra: true })).toEqual([
        { field: null, code: 'SCHEMA_BASE_CHECK' },
        { field: 'count', code: 'SCHEMA_DERIVED_CHECK' },
      ]);
    });

    it('the parent does not run the child @Check', () => {
      expect(ok(Schema_Base, { code: 'a', count: 100 })).toEqual({ code: 'a', count: 100 });
    });
  });
});

describe('recursive DTOs', () => {
  @Dto('Schema_Node')
  class Schema_Node {
    @Str({ max: 5 }) name!: string;
    @Optional() @ArrayOf(() => Schema_Node, { max: 3 }) children?: Schema_Node[] | null;
    @Optional() @Nested(() => Schema_Node) next?: Schema_Node | null;
  }

  @Dto('Schema_Author')
  class Schema_Author {
    @Str({ max: 10 }) name!: string;
    @Optional() @ArrayOf(() => Schema_Book, { max: 5 }) books?: Schema_Book[] | null;
  }

  @Dto('Schema_Book')
  class Schema_Book {
    @Str({ max: 10 }) title!: string;
    @Optional() @Nested(() => Schema_Author) author?: Schema_Author | null;
  }

  it('a self-referencing DTO parses three levels deep', () => {
    const input = { name: 'a', children: [{ name: 'b', children: [{ name: 'c' }] }], next: { name: 'd' } };
    expect(ok(Schema_Node, input)).toEqual(input);
  });

  it('reports errors at deep paths', () => {
    expect(
      fail(Schema_Node, {
        name: 'a',
        children: [{ name: 'b', children: [{ name: 'c' }, { name: 'toolong', x: 1 }] }],
        next: { name: 'd', next: { name: '' } },
      }),
    ).toEqual([
      { field: 'children.0.children.1.name', code: 'TOO_LONG', params: { max: 5 } },
      { field: 'children.0.children.1.x', code: 'UNKNOWN_FIELD' },
      { field: 'next.next.name', code: 'REQUIRED' },
    ]);
  });

  it('mutually referencing DTOs, declared in any order', () => {
    const input = { name: 'Ann', books: [{ title: 'One', author: { name: 'Ann', books: [{ title: 'Two' }] } }] };
    expect(ok(Schema_Author, input)).toEqual(input);
    expect(fail(Schema_Book, { title: 'x', author: { name: 'y', books: [{ title: 1 }] } })).toEqual([
      { field: 'author.books.0.title', code: 'INVALID_TYPE', params: { expected: 'string' } },
    ]);
  });

  it('JSON Schema refers to itself by $ref', () => {
    const node = jsonSchema(Schema_Node, 'Schema_Node');
    expect(node.properties?.next).toEqual({ allOf: [{ $ref: '#/definitions/Schema_Node' }], nullable: true });
  });

  describe('edge cases: a @Default checked against the DTO itself', () => {
    @Dto('Schema_EmptyTree')
    class Schema_EmptyTree {
      @Str({ max: 5 }) name!: string;
      @Default([]) @ArrayOf(() => Schema_EmptyTree, { max: 3 }) children!: Schema_EmptyTree[];
    }
    @Dto('Schema_SelfDefault')
    class Schema_SelfDefault {
      @Str({ max: 5 }) name!: string;
      @Default([{ name: 'root', children: [] }])
      @ArrayOf(() => Schema_SelfDefault, { max: 3 })
      children!: Schema_SelfDefault[];
    }

    it('an empty array default never reaches the items, so it builds', () => {
      expect(ok(Schema_EmptyTree, { name: 'a', children: [{ name: 'b' }] })).toEqual({
        name: 'a',
        children: [{ name: 'b', children: [] }],
      });
    });

    it('a default holding the class itself throws instead of recursing forever', () => {
      const message =
        'nest-zod-kit: Schema_SelfDefault needs its own schema while it is built: a @Default holding a Schema_SelfDefault, or a oneOf listing it, refers to itself.';
      expect(() => schemaOf(Schema_SelfDefault)).toThrow(SchemaReentryError);
      expect(() => schemaOf(Schema_SelfDefault)).toThrow(message);
      // The build is not left half-done: the next attempt reports the same mistake.
      expect(() => schemaOf(Schema_SelfDefault)).toThrow(message);
    });
  });
});

describe('RequiredIf', () => {
  @Dto('Schema_Plan')
  class Schema_Plan {
    @Enum(['free', 'paid', 'team']) kind!: 'free' | 'paid' | 'team';
    @RequiredIf((o: Schema_Plan) => o.kind !== 'free') @Int({ min: 1 }) price?: number | null;
    @RequiredIf((o: Schema_Plan) => o.kind === 'team') @Int({ min: 2 }) seats?: number | null;
    @Default(1) @Int() version!: number;
  }

  describe('accepts', () => {
    it.each<[string, object, object]>([
      ['condition false, missing', { kind: 'free' }, { kind: 'free', version: 1 }],
      ['condition false, null', { kind: 'free', price: null }, { kind: 'free', price: null, version: 1 }],
      ['condition false, blank', { kind: 'free', price: ' ' }, { kind: 'free', price: null, version: 1 }],
      ['condition true, given', { kind: 'paid', price: 5 }, { kind: 'paid', price: 5, version: 1 }],
      [
        'both conditions true, both given',
        { kind: 'team', price: 5, seats: 3 },
        { kind: 'team', price: 5, seats: 3, version: 1 },
      ],
    ])('%s', (_label, input, expected) => {
      expect(ok(Schema_Plan, input)).toEqual(expected);
    });
  });

  describe('rejects', () => {
    it.each<[string, object, object[]]>([
      ['missing', { kind: 'paid' }, [{ field: 'price', code: 'REQUIRED' }]],
      ['null', { kind: 'paid', price: null }, [{ field: 'price', code: 'REQUIRED' }]],
      ['blank', { kind: 'paid', price: '' }, [{ field: 'price', code: 'REQUIRED' }]],
      [
        'several fields',
        { kind: 'team' },
        [
          { field: 'price', code: 'REQUIRED' },
          { field: 'seats', code: 'REQUIRED' },
        ],
      ],
      ['given but invalid', { kind: 'paid', price: 0 }, [{ field: 'price', code: 'TOO_SMALL', params: { min: 1 } }]],
    ])('condition true, %s', (_label, input, expected) => {
      expect(fail(Schema_Plan, input)).toEqual(expected);
    });

    it('REQUIRED is reported together with other field errors', () => {
      expect(fail(Schema_Plan, { kind: 'paid', version: 'x', extra: 1 })).toEqual([
        { field: 'version', code: 'INVALID_TYPE', params: { expected: 'number' } },
        { field: 'extra', code: 'UNKNOWN_FIELD' },
        { field: 'price', code: 'REQUIRED' },
      ]);
    });
  });

  describe('edge cases', () => {
    it.each<[string, unknown, object[]]>([
      ['a string', 'paid', [{ field: null, code: 'INVALID_TYPE', params: { expected: 'object' } }]],
      ['null', null, [{ field: null, code: 'REQUIRED' }]],
      ['an array', [], [{ field: null, code: 'INVALID_TYPE', params: { expected: 'object' } }]],
      ['a number', 1, [{ field: null, code: 'INVALID_TYPE', params: { expected: 'object' } }]],
    ])('the condition is not run when the body is %s', (_label, input, expected) => {
      expect(fail(Schema_Plan, input)).toEqual(expected);
    });

    @Dto('Schema_PlanTags')
    class Schema_PlanTags {
      @ArrayOf(Str({ max: 3 }), { max: 1 }) tags!: string[];
      @RequiredIf(() => true) @Int() price?: number | null;
    }
    @Dto('Schema_PlanAborts')
    class Schema_PlanAborts {
      @Optional() @Int() count?: number | null;
      @Optional()
      @Field(z.string().refine((value) => value !== 'stop', { abort: true, error: 'SCHEMA_STOP' }))
      word?: string | null;
      @RequiredIf(() => true) @Int() price?: number | null;
    }

    it.each<[string, object, object[]]>([
      ['an array over its max', { tags: ['a', 'b'] }, [{ field: 'tags', code: 'TOO_MANY', params: { max: 1 } }]],
    ])('a field issue zod aborts on (%s) does not stop it', (_label, input, expected) => {
      expect(fail(Schema_PlanTags, input)).toEqual([...expected, { field: 'price', code: 'REQUIRED' }]);
    });

    it.each<[string, object, object[]]>([
      ['a fraction for @Int', { count: 1.5 }, [{ field: 'count', code: 'INVALID_TYPE', params: { expected: 'int' } }]],
      ['a refinement with abort: true', { word: 'stop' }, [{ field: 'word', code: 'SCHEMA_STOP' }]],
    ])('an explicit abort in a sibling (%s) does not stop it', (_label, input, expected) => {
      expect(fail(Schema_PlanAborts, input)).toEqual([...expected, { field: 'price', code: 'REQUIRED' }]);
    });

    it('a blank item and @RequiredIf are both reported', () => {
      expect(fail(Schema_PlanTags, { tags: [''] })).toEqual([
        { field: 'tags.0', code: 'REQUIRED' },
        { field: 'price', code: 'REQUIRED' },
      ]);
    });

    it('the items of an array over its max are still not parsed', () => {
      expect(fail(Schema_PlanTags, { tags: ['', 'toolong'] })).toEqual([
        { field: 'tags', code: 'TOO_MANY', params: { max: 1 } },
        { field: 'price', code: 'REQUIRED' },
      ]);
    });

    it('the condition sees the raw value of other fields while they are invalid', () => {
      expect(fail(Schema_Plan, { kind: 'gold' })).toEqual([
        { field: 'kind', code: 'INVALID_OPTION', params: { options: ['free', 'paid', 'team'] } },
        { field: 'price', code: 'REQUIRED' },
      ]);
    });

    it('response mode ignores the condition', () => {
      expect(respond(Schema_Plan, { kind: 'paid', version: 1 })).toEqual({ kind: 'paid', version: 1 });
    });
  });

  describe('a condition that throws on invalid input', () => {
    @Dto('Schema_TagPlan')
    class Schema_TagPlan {
      @Optional() @ArrayOf(Str({ max: 5 }), { max: 3 }) tags?: string[] | null;
      @RequiredIf((o: Schema_TagPlan) => o.tags?.includes('x') ?? false) @Int() rank?: number | null;
      // Reads `tags` without a guard: throws when tags is missing.
      @RequiredIf((o: Schema_TagPlan) => unguardedIncludes(o.tags, 'y')) @Int() level?: number | null;
      @Int() count!: number;
    }

    it.each<[string, object, object[]]>([
      [
        'tags missing: the throwing condition does not hold',
        { count: 'x' },
        [{ field: 'count', code: 'INVALID_TYPE', params: { expected: 'number' } }],
      ],
      [
        'tags not an array: both conditions throw, the other issues are reported',
        { tags: 5, count: 1 },
        [{ field: 'tags', code: 'INVALID_TYPE', params: { expected: 'array' } }],
      ],
      [
        'tags given: both conditions hold',
        { tags: ['x', 'y'], count: 1 },
        [
          { field: 'rank', code: 'REQUIRED' },
          { field: 'level', code: 'REQUIRED' },
        ],
      ],
    ])('%s', (_label, input, expected) => {
      expect(fail(Schema_TagPlan, input)).toEqual(expected);
    });

    it('accepts when the throwing condition does not hold', () => {
      expect(ok(Schema_TagPlan, { count: 1 })).toEqual({ count: 1 });
    });
  });
});

describe('@Check', () => {
  let calls = 0;

  @Dto('Schema_Point')
  @Check(
    (p: Schema_Point) => {
      calls += 1;
      return p.y >= p.x;
    },
    { error: 'SCHEMA_Y_BEFORE_X', path: ['y'], params: { gap: 0 } },
  )
  @Check((p: Schema_Point) => p.x !== 13, { error: 'SCHEMA_UNLUCKY' })
  class Schema_Point {
    @Int() x!: number;
    @Int() y!: number;
  }

  @Dto('Schema_Shape')
  class Schema_Shape {
    @Optional() @Nested(() => Schema_Point) point?: Schema_Point | null;
    @Optional() @ArrayOf(() => Schema_Point, { max: 3 }) points?: Schema_Point[] | null;
  }

  describe('accepts', () => {
    it('when every check passes', () => {
      expect(ok(Schema_Point, { x: 1, y: 1 })).toEqual({ x: 1, y: 1 });
    });
  });

  describe('rejects', () => {
    it.each<[string, object, object[]]>([
      ['a check with a path', { x: 5, y: 1 }, [{ field: 'y', code: 'SCHEMA_Y_BEFORE_X', params: { gap: 0 } }]],
      ['a check without a path (root)', { x: 13, y: 14 }, [{ field: null, code: 'SCHEMA_UNLUCKY' }]],
      [
        'both, in source order (the upper decorator first)',
        { x: 13, y: 1 },
        [
          { field: 'y', code: 'SCHEMA_Y_BEFORE_X', params: { gap: 0 } },
          { field: null, code: 'SCHEMA_UNLUCKY' },
        ],
      ],
    ])('%s', (_label, input, expected) => {
      expect(fail(Schema_Point, input)).toEqual(expected);
    });

    it.each<[string, object, object[]]>([
      [
        'nested object',
        { point: { x: 13, y: 1 } },
        [
          { field: 'point.y', code: 'SCHEMA_Y_BEFORE_X', params: { gap: 0 } },
          { field: 'point', code: 'SCHEMA_UNLUCKY' },
        ],
      ],
      [
        'array item',
        {
          points: [
            { x: 1, y: 1 },
            { x: 2, y: 1 },
          ],
        },
        [{ field: 'points.1.y', code: 'SCHEMA_Y_BEFORE_X', params: { gap: 0 } }],
      ],
    ])('inside a %s, the path is prefixed', (_label, input, expected) => {
      expect(fail(Schema_Shape, input)).toEqual(expected);
    });
  });

  describe('edge cases', () => {
    it('is skipped while a field is invalid', () => {
      calls = 0;
      expect(fail(Schema_Point, { x: 'a', y: 1 })).toEqual([
        { field: 'x', code: 'INVALID_TYPE', params: { expected: 'number' } },
      ]);
      expect(calls).toBe(0);
      ok(Schema_Point, { x: 1, y: 2 });
      expect(calls).toBe(1);
    });

    it('is skipped while there is an unknown key', () => {
      calls = 0;
      expect(fail(Schema_Point, { x: 5, y: 1, z: 1 })).toEqual([{ field: 'z', code: 'UNKNOWN_FIELD' }]);
      expect(calls).toBe(0);
    });

    const params = { limit: 3 };
    @Dto('Schema_ParamsCopy')
    @Check(() => false, { error: 'SCHEMA_PARAMS', params })
    class Schema_ParamsCopy {
      // Not decorated, so not a field.
      note?: string;
    }

    it('params are a copy, not the options object', () => {
      const [detail] = fail(Schema_ParamsCopy, {});
      expect(detail).toEqual({ field: null, code: 'SCHEMA_PARAMS', params: { limit: 3 } });
      expect(detail?.params).not.toBe(params);
    });

    it('response mode does not run checks', () => {
      expect(respond(Schema_Point, { x: 13, y: 1 })).toEqual({ x: 13, y: 1 });
    });
  });

  describe('with @RequiredIf', () => {
    let runs = 0;
    @Dto('Schema_Discount')
    @Check(
      (d: Schema_Discount) => {
        runs += 1;
        // Would throw on a missing `code`; it never sees one.
        return unguardedLength(d.code) <= d.percent;
      },
      { error: 'SCHEMA_DISCOUNT', path: ['code'] },
    )
    class Schema_Discount {
      @Int({ min: 0, max: 100 }) percent!: number;
      @RequiredIf((d: Schema_Discount) => d.percent > 0) @Str({ max: 10 }) code?: string | null;
    }

    it('is skipped while a @RequiredIf field is missing (one error, no TypeError)', () => {
      runs = 0;
      expect(fail(Schema_Discount, { percent: 5 })).toEqual([{ field: 'code', code: 'REQUIRED' }]);
      expect(runs).toBe(0);
    });

    it('runs once the fields are valid', () => {
      expect(fail(Schema_Discount, { percent: 1, code: 'ABC' })).toEqual([{ field: 'code', code: 'SCHEMA_DISCOUNT' }]);
      expect(ok(Schema_Discount, { percent: 5, code: 'ABC' })).toEqual({ percent: 5, code: 'ABC' });
    });
  });

  describe('a check that throws on valid data', () => {
    @Dto('Schema_Buggy')
    @Check(
      (): boolean => {
        throw new Error('bug in the check');
      },
      { error: 'SCHEMA_BUGGY' },
    )
    class Schema_Buggy {
      @Int() n!: number;
    }

    it('propagates: it is a bug in the DTO, not a validation error', () => {
      expect(() => fail(Schema_Buggy, { n: 1 })).toThrow('bug in the check');
    });

    it('is never run on invalid data', () => {
      expect(fail(Schema_Buggy, { n: 'x' })).toEqual([
        { field: 'n', code: 'INVALID_TYPE', params: { expected: 'number' } },
      ]);
    });
  });
});

describe('OpenAPI (JSON Schema)', () => {
  @Dto('Schema_Documented', { description: 'A documented DTO.', example: { name: 'x' }, deprecated: true })
  class Schema_Documented {
    @Doc({ description: 'The name.', example: 'Ann', deprecated: true })
    @Str({ max: 5 })
    name!: string;
    @Doc({ description: 'Only a description.', deprecated: false }) @Optional() @Int() age?: number | null;
    @Nullable() @Str({ max: 5 }) nick!: string | null;
    @Default(3) @Int() level!: number;
    @RequiredIf(() => false) @Bool() flag?: boolean | null;
  }

  it('names the component by the @Dto id', () => {
    expect(jsonDocument(Schema_Documented).$ref).toBe('#/definitions/Schema_Documented');
  });

  it('documents the class, its fields and their presence', () => {
    expect(jsonSchema(Schema_Documented, 'Schema_Documented')).toEqual({
      type: 'object',
      description: 'A documented DTO.',
      example: { name: 'x' },
      deprecated: true,
      additionalProperties: false,
      properties: {
        name: {
          type: 'string',
          minLength: 1,
          maxLength: 5,
          description: 'The name.',
          example: 'Ann',
          deprecated: true,
        },
        age: {
          type: 'integer',
          minimum: -9007199254740991,
          maximum: 9007199254740991,
          nullable: true,
          description: 'Only a description.',
        },
        nick: { type: 'string', minLength: 1, maxLength: 5, nullable: true },
        level: {
          type: 'integer',
          minimum: -9007199254740991,
          maximum: 9007199254740991,
          default: 3,
        },
        flag: { type: 'boolean', nullable: true },
      },
      required: ['name', 'nick'],
    });
  });

  it('the job example: nested $ref, oneOf, arrays, defaults', () => {
    expect(jsonDocument(Schema_Job)).toEqual({
      $ref: '#/definitions/Schema_Job',
      definitions: {
        Schema_Job: {
          type: 'object',
          additionalProperties: false,
          properties: {
            company: { type: 'string', minLength: 1, maxLength: 5 },
            link: { type: 'string', minLength: 1, maxLength: 20, nullable: true },
            status: { type: 'string', minLength: 1, maxLength: 20, default: 'applied' },
            salary: { allOf: [{ $ref: '#/definitions/Schema_Salary' }], nullable: true },
            tags: {
              type: 'array',
              maxItems: 2,
              uniqueItems: true,
              items: { type: 'string', minLength: 1, maxLength: 5 },
            },
            sections: {
              type: 'array',
              maxItems: 3,
              items: { oneOf: [{ $ref: '#/definitions/Schema_Text' }, { $ref: '#/definitions/Schema_List' }] },
            },
            kind: { type: 'string', minLength: 1, maxLength: 5, nullable: true },
            price: { type: 'string', minLength: 1, maxLength: 5, nullable: true },
          },
          required: ['company', 'tags', 'sections'],
        },
        Schema_Salary: {
          type: 'object',
          additionalProperties: false,
          properties: {
            min: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
            max: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
          },
          required: ['min', 'max'],
        },
        Schema_Text: {
          type: 'object',
          additionalProperties: false,
          properties: {
            type: { type: 'string', enum: ['text'] },
            body: { type: 'string', minLength: 1, maxLength: 10 },
          },
          required: ['type', 'body'],
        },
        Schema_List: {
          type: 'object',
          additionalProperties: false,
          properties: {
            type: { type: 'string', enum: ['list'] },
            items: { type: 'array', maxItems: 3, items: { type: 'string', minLength: 1, maxLength: 5 } },
          },
          required: ['type', 'items'],
        },
      },
    });
  });

  it('a DTO without doc has no description', () => {
    expect(jsonSchema(Schema_Salary, 'Schema_Salary')).not.toHaveProperty('description');
  });

  @Dto('Schema_ZodField')
  class Schema_ZodField {
    @Field(z.number().int().positive()) n!: number;
  }

  it('a @Field zod schema keeps its own JSON Schema', () => {
    expect(jsonSchema(Schema_ZodField, 'Schema_ZodField').properties?.n).toEqual({
      type: 'integer',
      minimum: 0,
      exclusiveMinimum: true,
      maximum: 9007199254740991,
    });
  });
});
