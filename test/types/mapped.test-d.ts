import { describe, expectTypeOf, it } from 'vitest';
import {
  Dto,
  type DtoClass,
  type FieldKeys,
  Int,
  IntersectDto,
  OmitDto,
  Paginated,
  type PageOf,
  type Plain,
  PartialDto,
  PickDto,
  safeParseDto,
  schemaOf,
  Str,
  type z,
} from '../../src/core/index.js';
import { uniqueName } from '../core/helpers.js';

/** The instance type of a DTO class. */
type Instance<C> = C extends abstract new (...args: never[]) => infer R ? R : never;

@Dto('TM_Row')
class TM_Row {
  @Str({ max: 5 }) name!: string;
}

describe('IntersectDto', () => {
  it('both shapes', () => {
    expectTypeOf<Instance<ReturnType<typeof IntersectDto<{ a: string }, { b: number }>>>>().toEqualTypeOf<{
      a: string;
      b: number;
    }>();
  });

  it('on a clash of types, the second DTO wins (not `never`)', () => {
    expectTypeOf<Instance<ReturnType<typeof IntersectDto<{ k: string; a: boolean }, { k: number }>>>>().toEqualTypeOf<{
      a: boolean;
      k: number;
    }>();
  });

  it('on a clash of presence, the second DTO wins', () => {
    expectTypeOf<Instance<ReturnType<typeof IntersectDto<{ k: string }, { k?: string | null }>>>>().toEqualTypeOf<{
      k?: string | null;
    }>();
  });
});

describe('Paginated', () => {
  it('is a DTO class of a page of the item', () => {
    const Page = Paginated(TM_Row);
    expectTypeOf(Page).toEqualTypeOf<DtoClass<PageOf<TM_Row>>>();
    expectTypeOf<PageOf<TM_Row>>().toEqualTypeOf<{ items: TM_Row[]; total: number; page: number; limit: number }>();
  });

  it('can be extended', () => {
    @Dto(uniqueName('TM_RowPageWithCursor'))
    class TM_RowPageWithCursor extends Paginated(TM_Row) {
      @Int() next!: number;
    }
    expectTypeOf<TM_RowPageWithCursor['items']>().toEqualTypeOf<TM_Row[]>();
  });

  it('options', () => {
    Paginated(TM_Row, { max: 10 });
    // @ts-expect-error max is a number
    Paginated(TM_Row, { max: '10' });
  });
});

describe('PickDto / OmitDto keys', () => {
  @Dto('TM_WithMethod')
  class TM_WithMethod {
    @Str({ max: 5 }) name!: string;
    @Int() age!: number;
    label(): string {
      return this.name;
    }
  }

  it('fields compile; a method key compiles too (it throws at runtime); an unknown key does not', () => {
    expectTypeOf<Instance<ReturnType<typeof PickDto<TM_WithMethod, 'name'>>>>().toEqualTypeOf<{ name: string }>();
    expectTypeOf(PickDto<TM_WithMethod, 'name' | 'age'>).toBeCallableWith(TM_WithMethod, ['name', 'age']);
    expectTypeOf(OmitDto<TM_WithMethod, 'age'>).toBeCallableWith(TM_WithMethod, ['age']);
    expectTypeOf(PickDto<TM_WithMethod, 'label'>).toBeCallableWith(TM_WithMethod, ['label']);
    // @ts-expect-error no such key
    expectTypeOf(PickDto<TM_WithMethod, 'nope'>).toBeCallableWith(TM_WithMethod, ['nope']);
  });

  it('compile inside generic helpers (a CRUD DTO factory)', () => {
    function pickName<T extends { name: string }>(dto: DtoClass<T>): DtoClass<{ name: T['name'] }> {
      return PickDto(dto, ['name']);
    }
    function omitId<T extends { id: string }>(dto: DtoClass<T>): DtoClass<Plain<Omit<T, 'id'>>> {
      return OmitDto(dto, ['id']);
    }
    expectTypeOf(pickName<TM_WithMethod>).returns.toEqualTypeOf<DtoClass<{ name: string }>>();
    expectTypeOf(omitId<{ id: string; n: number }>).returns.toEqualTypeOf<DtoClass<{ n: number }>>();
  });

  it('FieldKeys: the string keys that are not methods', () => {
    expectTypeOf<FieldKeys<TM_WithMethod>>().toEqualTypeOf<'name' | 'age'>();
  });
});

// AUDIT5-types #4: the mapped helpers take a DTO with a protected or private constructor.
describe('a DTO with a protected constructor', () => {
  @Dto('TM_Guarded')
  class TM_Guarded {
    @Str({ max: 5 }) name!: string;
    @Int() age!: number;
    protected constructor() {
      // Only the package reads the class; nothing constructs it.
    }
  }

  it('PartialDto, PickDto, OmitDto, IntersectDto and Paginated take it', () => {
    expectTypeOf(PartialDto(TM_Guarded)).toEqualTypeOf<DtoClass<{ name?: string | null; age?: number | null }>>();
    expectTypeOf(PickDto(TM_Guarded, ['name'])).toEqualTypeOf<DtoClass<{ name: string }>>();
    expectTypeOf(OmitDto(TM_Guarded, ['name'])).toEqualTypeOf<DtoClass<{ age: number }>>();
    expectTypeOf(IntersectDto(TM_Guarded, TM_Row)).toEqualTypeOf<DtoClass<{ age: number; name: string }>>();
    expectTypeOf(Paginated(TM_Guarded)).toEqualTypeOf<DtoClass<PageOf<TM_Guarded>>>();
  });
});

// The classes the mapped helpers return keep their instance type through the consumer APIs.
describe('a mapped DTO through schemaOf and safeParseDto', () => {
  it('keeps its type', () => {
    const Update = PartialDto(TM_Row);
    expectTypeOf(schemaOf(Update)).toEqualTypeOf<z.ZodType<{ name?: string | null }>>();
    const result = safeParseDto(PickDto(TM_Row, ['name']), {});
    if (result.success) expectTypeOf(result.data).toEqualTypeOf<{ name: string }>();
    expectTypeOf(PartialDto(PartialDto(TM_Row))).toEqualTypeOf<DtoClass<{ name?: string | null }>>();
  });
});
