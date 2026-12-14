import { expectTypeOf, it } from 'vitest';
import { Default, Dto, Int, Nullable, Optional, RequiredIf, Str } from '../../../src/core/index.js';
import { uniqueName } from '../../core/helpers.js';

/**
 * AUDIT5-types #2: a project without `strictNullChecks` (older `nest new` starters) can use the
 * presence decorators. Checked twice: by the suite's typecheck (strict), and by
 * test/types/loose-nulls.test.ts with this folder's tsconfig.loose.json (`strictNullChecks: false`).
 */
it('presence decorators compile with and without strictNullChecks', () => {
  @Dto(uniqueName('Loose_Presence'))
  class Loose_Presence {
    @Nullable() @Str({ max: 5 }) note!: string | null;
    @Default(1) @Int() page!: number;
    @Optional() @Str({ max: 5 }) nick?: string | null;
    @RequiredIf(() => true) @Int() price?: number | null;
    // @ts-expect-error the default does not fit the property, in either mode
    @Default('x') @Int() size!: number;
  }
  expectTypeOf<Loose_Presence['page']>().toEqualTypeOf<number>();
});
