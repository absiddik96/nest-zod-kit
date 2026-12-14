/* eslint-disable @typescript-eslint/no-extraneous-class -- empty classes are what the metadata store is keyed by */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import {
  Check,
  Default,
  Doc,
  Dto,
  Int,
  Nested,
  Nullable,
  Optional,
  PartialDto,
  safeParseDto,
  Str,
} from '../../src/core/index.js';
import {
  classNameOf,
  collectMeta,
  decoratedField,
  dtoName,
  hasOwnMeta,
  isDto,
  ownField,
  ownMeta,
  prototypeOf,
} from '../../src/core/metadata.js';

@Dto('Meta_Base', { description: 'base' })
@Check((base: Meta_Base) => base.a !== 'x', { error: 'META_BASE' })
class Meta_Base {
  @Str({ max: 5 }) a?: string | null;
  @Doc({ description: 'b' }) @Int() b!: number;
}

@Dto('Meta_Child')
@Check((child: Meta_Child) => child.c > 0, { error: 'META_CHILD' })
class Meta_Child extends Meta_Base {
  @Optional() declare a?: string | null;
  @Int() c!: number;
}

class Meta_Undecorated extends Meta_Child {}

class Meta_Plain {}

describe('ownMeta / ownField / hasOwnMeta', () => {
  describe('accepts', () => {
    it('creates the metadata on first use and returns the same object after', () => {
      class Fresh {}
      expect(hasOwnMeta(Fresh)).toBe(false);
      const meta = ownMeta(Fresh);
      expect(meta).toEqual({ fields: new Map(), checks: [] });
      expect(ownMeta(Fresh)).toBe(meta);
      expect(hasOwnMeta(Fresh)).toBe(true);
    });

    it('creates a field entry on first use and returns the same entry after', () => {
      class Fresh {}
      const field = ownField(Fresh, 'x');
      expect(field).toEqual({ key: 'x' });
      expect(ownField(Fresh, 'x')).toBe(field);
      expect([...ownMeta(Fresh).fields.keys()]).toEqual(['x']);
    });
  });

  describe('edge cases', () => {
    it.each(['__proto__', 'constructor', 'toString'])('a field named %s is an ordinary entry', (key) => {
      class Fresh {}
      expect(ownField(Fresh, key)).toEqual({ key });
      expect(ownMeta(Fresh).fields.get(key)).toEqual({ key });
    });

    it('a subclass has no own metadata until it is decorated', () => {
      expect(hasOwnMeta(Meta_Undecorated)).toBe(false);
      expect(hasOwnMeta(Meta_Child)).toBe(true);
    });
  });
});

describe('collectMeta', () => {
  describe('accepts', () => {
    it('a class on its own', () => {
      const meta = collectMeta(Meta_Base);
      expect(meta.name).toBe('Meta_Base');
      expect(meta.doc).toEqual({ description: 'base' });
      expect([...meta.fields.keys()]).toEqual(['a', 'b']);
      expect(meta.fields.get('b')).toMatchObject({ key: 'b', buildBy: 'Int', doc: { description: 'b' } });
      expect(meta.checks.map((check) => check.error)).toEqual(['META_BASE']);
    });

    it('parent fields first; a child presence decorator on an inherited field keeps its type', () => {
      const meta = collectMeta(Meta_Child);
      expect(meta.name).toBe('Meta_Child');
      expect(meta.doc).toBeUndefined();
      expect([...meta.fields.keys()]).toEqual(['a', 'b', 'c']);
      expect(meta.fields.get('a')).toMatchObject({ key: 'a', buildBy: 'Str', optional: true });
      expect(meta.checks.map((check) => check.error)).toEqual(['META_BASE', 'META_CHILD']);
    });

    it('does not change the parent', () => {
      collectMeta(Meta_Child);
      expect(collectMeta(Meta_Base).fields.get('a')?.optional).toBeUndefined();
    });

    it('is memoized until the next metadata write', () => {
      const first = collectMeta(Meta_Base);
      expect(collectMeta(Meta_Base)).toBe(first);
      class Later {}
      ownField(Later, 'x');
      const second = collectMeta(Meta_Base);
      expect(second).not.toBe(first);
      expect(second).toEqual(first);
    });

    it('sees a decorator applied after an earlier lookup', () => {
      class Growing {}
      ownField(Growing, 'a');
      expect([...collectMeta(Growing).fields.keys()]).toEqual(['a']);
      ownField(Growing, 'b');
      expect([...collectMeta(Growing).fields.keys()]).toEqual(['a', 'b']);
    });
  });

  describe('edge cases', () => {
    it('an undecorated subclass inherits everything but the name and doc', () => {
      const meta = collectMeta(Meta_Undecorated);
      expect(meta.name).toBeUndefined();
      expect(meta.doc).toBeUndefined();
      expect([...meta.fields.keys()]).toEqual(['a', 'b', 'c']);
      expect(meta.checks).toHaveLength(2);
    });

    it.each<[string, object]>([
      ['a class without metadata', Meta_Plain],
      ['an arrow function', () => undefined],
      ['a plain object', {}],
      ['an object without a prototype', Object.create(null) as object],
    ])('%s has no fields', (_label, value) => {
      expect(collectMeta(value)).toEqual({ name: undefined, doc: undefined, fields: new Map(), checks: [] });
    });

    it('a value left undefined on a child field does not count as setting it', () => {
      class Parent {}
      Object.assign(ownField(Parent, 'x'), { optional: true, error: 'PARENT' });
      class Child extends Parent {}
      Object.assign(ownField(Child, 'x'), { optional: undefined, build: undefined });
      expect(collectMeta(Child).fields.get('x')).toEqual({ key: 'x', optional: true, error: 'PARENT' });
    });
  });
});

describe('collectMeta: a field declared again in a subclass', () => {
  @Dto('Meta_Over_Item')
  class Meta_Over_Item {
    @Int() n!: number;
  }

  @Dto('Meta_Over_Parent')
  class Meta_Over_Parent {
    @Default('x') @Str({ max: 5, error: 'PARENT_CODE' }) withDefault!: string;
    @Optional() @Nested(() => Meta_Over_Item) nested?: Meta_Over_Item | number | null;
    @Nullable() @Doc({ description: 'kept' }) @Str({ max: 5 }) docs!: string | null;
    @Str({ max: 5 }) retyped!: string | number;
  }

  @Dto('Meta_Over_Child')
  class Meta_Over_Child extends Meta_Over_Parent {
    // A presence decorator replaces the inherited presence (here: drops the @Default). TypeScript
    // cannot widen `withDefault!: string` to `withDefault?: string | null` in a subclass.
    // @ts-expect-error @Optional() needs `key?: T | null`
    @Optional() declare withDefault: string;
    // A type decorator replaces the inherited type, `error` and nested DTO; presence is inherited.
    @Int() declare nested?: Meta_Over_Item | number | null;
    @Doc({ example: 'e' }) declare docs: string | null;
    @Int({ error: 'CHILD_CODE' }) declare retyped: string | number;
  }

  describe('accepts', () => {
    it.each<[string, string, Record<string, unknown>]>([
      ['presence replaced, type kept', 'withDefault', { optional: true, buildBy: 'Str', error: 'PARENT_CODE' }],
      ['type replaced, presence kept', 'nested', { optional: true, buildBy: 'Int' }],
      ['@Doc merged', 'docs', { nullable: true, buildBy: 'Str', doc: { description: 'kept', example: 'e' } }],
      ['type and error replaced', 'retyped', { buildBy: 'Int', error: 'CHILD_CODE' }],
    ])('%s', (_label, key, expected) => {
      const field = collectMeta(Meta_Over_Child).fields.get(key);
      expect(field).toMatchObject(expected);
    });

    it('parent @Default + child @Optional: a missing value stays missing', () => {
      expect(safeParseDto(Meta_Over_Child, { docs: null, retyped: 1 })).toEqual({
        success: true,
        data: { docs: null, retyped: 1 },
      });
    });
  });

  describe('rejects', () => {
    it.each<[string, Record<string, unknown>, string]>([
      ['the replaced type', { withDefault: 'a', nested: 'x', docs: null, retyped: 1 }, 'nested'],
      ['the replaced error code', { docs: null, retyped: 'x' }, 'retyped'],
    ])('%s', (_label, input, field) => {
      const result = safeParseDto(Meta_Over_Child, input);
      expect(result.success).toBe(false);
      expect(result.success ? [] : result.details.map((detail) => detail.field)).toEqual([field]);
    });
  });

  describe('edge cases', () => {
    it('no inherited nested DTO or default leaks into the replaced field', () => {
      expect(collectMeta(Meta_Over_Parent).fields.get('nested')?.buildBy).toBe('Nested');
      expect(collectMeta(Meta_Over_Child).fields.get('nested')?.buildBy).not.toBe('Nested');
      expect(collectMeta(Meta_Over_Child).fields.get('withDefault')?.default).toBeUndefined();
    });
  });
});

describe('isDto / dtoName', () => {
  it.each<[string, unknown, boolean]>([
    ['a @Dto class', Meta_Base, true],
    ['a @Dto subclass', Meta_Child, true],
    ['a subclass without its own @Dto', Meta_Undecorated, false],
    ['a mapped class', PartialDto(Meta_Base), false],
    ['a plain class', Meta_Plain, false],
    ['a string', 'Meta_Base', false],
    ['null', null, false],
    ['undefined', undefined, false],
    ['an object', {}, false],
  ])('isDto(%s) → %s', (_label, value, expected) => {
    expect(isDto(value)).toBe(expected);
  });

  it.each<[string, object, string]>([
    ['the @Dto name', Meta_Child, 'Meta_Child'],
    ['else the class name', Meta_Undecorated, 'Meta_Undecorated'],
    ['a mapped class', PartialDto(Meta_Base), 'PartialMeta_Base'],
  ])('dtoName: %s', (_label, cls, expected) => {
    expect(dtoName(cls)).toBe(expected);
  });
});

describe('prototypeOf', () => {
  describe('accepts', () => {
    it.each([
      ['a plain class', class Plain {}],
      ['an abstract-like class', class Base {}],
    ])('returns the prototype of %s', (_name, cls) => {
      expect(prototypeOf(cls)).toBe(cls.prototype);
    });
  });

  describe('edge cases', () => {
    it('sees methods declared on the class', () => {
      class WithMethod {
        run(): string {
          return 'ran';
        }
      }
      expect(Object.getOwnPropertyNames(prototypeOf(WithMethod))).toEqual(['constructor', 'run']);
    });
  });
});

describe('classNameOf', () => {
  describe('accepts', () => {
    it.each<[string, object, string]>([
      ['a declared class', Meta_Plain, 'Meta_Plain'],
      ['a class expression', (() => class {})(), ''],
      ['a DTO (not its @Dto name)', Meta_Base, 'Meta_Base'],
    ])('%s → %s', (_label, cls, expected) => {
      expect(classNameOf(cls)).toBe(expected);
    });
  });
});

describe('decoratedField', () => {
  describe('accepts', () => {
    it('an instance property: the field entry of its class', () => {
      class Meta_Decorated {}
      expect(decoratedField(prototypeOf(Meta_Decorated), 'a', 'X')).toBe(ownField(Meta_Decorated, 'a'));
    });

    it('a field named like an Object.prototype member, but in another case', () => {
      class Meta_Cased {}
      expect(decoratedField(prototypeOf(Meta_Cased), 'ToString', 'Str')).toEqual({ key: 'ToString' });
    });
  });

  describe('rejects', () => {
    it('a static property (the target is the class): nothing is recorded on Function', () => {
      class Meta_Static {}
      expect(() => decoratedField(Meta_Static, 'a', 'Int')).toThrow(
        "nest-zod-kit: @Int cannot decorate a static property ('Meta_Static.a'). Decorate an instance property.",
      );
      expect(hasOwnMeta(Function)).toBe(false);
    });

    it.each(['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', '__defineGetter__'])(
      'a field named %s (an Object.prototype member: a missing key would read as the inherited one, F-D)',
      (key) => {
        class Meta_Inherited {}
        expect(() => decoratedField(prototypeOf(Meta_Inherited), key, 'Str')).toThrow(
          `nest-zod-kit: 'Meta_Inherited.${key}': a field cannot be named after a member of Object.prototype (every object inherits '${key}'). Rename it.`,
        );
        expect(ownMeta(Meta_Inherited).fields.has(key)).toBe(false);
      },
    );

    it('a decorator on a field named toString throws when the class is declared', () => {
      expect(() => {
        class Meta_ToStringField {
          @Str({ max: 3 }) toString!: string;
        }
        return Meta_ToStringField;
      }).toThrow(
        "nest-zod-kit: 'Meta_ToStringField.toString': a field cannot be named after a member of Object.prototype",
      );
    });
  });
});
