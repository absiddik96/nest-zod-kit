/* eslint-disable @typescript-eslint/no-extraneous-class -- empty classes are what DTO names are registered for */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dto, Int, PaginationQuery, schemaOf } from '../../src/core/index.js';
import {
  BuiltinDto,
  dtoClassNamed,
  dtoNameCount,
  isBuiltinName,
  isComponentName,
  isProduction,
  registerDtoName,
  RESERVED_DTO_NAMES,
  wasRedeclared,
} from '../../src/core/dto-names.js';
import { dtoName, isDto, ownMeta } from '../../src/core/metadata.js';
import { store } from '../../src/core/metadata-store.js';
import { uniqueName } from './helpers.js';

describe('registerDtoName', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /** A class with a given class name, as a module evaluated again (hot reload) would declare it. */
  function classNamed(name: string): object {
    const cls = class {};
    Object.defineProperty(cls, 'name', { value: name });
    return cls;
  }

  /** Who holds `name` now. */
  const owner = (name: string): object | undefined => store.dtoNames.get(name)?.cls;

  describe('accepts', () => {
    it('the same name for the same class again', () => {
      const name = uniqueName('DtoNames_Owned');
      const cls = classNamed(name);
      const count = dtoNameCount();
      expect(registerDtoName(name, cls)).toBe(true);
      expect(dtoNameCount()).toBe(count + 1);
      expect(registerDtoName(name, cls)).toBe(true);
      expect(dtoNameCount()).toBe(count + 1);
      expect(owner(name)).toBe(cls);
    });

    it('a class with the same class name (hot reload): the new one wins, with a warning', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const name = uniqueName('DtoNames_Hmr');
      const first = classNamed(name);
      const second = classNamed(name);
      registerDtoName(name, first);
      expect(registerDtoName(name, second)).toBe(true);
      expect(owner(name)).toBe(second);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        `nest-zod-kit: @Dto class ${name} was declared again (hot reload?); the new one is used.`,
      );
      expect(wasRedeclared(name)).toBe(true);
      expect(wasRedeclared(uniqueName('DtoNames_Never'))).toBe(false);
    });

    it('a hot reload is remembered when the package itself is evaluated again (lifecycle L8)', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const name = uniqueName('DtoNames_HmrKept');
      registerDtoName(name, classNamed(name));
      registerDtoName(name, classNamed(name));
      vi.resetModules();
      const again = await import('../../src/core/dto-names.js');
      expect(again.wasRedeclared).not.toBe(wasRedeclared);
      expect(again.wasRedeclared(name)).toBe(true);
    });

    it('a project DTO takes the name of a built-in one, which loses it', () => {
      const name = uniqueName('DtoNames_Builtin');
      const builtin = classNamed('A');
      ownMeta(builtin).name = name;
      registerDtoName(name, builtin, { builtin: true });
      const project = classNamed('B');
      expect(registerDtoName(name, project)).toBe(true);
      expect(owner(name)).toBe(project);
      expect(ownMeta(builtin).name).toBeUndefined();
    });

    it('a project DTO with the class name of the built-in one takes the name, in production too', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const name = uniqueName('DtoNames_SameClassName');
      const builtin = classNamed(name);
      registerDtoName(name, builtin, { builtin: true });
      const project = classNamed(name);
      expect(registerDtoName(name, project)).toBe(true);
      expect(owner(name)).toBe(project);
    });

    it('a built-in DTO declared after a project one gives way silently', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const name = uniqueName('DtoNames_Late');
      const project = classNamed(name);
      registerDtoName(name, project);
      expect(registerDtoName(name, classNamed(name), { builtin: true })).toBe(false);
      expect(owner(name)).toBe(project);
      expect(warn).not.toHaveBeenCalled();
    });

    it('a built-in declared again (its module evaluated again): the new one takes the name, the earlier one loses it', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const name = uniqueName('DtoNames_Twice');
      const first = classNamed('Builtin');
      ownMeta(first).name = name;
      registerDtoName(name, first, { builtin: true });
      const second = classNamed('Builtin');
      expect(registerDtoName(name, second, { builtin: true })).toBe(true);
      expect(owner(name)).toBe(second);
      expect(ownMeta(first).name).toBeUndefined();
      expect(isBuiltinName(name)).toBe(true);
      expect(warn).not.toHaveBeenCalled();
    });

    it('BuiltinDto on a class with a protected constructor compiles', () => {
      const name = uniqueName('DtoNames_Guarded');
      @BuiltinDto(name)
      class DtoNames_Guarded {
        protected constructor() {
          // A factory builds it.
        }
      }
      expect(dtoName(DtoNames_Guarded)).toBe(name);
    });

    describe('a built-in declared again has the schemas of the earlier one built again, without the name (lifecycle #5)', () => {
      /** A built-in DTO with one field, its request and response schemas built (they carry the name as their id). */
      function builtWith(name: string): { cls: new () => unknown; request: unknown; response: unknown } {
        class DtoNames_Yielding {
          @Int() n!: number;
        }
        BuiltinDto(name)(DtoNames_Yielding);
        const request = schemaOf(DtoNames_Yielding);
        const response = schemaOf(DtoNames_Yielding, 'response');
        expect([request.meta(), response.meta()]).toEqual([{ id: name }, { id: name }]);
        return { cls: DtoNames_Yielding, request, response };
      }

      it('to the same built-in declared again', () => {
        const name = uniqueName('DtoNames_Yield');
        const { cls, request, response } = builtWith(name);
        class DtoNames_Again {
          @Int() n!: number;
        }
        BuiltinDto(name)(DtoNames_Again);
        expect(isDto(cls)).toBe(false);
        const rebuilt = [schemaOf(cls), schemaOf(cls, 'response')];
        expect(rebuilt[0]).not.toBe(request);
        expect(rebuilt[1]).not.toBe(response);
        expect(rebuilt.map((schema) => schema.meta())).toEqual([undefined, undefined]);
        expect(schemaOf(cls).parse({ n: 1 })).toEqual({ n: 1 });
      });
    });

    it('a built-in that gives its name away keeps a name it carries under another', () => {
      const name = uniqueName('DtoNames_Renamed');
      const builtin = classNamed('Builtin');
      ownMeta(builtin).name = 'DtoNames_OtherName';
      registerDtoName(name, builtin, { builtin: true });
      registerDtoName(name, classNamed('Project'));
      expect(ownMeta(builtin).name).toBe('DtoNames_OtherName');
    });
  });

  describe('rejects', () => {
    it('the same name on another class', () => {
      const name = uniqueName('DtoNames_Taken');
      const first = classNamed('Owner');
      registerDtoName(name, first);
      expect(() => registerDtoName(name, classNamed('Other'))).toThrow(
        `nest-zod-kit: two classes use @Dto('${name}'). DTO names must be unique.`,
      );
      expect(owner(name)).toBe(first);
    });

    it('in production, two classes with the same class name (no hot reload there)', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const name = uniqueName('DtoNames_HmrProd');
      const first = classNamed(name);
      registerDtoName(name, first);
      expect(() => registerDtoName(name, classNamed(name))).toThrow(
        `nest-zod-kit: two classes use @Dto('${name}'). DTO names must be unique.`,
      );
      expect(owner(name)).toBe(first);
      expect(warn).not.toHaveBeenCalled();
    });

    it('a project DTO taking the name of a built-in whose schema was built: a clear error, the built-in keeps it (lifecycle L2)', () => {
      const name = uniqueName('DtoNames_LateProject');
      class DtoNames_UsedBuiltin {
        @Int() n!: number;
      }
      BuiltinDto(name)(DtoNames_UsedBuiltin);
      schemaOf(DtoNames_UsedBuiltin);
      class DtoNames_LateProject {}
      expect(() => {
        Dto(name)(DtoNames_LateProject);
      }).toThrow(
        `nest-zod-kit: @Dto('${name}') (class DtoNames_LateProject) is declared after the built-in ${name} was used. ` +
          `Declare your ${name} first: import its module before any DTO that uses the built-in one is built.`,
      );
      expect(owner(name)).toBe(DtoNames_UsedBuiltin);
      expect(dtoName(DtoNames_UsedBuiltin)).toBe(name);
    });

    it("the real PaginationQuery, once its schema was built: declaring @Dto('PaginationQuery') throws (lifecycle F5/L2)", () => {
      schemaOf(PaginationQuery);
      class DtoNames_OwnPaginationQuery {}
      expect(() => {
        Dto('PaginationQuery')(DtoNames_OwnPaginationQuery);
      }).toThrow(
        "nest-zod-kit: @Dto('PaginationQuery') (class DtoNames_OwnPaginationQuery) is declared after the built-in PaginationQuery was used.",
      );
      expect(dtoName(PaginationQuery)).toBe('PaginationQuery');
    });
  });
});

describe('BuiltinDto', () => {
  @BuiltinDto('DtoNames_BuiltinDecorated')
  class DtoNames_BuiltinDecorated {}

  describe('accepts', () => {
    it('names the class like @Dto', () => {
      expect(isDto(DtoNames_BuiltinDecorated)).toBe(true);
      expect(dtoName(DtoNames_BuiltinDecorated)).toBe('DtoNames_BuiltinDecorated');
    });

    it('a project DTO declared later takes the name: the built-in one is no DTO then, so no schema id is used twice', () => {
      const name = uniqueName('DtoNames_BuiltinFirst');
      class DtoNames_BuiltinClass {
        @Int() page!: number;
      }
      const builtin = DtoNames_BuiltinClass;
      BuiltinDto(name)(builtin);
      class DtoNames_ProjectClass {
        @Int() size!: number;
      }
      const project = DtoNames_ProjectClass;
      Dto(name)(project);
      expect(isDto(builtin)).toBe(false);
      expect(dtoName(project)).toBe(name);
      expect(store.dtoNames.get(name)?.cls).toBe(project);
      expect(schemaOf(project).meta()?.id).toBe(name);
      expect(schemaOf(builtin).meta()?.id).toBeUndefined();
    });

    it('declared after a project DTO with its name, it stays unnamed', () => {
      const name = uniqueName('DtoNames_BuiltinLate');
      class DtoNames_ProjectClass {
        @Int() size!: number;
      }
      const project = DtoNames_ProjectClass;
      Dto(name)(project);
      class DtoNames_BuiltinClass {
        @Int() page!: number;
      }
      const builtin = DtoNames_BuiltinClass;
      BuiltinDto(name)(builtin);
      expect(isDto(builtin)).toBe(false);
      expect(store.dtoNames.get(name)?.cls).toBe(project);
    });
  });
});

describe('isProduction', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe('accepts', () => {
    it.each<[string, string | undefined, boolean]>([
      ['production', 'production', true],
      ['development', 'development', false],
      ['unset', undefined, false],
    ])('NODE_ENV %s → %s', (_label, value, expected) => {
      vi.stubEnv('NODE_ENV', value);
      expect(isProduction()).toBe(expected);
    });
  });

  describe('edge cases', () => {
    it('a runtime without process (a browser) is not production', () => {
      vi.stubGlobal('process', undefined);
      const production = isProduction();
      vi.unstubAllGlobals();
      expect(production).toBe(false);
    });

    it('a process without env (a bundler shim) is not production', () => {
      vi.stubGlobal('process', {});
      const production = isProduction();
      vi.unstubAllGlobals();
      expect(production).toBe(false);
    });

    it('is written so a bundler folds it: no `typeof process` guard (regression: false in every browser bundle)', () => {
      const source = isProduction.toString();
      expect(source).not.toContain('typeof process');
      expect(source).toContain('process.env.NODE_ENV');
    });
  });
});

describe('isComponentName', () => {
  describe('accepts', () => {
    it.each(['A', 'Job', 'Job.Request', 'job-request', 'Job_2', '9'])('%s', (name) => {
      expect(isComponentName(name)).toBe(true);
    });
  });

  describe('rejects', () => {
    it.each(['', 'Job Request', 'Job/Request', 'Job~1', 'Job$', 'চাকরি', 'Job\n', '#/x'])('%j', (name) => {
      expect(isComponentName(name)).toBe(false);
    });
  });
});

describe('dtoClassNamed', () => {
  describe('accepts', () => {
    it('the class that holds a name', () => {
      const name = uniqueName('DtoNames_Held');
      @Dto(name)
      class DtoNames_Held {}
      expect(dtoClassNamed(name)).toBe(DtoNames_Held);
    });
  });

  describe('edge cases', () => {
    it.each(['DtoNames_Nobody', '__proto__', 'constructor'])('a name nobody holds (%s) → undefined', (name) => {
      expect(dtoClassNamed(name)).toBeUndefined();
    });

    it('the package reserves ValidationFailedResponse', () => {
      expect([...RESERVED_DTO_NAMES]).toStrictEqual(['ValidationFailedResponse']);
    });
  });
});
