import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Check, Dto, type DtoClass, dtoName, Int, isDto, schemaOf, Str } from '../../../src/core/index.js';
import { decoratorMessages } from '../../../src/core/code-messages.js';
import { collectMeta } from '../../../src/core/metadata.js';
import { store } from '../../../src/core/metadata-store.js';
import { fail, jsonDocument, jsonSchema, ok, uniqueName } from '../helpers.js';

describe('@Dto', () => {
  @Dto('Class_PublicName')
  class Class_Internal {
    @Str({ max: 5 }) name!: string;
  }

  describe('accepts', () => {
    it('registers the name: isDto and dtoName', () => {
      expect(isDto(Class_Internal)).toBe(true);
      expect(dtoName(Class_Internal)).toBe('Class_PublicName');
    });

    it('names the OpenAPI component by the @Dto name, not the class name', () => {
      expect(jsonDocument(Class_Internal).$ref).toBe('#/definitions/Class_PublicName');
    });

    it('the same class decorated twice with the same name', () => {
      const name = uniqueName('Class_Twice');
      class Class_Twice {
        // Not decorated, so not a field.
        note?: string;
      }
      Dto(name)(Class_Twice);
      expect(() => {
        Dto(name)(Class_Twice);
      }).not.toThrow();
      expect(dtoName(Class_Twice)).toBe(name);
    });

    @Dto('Class_WithConstructor')
    class Class_WithConstructor {
      @Int() n!: number;
      constructor(readonly label: string) {}
    }
    @Dto('Class_Abstract')
    abstract class Class_Abstract {
      @Int() n!: number;
    }

    it('a class whose constructor takes arguments, and an abstract class', () => {
      expect(ok(Class_WithConstructor, { n: 1 })).toEqual({ n: 1 });
      expect(ok(Class_Abstract, { n: 2 })).toEqual({ n: 2 });
    });

    @Dto('Class_Documented', { description: 'Documented.' })
    class Class_Documented {
      @Int() n!: number;
    }

    it('stores the doc for OpenAPI', () => {
      expect(jsonSchema(Class_Documented, 'Class_Documented').description).toBe('Documented.');
    });
  });

  describe('rejects', () => {
    @Dto('Class_Duplicate')
    class Class_First {
      // Not decorated, so not a field.
      note?: string;
    }

    it('one name on two classes', () => {
      class Class_Second {
        // Not decorated, so not a field.
        note?: string;
      }
      expect(() => {
        Dto('Class_Duplicate')(Class_Second);
      }).toThrow("nest-zod-kit: two classes use @Dto('Class_Duplicate'). DTO names must be unique.");
      expect(dtoName(Class_First)).toBe('Class_Duplicate');
      expect(isDto(Class_Second)).toBe(false);
    });

    it.each([
      ['a space', 'Class Odd'],
      ['a slash', 'Class/Odd'],
      ['a tilde', 'Class~Odd'],
      ['a dollar sign', 'Class$Odd'],
      ['Bangla', 'চাকরি'],
      ['an emoji', 'Job🚀'],
      ['a line break', 'Class\nOdd'],
    ])('a name OpenAPI cannot use as a component key (%s), when the class is declared', (_label, name) => {
      class Class_BadName {
        note?: string;
      }
      expect(() => {
        Dto(name)(Class_BadName);
      }).toThrow(
        `nest-zod-kit: @Dto('${name}'): a DTO name is an OpenAPI component name and may hold only letters, digits, '.', '_' and '-'.`,
      );
      expect(isDto(Class_BadName)).toBe(false);
    });

    it('a class name that is no component name, used by @Dto()', () => {
      class Class$Dollar {
        note?: string;
      }
      expect(() => {
        Dto()(Class$Dollar);
      }).toThrow("nest-zod-kit: @Dto('Class$Dollar'): a DTO name is an OpenAPI component name");
    });

    it("the package's own component name ValidationFailedResponse (regression: it silently replaced the user's DTO)", () => {
      class Class_Reserved {
        mine?: string;
      }
      expect(() => {
        Dto('ValidationFailedResponse')(Class_Reserved);
      }).toThrow(
        "nest-zod-kit: @Dto('ValidationFailedResponse'): the package documents its own component under this name. Choose another.",
      );
      expect(isDto(Class_Reserved)).toBe(false);
    });
  });

  describe('edge cases', () => {
    it.each<[string, unknown]>([
      ['a string', 'Class_PublicName'],
      ['null', null],
      ['a plain object', {}],
      [
        'a class without decorators',
        class {
          note?: string;
        },
      ],
    ])('isDto(%s) is false', (_label, value) => {
      expect(isDto(value)).toBe(false);
    });

    it('dtoName of a class without @Dto is its class name', () => {
      class Class_Nameless {
        // Not decorated, so not a field.
        note?: string;
      }
      expect(dtoName(Class_Nameless)).toBe('Class_Nameless');
    });

    it('a subclass does not inherit @Dto, and without decorators of its own is not a DTO', () => {
      class Class_Sub extends Class_Internal {}
      expect(isDto(Class_Sub)).toBe(false);
      expect(dtoName(Class_Sub)).toBe('Class_Sub');
      expect(() => schemaOf(Class_Sub)).toThrow("nest-zod-kit: Class_Sub is not a DTO. Add @Dto('Class_Sub') to it.");
    });

    @Dto('Class_SubDto')
    class Class_SubDto extends Class_Internal {}

    it('a subclass with its own @Dto has the parent fields', () => {
      expect(isDto(Class_SubDto)).toBe(true);
      expect(ok(Class_SubDto, { name: 'a' })).toEqual({ name: 'a' });
    });

    @Dto('Class_EmptyDoc', {})
    class Class_EmptyDoc {
      // Not decorated, so not a field.
      note?: string;
    }

    it.each(['Class.Dotted', 'class-dashed', 'Class_9', 'A'])(
      'a name with letters, digits, ., _ and - (%s)',
      (base) => {
        const name = uniqueName(base);
        class Class_GoodName {
          note?: string;
        }
        Dto(name)(Class_GoodName);
        expect(dtoName(Class_GoodName)).toBe(name);
      },
    );

    it('an empty doc adds nothing', () => {
      expect(jsonSchema(Class_EmptyDoc, 'Class_EmptyDoc')).toEqual({
        type: 'object',
        properties: {},
        additionalProperties: false,
      });
    });
  });
});

describe('@Dto() without a name', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  /** A class named `name`, as a minifier would leave it. */
  function classNamed(name: string): abstract new () => unknown {
    // eslint-disable-next-line @typescript-eslint/no-extraneous-class -- only the name matters
    const cls = class {};
    Object.defineProperty(cls, 'name', { value: name });
    return cls;
  }

  /** `name`, free again: a test that needs a fixed short name can run twice in one process. */
  function released(name: string): string {
    store.dtoNames.delete(name);
    return name;
  }

  @Dto()
  class Class_AutoNamed {
    @Int() n!: number;
  }

  describe('accepts', () => {
    it('uses the class name', () => {
      expect(isDto(Class_AutoNamed)).toBe(true);
      expect(dtoName(Class_AutoNamed)).toBe('Class_AutoNamed');
      expect(jsonDocument(Class_AutoNamed).$ref).toBe('#/definitions/Class_AutoNamed');
      expect(ok(Class_AutoNamed, { n: 1 })).toEqual({ n: 1 });
    });

    it('with a doc only: Dto(undefined, doc)', () => {
      const name = uniqueName('Class_AutoDocumented');
      const cls = classNamed(name);
      Dto(undefined, { description: 'Auto.' })(cls);
      expect(dtoName(cls)).toBe(name);
      expect(collectMeta(cls).doc).toStrictEqual({ description: 'Auto.' });
    });

    it('does not warn for a readable class name', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      Dto()(classNamed(uniqueName('Class_Readable')));
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('rejects', () => {
    it('an anonymous class: there is no name to use', () => {
      expect(() => {
        Dto()(classNamed(''));
      }).toThrow("nest-zod-kit: @Dto() needs a name for an anonymous class: @Dto('CreateJobRequest').");
    });

    it('an empty name', () => {
      expect(() => {
        Dto('')(classNamed('Class_EmptyName'));
      }).toThrow("nest-zod-kit: @Dto('') needs a name.");
    });
  });

  describe('edge cases', () => {
    it.each(['Zx', 'Q'])('warns when the class name looks minified (%s)', (name) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const cls = classNamed(released(name));
      Dto()(cls);
      expect(dtoName(cls)).toBe(name);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        `nest-zod-kit: @Dto() named the DTO '${name}' after its class, which looks minified. Give it a name: @Dto('CreateJobRequest').`,
      );
    });

    it('does not warn for a short name given explicitly', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      Dto(released('Zz'))(classNamed('Class_ExplicitShort'));
      expect(warn).not.toHaveBeenCalled();
    });

    it('does not warn in production', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      Dto()(classNamed(released('Zp')));
      expect(warn).not.toHaveBeenCalled();
    });
  });
});

describe('@Check', () => {
  describe('accepts', () => {
    const bareFn = (r: Class_Bare): boolean => r.n > 0;
    @Dto('Class_Bare')
    @Check(bareFn, { error: 'CLASS_BARE' })
    class Class_Bare {
      @Int() n!: number;
    }

    it('records fn and error only, when path and params are not given', () => {
      const fn = bareFn;
      expect(collectMeta(Class_Bare).checks).toEqual([{ fn, error: 'CLASS_BARE' }]);
      expect(Object.keys(collectMeta(Class_Bare).checks[0] ?? {})).toEqual(['fn', 'error']);
      expect(fail(Class_Bare, { n: 0 })).toEqual([{ field: null, code: 'CLASS_BARE' }]);
    });

    @Dto('Class_Full')
    @Check((r: Class_Full) => r.max >= r.min, { error: 'CLASS_RANGE', path: ['max'], params: { min: 'min' } })
    class Class_Full {
      @Int() min!: number;
      @Int() max!: number;
    }

    it('records path and params when given', () => {
      expect(collectMeta(Class_Full).checks).toEqual([
        { fn: expect.any(Function), error: 'CLASS_RANGE', path: ['max'], params: { min: 'min' } },
      ]);
      expect(fail(Class_Full, { min: 2, max: 1 })).toEqual([
        { field: 'max', code: 'CLASS_RANGE', params: { min: 'min' } },
      ]);
    });

    it('a message registers the code', () => {
      const message = { en: 'Too far.', bn: 'অনেক দূরে।' };
      Check(() => true, { error: 'CLASS_FAR', message });
      expect(decoratorMessages().get('CLASS_FAR')).toEqual(message);
    });

    it('the same message for a code twice', () => {
      Check(() => true, { error: 'CLASS_SAME', message: 'Same.' });
      expect(() => Check(() => true, { error: 'CLASS_SAME', message: 'Same.' })).not.toThrow();
      expect(decoratorMessages().get('CLASS_SAME')).toBe('Same.');
    });

    it('without a message, no message is registered', () => {
      Check(() => true, { error: 'CLASS_SILENT' });
      expect(decoratorMessages().has('CLASS_SILENT')).toBe(false);
    });
  });

  describe('rejects', () => {
    it.each([
      ['lowercase', 'salary_range'],
      ['camelCase', 'salaryRange'],
      ['a leading digit', '1_RANGE'],
      ['a leading underscore', '_RANGE'],
      ['a space', 'SALARY RANGE'],
      ['a dash', 'SALARY-RANGE'],
      ['empty', ''],
      ['Bangla', 'বেতন'],
    ])('an error code that is not UPPER_SNAKE_CASE (%s), when the decorator is created', (_label, error) => {
      expect(() => Check(() => true, { error })).toThrow(
        `nest-zod-kit: @Check error '${error}' must be an UPPER_SNAKE_CASE code, e.g. 'SALARY_RANGE'.`,
      );
    });

    it.each(['TOO_LONG', 'REQUIRED', 'INVALID'])(
      'a message for the built-in code %s: built-in messages are app-wide (regression: it rewrote them everywhere)',
      (error) => {
        expect(() => Check(() => true, { error, message: { en: 'Mine.' } })).toThrow(
          `nest-zod-kit: @Check: 'message' needs a code of your own: '${error}' is built in and its message is app-wide. Reword built-in codes in messages.catalog.`,
        );
        expect(decoratorMessages().has(error)).toBe(false);
      },
    );

    it('a bad code does not register its message', () => {
      expect(() => Check(() => true, { error: 'bad_code', message: 'Bad.' })).toThrow('UPPER_SNAKE_CASE');
      expect(decoratorMessages().has('bad_code')).toBe(false);
    });

    it('two different messages for one code, in production', () => {
      vi.stubEnv('NODE_ENV', 'production');
      try {
        Check(() => true, { error: 'CLASS_CLASH', message: 'One.' });
        expect(() => Check(() => true, { error: 'CLASS_CLASH', message: { en: 'Two.' } })).toThrow(
          "nest-zod-kit: code 'CLASS_CLASH' was given two different messages.",
        );
        expect(decoratorMessages().get('CLASS_CLASH')).toBe('One.');
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('two different messages for one code, outside production: the new one wins, with a warning (hot reload)', () => {
      vi.stubEnv('NODE_ENV', 'development');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        Check(() => true, { error: 'CLASS_RELOADED', message: 'One.' });
        Check(() => true, { error: 'CLASS_RELOADED', message: 'Two.' });
        expect(decoratorMessages().get('CLASS_RELOADED')).toBe('Two.');
        expect(warn).toHaveBeenCalledExactlyOnceWith(
          "nest-zod-kit: code 'CLASS_RELOADED' was given another message (hot reload?); the new one is used. In production two different messages for one code are an error.",
        );
      } finally {
        warn.mockRestore();
        vi.unstubAllEnvs();
      }
    });
  });

  describe('edge cases', () => {
    it.each(['A', 'X1', 'A_B_C', 'TOO_LONG_2'])('the shortest and digit codes are valid (%s)', (error) => {
      expect(() => Check(() => true, { error })).not.toThrow();
    });

    it('a built-in code without a message is fine (only its message is app-wide)', () => {
      expect(() => Check(() => true, { error: 'TOO_LONG' })).not.toThrow();
    });

    it('a code of your own that only looks like a built-in one may have a message', () => {
      expect(() => Check(() => true, { error: 'TOO_LONG_NAME', message: 'Name too long.' })).not.toThrow();
      expect(decoratorMessages().get('TOO_LONG_NAME')).toBe('Name too long.');
    });

    @Dto('Class_Many')
    @Check(() => false, { error: 'CLASS_TOP' })
    @Check(() => false, { error: 'CLASS_BOTTOM' })
    class Class_Many {
      // Not decorated, so not a field.
      note?: string;
    }

    it('several checks on one class run and report in source order (regression: they ran bottom-up)', () => {
      expect(fail(Class_Many, {})).toStrictEqual([
        { field: null, code: 'CLASS_TOP' },
        { field: null, code: 'CLASS_BOTTOM' },
      ]);
    });

    it("'first' mode with two checks on one path keeps the upper one", () => {
      @Dto(uniqueName('Class_FirstWins'))
      @Check(() => false, { error: 'CLASS_UPPER', path: ['a'] })
      @Check(() => false, { error: 'CLASS_LOWER', path: ['a'] })
      class Class_FirstWins {
        @Int() a!: number;
      }
      expect(fail(Class_FirstWins, { a: 1 }, 'first')).toStrictEqual([{ field: 'a', code: 'CLASS_UPPER' }]);
    });

    it('works without @Dto (but the class then has no OpenAPI name)', () => {
      @Check(() => false, { error: 'CLASS_NO_DTO' })
      class Class_NoDto {
        // Not decorated, so not a field.
        note?: string;
      }
      expect(fail(Class_NoDto, {})).toEqual([{ field: null, code: 'CLASS_NO_DTO' }]);
      expect(isDto(Class_NoDto)).toBe(false);
    });
  });

  describe('types', () => {
    it('path keys must be fields of the class', () => {
      @Check((r: Class_Typed) => r.a > 0, {
        error: 'CLASS_TYPED',
        // @ts-expect-error 'nope' is not a key of Class_Typed
        path: ['nope'],
      })
      class Class_Typed {
        a!: number;
      }
      expect(collectMeta(Class_Typed).checks[0]?.path).toEqual(['nope']);
    });

    it('a nested path: the first key must be a field, the rest is free', () => {
      @Check((r: Class_Nested) => r.salary.max > 0, { error: 'CLASS_NESTED', path: ['salary', 'max'] })
      class Class_Nested {
        salary!: { max: number };
      }
      expect(collectMeta(Class_Nested).checks[0]?.path).toEqual(['salary', 'max']);
    });

    it('@Dto and @Check on a class with a protected or private constructor (regression: did not compile)', () => {
      const guarded = uniqueName('Class_Guarded');
      @Dto(guarded)
      @Check((r: Class_Guarded) => r.a > 0, { error: 'CLASS_GUARDED', path: ['a'] })
      class Class_Guarded {
        @Int() a!: number;
        protected constructor() {
          // A factory builds it.
        }
      }
      @Dto(uniqueName('Class_Hidden'))
      @Check((r: Class_Hidden) => r.a > 0, { error: 'CLASS_HIDDEN' })
      class Class_Hidden {
        @Int() a!: number;
        private constructor() {
          // A factory builds it.
        }
      }
      expect(dtoName(Class_Guarded)).toBe(guarded);
      expect(isDto(Class_Hidden)).toBe(true);
      expect(fail(Class_Guarded as unknown as DtoClass, { a: 0 })).toEqual([{ field: 'a', code: 'CLASS_GUARDED' }]);
    });

    it('the check must be about the class it decorates (regression: any class compiled)', () => {
      class Class_Other {
        b!: string;
      }
      // @ts-expect-error a check of Class_Typed2 on Class_Other
      @Check((r: Class_Typed2) => r.a > 0, { error: 'CLASS_WRONG_CLASS' })
      class Class_Wrong extends Class_Other {}
      class Class_Typed2 {
        a!: number;
      }
      expect(collectMeta(Class_Wrong).checks).toHaveLength(1);
    });
  });
});
