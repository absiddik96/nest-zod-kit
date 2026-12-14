import 'reflect-metadata';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  Check,
  Default,
  Dto,
  Int,
  IntersectDto,
  isDto,
  Nullable,
  OmitDto,
  Optional,
  Paginated,
  PartialDto,
  PickDto,
  RequiredIf,
  Str,
} from '../../src/core/index.js';
import { collectMeta } from '../../src/core/metadata.js';
import { fail, jsonDocument, jsonSchema, ok, respond, respondFail, uniqueName } from './helpers.js';
import { store } from '../../src/core/metadata-store.js';

@Dto('Mapped_Job')
@Check((job: Mapped_Job) => job.max >= job.min, { error: 'MAPPED_RANGE', path: ['max'] })
class Mapped_Job {
  @Str({ min: 1, max: 5 }) company!: string;
  @Default('applied') @Str({ max: 10 }) status!: string;
  @Nullable() @Str({ max: 5 }) note!: string | null;
  @Optional() @Str({ max: 5 }) kind?: string | null;
  @RequiredIf((job: Mapped_Job) => job.kind === 'paid') @Int() price?: number | null;
  @Int() min!: number;
  @Int() max!: number;
}

@Dto('Mapped_Extra')
@Check((extra: Mapped_Extra) => extra.tag !== 'bad', { error: 'MAPPED_TAG', path: ['tag'] })
class Mapped_Extra {
  @Str({ max: 3 }) tag!: string;
  @Int({ min: 10 }) min!: number;
}

@Dto('Mapped_Retyped')
class Mapped_Retyped {
  @Str({ max: 3 }) min!: string;
}

@Dto('Mapped_PartialJob')
class Mapped_PartialJob extends PartialDto(Mapped_Job) {
  @Int({ min: 0 }) expectedVersion!: number;
}

@Dto('Mapped_PickJob')
class Mapped_PickJob extends PickDto(Mapped_Job, ['company', 'status', 'min', 'max']) {}

@Dto('Mapped_OmitJob')
class Mapped_OmitJob extends OmitDto(Mapped_Job, ['note', 'kind', 'price']) {}

@Dto('Mapped_JobExtra')
class Mapped_JobExtra extends IntersectDto(Mapped_Job, Mapped_Extra) {}

describe('PartialDto', () => {
  describe('accepts', () => {
    it.each<[string, object, object]>([
      ['only its own required field', { expectedVersion: 1 }, { expectedVersion: 1 }],
      ['null clears a field', { expectedVersion: 1, company: null }, { expectedVersion: 1, company: null }],
      ['blank clears a field', { expectedVersion: 1, note: '  ' }, { expectedVersion: 1, note: null }],
      ['a value', { expectedVersion: 1, company: ' Acme ' }, { expectedVersion: 1, company: 'Acme' }],
      // RequiredIf is dropped: its condition would make a PATCH fail on fields it did not send.
      [
        'the former RequiredIf field missing',
        { expectedVersion: 1, kind: 'paid' },
        { expectedVersion: 1, kind: 'paid' },
      ],
      // Checks are dropped: their fields may be missing.
      [
        'values the dropped check would reject',
        { expectedVersion: 1, min: 5, max: 1 },
        { expectedVersion: 1, min: 5, max: 1 },
      ],
    ])('%s', (_label, input, expected) => {
      expect(ok(Mapped_PartialJob, input)).toEqual(expected);
    });

    it('drops defaults: a missing field stays missing', () => {
      expect('status' in ok(Mapped_PartialJob, { expectedVersion: 1 })).toBe(false);
    });
  });

  describe('rejects', () => {
    it.each<[string, object, object[]]>([
      ['its own required field missing', {}, [{ field: 'expectedVersion', code: 'REQUIRED' }]],
      [
        'a rule of the source',
        { expectedVersion: 1, company: 'toolong' },
        [{ field: 'company', code: 'TOO_LONG', params: { max: 5 } }],
      ],
      ['an unknown key', { expectedVersion: 1, x: 1 }, [{ field: 'x', code: 'UNKNOWN_FIELD' }]],
    ])('%s', (_label, input, expected) => {
      expect(fail(Mapped_PartialJob, input)).toEqual(expected);
    });
  });

  describe('edge cases', () => {
    it('the returned class has no @Dto and is named after the source', () => {
      const Partial = PartialDto(Mapped_Job);
      expect(Partial.name).toBe('PartialMapped_Job');
      expect(isDto(Partial)).toBe(false);
      expect(collectMeta(Partial).checks).toEqual([]);
    });

    it('can be parsed directly, without a subclass', () => {
      expect(ok(PartialDto(Mapped_Job), {})).toEqual({});
    });

    it('does not change the source', () => {
      expect(fail(Mapped_Job, { min: 1, max: 1, note: null })).toEqual([{ field: 'company', code: 'REQUIRED' }]);
      expect(ok(Mapped_Job, { company: 'a', note: null, min: 1, max: 1 })).toEqual({
        company: 'a',
        status: 'applied',
        note: null,
        min: 1,
        max: 1,
      });
    });

    it('a partial of a partial', () => {
      expect(ok(PartialDto(PartialDto(Mapped_Job)), { company: null })).toEqual({ company: null });
    });

    it('OpenAPI: nothing inherited is required', () => {
      expect(jsonSchema(Mapped_PartialJob, 'Mapped_PartialJob').required).toEqual(['expectedVersion']);
    });
  });

  describe('types', () => {
    it('every field is optional and nullable', () => {
      expectTypeOf<InstanceType<ReturnType<typeof PartialDto<Mapped_Job>>>>().toEqualTypeOf<{
        company?: string | null;
        status?: string | null;
        note?: string | null;
        kind?: string | null;
        price?: number | null;
        min?: number | null;
        max?: number | null;
      }>();
    });
  });
});

describe('PickDto', () => {
  const valid = { company: 'a', min: 1, max: 2 };

  describe('accepts', () => {
    it('only the listed fields, defaults kept', () => {
      expect(ok(Mapped_PickJob, valid)).toEqual({ ...valid, status: 'applied' });
    });

    it('drops checks', () => {
      expect(ok(Mapped_PickJob, { ...valid, min: 5, max: 1 })).toEqual({ ...valid, min: 5, max: 1, status: 'applied' });
    });

    it('an empty list gives an empty DTO', () => {
      expect(ok(PickDto(Mapped_Job, []), {})).toEqual({});
    });
  });

  describe('rejects', () => {
    it.each<[string, object, object[]]>([
      ['a field left out', { ...valid, note: null }, [{ field: 'note', code: 'UNKNOWN_FIELD' }]],
      ['a picked field missing', { min: 1, max: 2 }, [{ field: 'company', code: 'REQUIRED' }]],
    ])('%s', (_label, input, expected) => {
      expect(fail(Mapped_PickJob, input)).toEqual(expected);
    });

    it.each<[string, string[], string]>([
      ['one unknown key', ['nope'], "'Mapped_Job.nope'"],
      ['several unknown keys', ['company', 'nope', 'other'], "'Mapped_Job.nope', 'Mapped_Job.other'"],
      ['a prototype key', ['constructor'], "'Mapped_Job.constructor'"],
    ])('%s throws', (_label, keys, listed) => {
      expect(() => PickDto(Mapped_Job, keys as never)).toThrow(
        `nest-zod-kit: PickDto(Mapped_Job): no field ${listed}.`,
      );
    });
  });

  describe('types', () => {
    it('only the picked keys', () => {
      expectTypeOf<InstanceType<ReturnType<typeof PickDto<Mapped_Job, 'company' | 'min'>>>>().toEqualTypeOf<{
        company: string;
        min: number;
      }>();
      // @ts-expect-error not a key of Mapped_Job
      expect(() => PickDto(Mapped_Job, ['nope'])).toThrow(
        "nest-zod-kit: PickDto(Mapped_Job): no field 'Mapped_Job.nope'.",
      );
    });
  });
});

describe('OmitDto', () => {
  const valid = { company: 'a', min: 1, max: 2 };

  describe('accepts', () => {
    it('all fields but the listed ones, defaults kept, checks dropped', () => {
      expect(ok(Mapped_OmitJob, { ...valid, min: 5 })).toEqual({ ...valid, min: 5, status: 'applied' });
    });

    it('an empty list keeps every field', () => {
      expect([...collectMeta(OmitDto(Mapped_Job, [])).fields.keys()]).toEqual([
        ...collectMeta(Mapped_Job).fields.keys(),
      ]);
    });
  });

  describe('rejects', () => {
    it('an omitted field is unknown', () => {
      expect(fail(Mapped_OmitJob, { ...valid, kind: 'x' })).toEqual([{ field: 'kind', code: 'UNKNOWN_FIELD' }]);
    });

    it('unknown keys throw', () => {
      expect(() => OmitDto(Mapped_Job, ['nope'] as never)).toThrow(
        "nest-zod-kit: OmitDto(Mapped_Job): no field 'Mapped_Job.nope'.",
      );
    });

    it('a method key compiles and throws: a method is no field', () => {
      @Dto(uniqueName('Mapped_WithMethod'))
      class WithMethod {
        @Str({ max: 5 }) name!: string;
        label(): string {
          return this.name;
        }
      }
      expect(() => PickDto(WithMethod, ['label'])).toThrow(
        "nest-zod-kit: PickDto(WithMethod): no field 'WithMethod.label'.",
      );
      expect(() => OmitDto(WithMethod, ['label'])).toThrow(
        "nest-zod-kit: OmitDto(WithMethod): no field 'WithMethod.label'.",
      );
    });
  });

  describe('types', () => {
    it('the other keys', () => {
      expectTypeOf<InstanceType<ReturnType<typeof OmitDto<Mapped_Extra, 'tag'>>>>().toEqualTypeOf<{
        min: number;
      }>();
    });
  });
});

describe('IntersectDto', () => {
  const valid = { company: 'a', note: null, min: 10, max: 20, tag: 'x' };

  describe('accepts', () => {
    it('fields of both, defaults kept', () => {
      expect(ok(Mapped_JobExtra, valid)).toEqual({ ...valid, status: 'applied' });
    });
  });

  describe('rejects', () => {
    it.each<[string, object, object[]]>([
      // The second DTO wins on a clash: `min` is `Int({ min: 10 })`.
      [
        'the second DTO rule on a clash',
        { ...valid, min: 5 },
        [{ field: 'min', code: 'TOO_SMALL', params: { min: 10 } }],
      ],
      ['the check of the first', { ...valid, min: 30 }, [{ field: 'max', code: 'MAPPED_RANGE' }]],
      ['the check of the second', { ...valid, tag: 'bad' }, [{ field: 'tag', code: 'MAPPED_TAG' }]],
      [
        'the fields of both',
        { note: null, min: 10, max: 20 },
        [
          { field: 'company', code: 'REQUIRED' },
          { field: 'tag', code: 'REQUIRED' },
        ],
      ],
    ])('%s', (_label, input, expected) => {
      expect(fail(Mapped_JobExtra, input)).toEqual(expected);
    });
  });

  describe('edge cases', () => {
    it('is named after both and copies the field entries', () => {
      const Both = IntersectDto(Mapped_Job, Mapped_Extra);
      expect(Both.name).toBe('Mapped_JobMapped_Extra');
      expect(isDto(Both)).toBe(false);
      expect(collectMeta(Both).fields.get('min')).not.toBe(collectMeta(Mapped_Extra).fields.get('min'));
      expect(collectMeta(Both).checks.map((check) => check.error)).toEqual(['MAPPED_RANGE', 'MAPPED_TAG']);
    });

    it('a clash of types: the second DTO decides the type of the field', () => {
      expect(ok(IntersectDto(Mapped_Extra, Mapped_Retyped), { tag: 'x', min: 'a' })).toEqual({ tag: 'x', min: 'a' });
    });

    it('with a partial: the checks of the full DTO come back', () => {
      const Both = IntersectDto(PartialDto(Mapped_Job), Mapped_Extra);
      expect(ok(Both, { tag: 'x', min: 10 })).toEqual({ tag: 'x', min: 10 });
    });
  });

  describe('types', () => {
    it('both shapes', () => {
      expectTypeOf<InstanceType<ReturnType<typeof IntersectDto<{ a: string }, { b: number }>>>>().toEqualTypeOf<{
        a: string;
        b: number;
      }>();
    });
  });
});

describe('Paginated', () => {
  @Dto('Mapped_Row')
  class Mapped_Row {
    @Str({ max: 5 }) name!: string;
  }

  @Dto('Mapped_SmallRow')
  class Mapped_SmallRow {
    @Int() n!: number;
  }
  // Created once here, so the tests below do not depend on their order.
  const SmallRowPage = Paginated(Mapped_SmallRow, { max: 2 });

  const page = { items: [{ name: 'a' }], total: 1, page: 1, limit: 20 };

  describe('accepts', () => {
    it('a page of items: a DTO named <Item>Page', () => {
      const Page = Paginated(Mapped_Row);
      expect(isDto(Page)).toBe(true);
      expect(Page.name).toBe('Mapped_RowPage');
      expect(ok(Page, page)).toEqual(page);
    });

    it('as a response: unknown keys are stripped, at the page and in the items', () => {
      expect(respond(Paginated(Mapped_Row), { ...page, items: [{ name: 'a', secret: 1 }], cursor: 'x' })).toEqual(page);
    });

    it('an empty page', () => {
      expect(ok(Paginated(Mapped_Row), { items: [], total: 0, page: 1, limit: 1 })).toEqual({
        items: [],
        total: 0,
        page: 1,
        limit: 1,
      });
    });

    it('is created once per item DTO', () => {
      expect(Paginated(Mapped_Row)).toBe(Paginated(Mapped_Row));
      expect(Paginated(Mapped_Row, { max: 100 })).toBe(Paginated(Mapped_Row));
    });
  });

  describe('rejects', () => {
    it.each<[string, object, object[]]>([
      ['a negative total', { ...page, total: -1 }, [{ field: 'total', code: 'TOO_SMALL', params: { min: 0 } }]],
      ['page 0', { ...page, page: 0 }, [{ field: 'page', code: 'TOO_SMALL', params: { min: 1 } }]],
      ['limit 0', { ...page, limit: 0 }, [{ field: 'limit', code: 'TOO_SMALL', params: { min: 1 } }]],
      [
        'an invalid item',
        { ...page, items: [{ name: 'toolong' }] },
        [{ field: 'items.0.name', code: 'TOO_LONG', params: { max: 5 } }],
      ],
      ['a missing total', { items: [], page: 1, limit: 1 }, [{ field: 'total', code: 'REQUIRED' }]],
    ])('%s (request schema)', (_label, input, expected) => {
      expect(fail(Paginated(Mapped_Row), input)).toEqual(expected);
    });

    it('more items than max', () => {
      expect(fail(SmallRowPage, { ...page, items: [{ n: 1 }, { n: 2 }, { n: 3 }] })).toEqual([
        { field: 'items', code: 'TOO_MANY', params: { max: 2 } },
      ]);
    });

    it('as a response: a wrong type', () => {
      expect(respondFail(Paginated(Mapped_Row), { ...page, total: '1' })).toStrictEqual([
        { field: 'total', code: 'INVALID_TYPE', params: { expected: 'number' } },
      ]);
    });

    it.each<[string, number, string]>([
      ['0', 0, 'max must be a whole number >= 1.'],
      ['a fraction', 2.5, 'max must be a whole number >= 1.'],
      ['Infinity', Number.POSITIVE_INFINITY, 'max must be a whole number >= 1.'],
      ['NaN', Number.NaN, 'max must be a whole number >= 1.'],
    ])('max %s, even for an item DTO that already has a page DTO', (_label, max, message) => {
      expect(() => Paginated(Mapped_Row, { max })).toThrow(`nest-zod-kit: Paginated(Mapped_Row): ${message}`);
    });

    it('another max for an item DTO that already has a page DTO', () => {
      expect(() => Paginated(Mapped_SmallRow, { max: 3 })).toThrow(
        'nest-zod-kit: Paginated(Mapped_SmallRow) was already created with max 2. One item DTO has one page DTO.',
      );
    });

    it('a class without @Dto', () => {
      class Mapped_NotDto {
        name?: string;
      }
      expect(() => Paginated(Mapped_NotDto)).toThrow(
        "nest-zod-kit: Paginated(Mapped_NotDto): Mapped_NotDto is not a DTO. Add @Dto('Mapped_NotDto') to it.",
      );
    });
  });

  describe('edge cases', () => {
    it('the name follows the @Dto name, not the class name', () => {
      const name = uniqueName('Mapped_Named');
      @Dto(name)
      class Mapped_Internal {
        @Int() n!: number;
      }
      expect(Paginated(Mapped_Internal).name).toBe(`${name}Page`);
    });

    it('OpenAPI: a named component with the four fields, maxItems from max', () => {
      const Page = Paginated(Mapped_Row);
      expect(jsonDocument(Page).$ref).toBe('#/definitions/Mapped_RowPage');
      const schema = jsonSchema(Page, 'Mapped_RowPage');
      expect(schema.required).toEqual(['items', 'total', 'page', 'limit']);
      expect(schema.description).toBe('A page of Mapped_Row.');
      expect(schema.properties?.items).toStrictEqual({
        type: 'array',
        maxItems: 100,
        items: { allOf: [{ $ref: '#/definitions/Mapped_Row' }] },
      });
    });

    it('another copy of the package (a second install) gives the same page DTO, without a hot-reload warning', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const first = Paginated(Mapped_Row);
      vi.resetModules();
      const copy = await import('../../src/core/mapped.js');
      expect(copy.Paginated(Mapped_Row)).toBe(first);
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    });

    it('the page DTO is kept in the shared store, by item DTO', () => {
      expect(store.pages.get(Mapped_SmallRow)).toStrictEqual({ max: 2, page: SmallRowPage });
    });

    it('a project class named <Item>Page: outside production, the page replaces it with a hot-reload warning', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const name = uniqueName('Mapped_Clash');
      class Mapped_ClashItem {
        @Int() n!: number;
      }
      const Item = Mapped_ClashItem;
      Dto(name)(Item);
      const Own = class {
        note?: string;
      };
      Object.defineProperty(Own, 'name', { value: `${name}Page` });
      Dto(`${name}Page`)(Own);
      const Page = Paginated(Item);
      expect(store.dtoNames.get(`${name}Page`)?.cls).toBe(Page);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        `nest-zod-kit: @Dto class ${name}Page was declared again (hot reload?); the new one is used.`,
      );
      warn.mockRestore();
    });

    it('a project class with the @Dto name <Item>Page: in production, Paginated throws', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const name = uniqueName('Mapped_ClashProd');
      class Mapped_ClashItem {
        @Int() n!: number;
      }
      const Item = Mapped_ClashItem;
      Dto(name)(Item);
      const Own = class {
        note?: string;
      };
      Object.defineProperty(Own, 'name', { value: `${name}Page` });
      Dto(`${name}Page`)(Own);
      expect(() => Paginated(Item)).toThrow(
        `nest-zod-kit: two classes use @Dto('${name}Page'). DTO names must be unique.`,
      );
      expect(store.dtoNames.get(`${name}Page`)?.cls).toBe(Own);
      vi.unstubAllEnvs();
    });

    it('max is 100 when left out', () => {
      const items = Array.from({ length: 101 }, () => ({ name: 'a' }));
      expect(fail(Paginated(Mapped_Row), { ...page, items })).toEqual([
        { field: 'items', code: 'TOO_MANY', params: { max: 100 } },
      ]);
    });
  });
});
