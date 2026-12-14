import { describe, expectTypeOf, it } from 'vitest';
import {
  ArrayOf,
  type ClassTarget,
  Dto,
  Enum,
  Field,
  type FieldDecorator,
  Int,
  Nested,
  Nullable,
  Optional,
  RequiredIf,
  Str,
  type ValueFits,
  z,
} from '../../src/core/index.js';
import { uniqueName } from '../core/helpers.js';

@Dto('Fit_Child')
class Fit_Child {
  @Str({ max: 5 }) name!: string;
}

describe('ValueFits', () => {
  it('a decorator value must fit the property type', () => {
    @Dto(uniqueName('Fit_A'))
    class Fit_A {
      @Enum(['a', 'b'] as const) wide!: string; // a wider property is fine
      @Optional() @Str({ max: 5 }) note?: string | null;
      @Nested(() => Fit_Child) child!: Fit_Child;
      @ArrayOf(() => Fit_Child, { max: 2 }) children!: Fit_Child[];
      // @ts-expect-error a string does not fit a narrower literal union
      @Str({ max: 5 }) narrow!: 'a' | 'b';
      // @ts-expect-error a string does not fit a number
      @Str({ max: 5 }) count!: number;
    }
    expectTypeOf<Fit_A>().toBeObject();
    expectTypeOf(Str({ max: 1 })).toExtend<FieldDecorator<string>>();
  });

  // AUDIT5-types #3: a value that may be `null` fits a property that allows `null`.
  it('a value that may be null fits a property that allows null (presence decorator or not)', () => {
    @Dto(uniqueName('Fit_Null'))
    class Fit_Null {
      @Int({}, (n) => n.nullable()) plain!: number | null;
      @Nullable() @Int({}, (n) => n.nullable()) nullable!: number | null;
      @Optional() @Int({}, (n) => n.nullable()) optional?: number | null;
      @RequiredIf(() => true) @Int({}, (n) => n.or(z.null())) conditional?: number | null;
      @Field(z.string().nullable()) raw!: string | null;
      @Optional() @Field(z.string().nullable()) rawOptional?: string | null;
      @Field(z.union([z.string(), z.number(), z.null()])) mixed!: string | number | null;
      // @ts-expect-error a value that may be null does not fit a property without null
      @Field(z.string().nullable()) notNullable!: string;
      // @ts-expect-error nor does one through an extend callback
      @Int({}, (n) => n.nullable()) count!: number;
    }
    expectTypeOf<Fit_Null['plain']>().toEqualTypeOf<number | null>();
  });

  it('the rule itself: null in the value needs null in the property', () => {
    expectTypeOf<ValueFits<number | null, number | null, 'k'>>().toEqualTypeOf<'k'>();
    expectTypeOf<ValueFits<number | null, number | null | undefined, 'k'>>().toEqualTypeOf<'k'>();
    expectTypeOf<ValueFits<number, number | null, 'k'>>().toEqualTypeOf<'k'>();
    expectTypeOf<ValueFits<number | null, number, 'k'>>().toEqualTypeOf<never>();
    expectTypeOf<ValueFits<string, number, 'k'>>().toEqualTypeOf<never>();
  });

  // AUDIT5-types #3: a generic DTO factory, where the item type is a type parameter.
  it('a generic DTO factory compiles: @Nested and @ArrayOf of a type parameter', () => {
    function envelope<T>(item: ClassTarget<T>) {
      @Dto(uniqueName('Fit_Envelope'))
      class Fit_Envelope {
        @Nested(() => item) data!: T;
        @Optional() @Nested(() => item) last?: T | null;
        @ArrayOf(() => item, { max: 5 }) items!: T[];
      }
      return Fit_Envelope;
    }
    expectTypeOf(new (envelope(Fit_Child))().data).toEqualTypeOf<Fit_Child>();
  });
});
