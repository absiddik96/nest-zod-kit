import { decoratedField, type FieldMeta } from '../metadata.js';

/** The presence decorators, in the order an error lists them. */
const PRESENCE = {
  Optional: (field: FieldMeta) => field.optional === true,
  Nullable: (field: FieldMeta) => field.nullable === true,
  Default: (field: FieldMeta) => field.default !== undefined,
  RequiredIf: (field: FieldMeta) => field.requiredIf !== undefined,
} as const;

type PresenceName = keyof typeof PRESENCE;

/**
 * The field entry `@<name>` sets presence on. A second presence decorator (the same one again
 * included) on the same field of the same class is a mistake, reported when the class is
 * decorated (a subclass may re-declare an inherited field with another one).
 */
function presenceField(target: object, key: string, name: PresenceName): FieldMeta {
  const field = decoratedField(target, key, name);
  const names = Object.keys(PRESENCE) as PresenceName[];
  const other = names.find((candidate) => PRESENCE[candidate](field));
  if (other === name) throw new Error(`nest-zod-kit: '${target.constructor.name}.${key}' has @${name} twice. Use one.`);
  if (other !== undefined) {
    const both = names.filter((candidate) => candidate === name || candidate === other);
    throw new Error(`nest-zod-kit: '${target.constructor.name}.${key}' combines @${both.join(' and @')}. Use one.`);
  }
  return field;
}

/**
 * `true` when the consumer's project checks `null` and `undefined` (`strictNullChecks`). Without
 * it, `null extends P` holds for every `P`, so the presence decorators accept every key instead.
 */
type StrictNulls = null extends string ? false : true;

/** Keys of `O` whose type includes both `null` and `undefined` (`key?: T | null`). */
export type NullableOptionalKeys<O> = StrictNulls extends false
  ? keyof O & string
  : {
      [P in keyof O]-?: null extends O[P] ? (undefined extends O[P] ? P : never) : never;
    }[keyof O] &
      string;

/** Keys of `O` whose type includes `null` but not `undefined` (`key: T | null`, not optional); `unknown` and `any` too. */
export type NullableKeys<O> = StrictNulls extends false
  ? keyof O & string
  : {
      [P in keyof O]-?: unknown extends O[P] ? P : null extends O[P] ? (undefined extends O[P] ? never : P) : never;
    }[keyof O] &
      string;

/**
 * `K` when a property typed `P` is neither optional nor nullable, else `never` (a compile error):
 * a field with `@Default` is never missing or `null` once parsed. `unknown` and `any` pass.
 */
export type PresentKey<P, K> = StrictNulls extends false
  ? K
  : unknown extends P
    ? K
    : null extends P
      ? never
      : undefined extends P
        ? never
        : K;

/**
 * The field may be left out, or sent as `null`, `""` or whitespace (like Laravel's `nullable`).
 *
 * - key missing → `undefined` (in a PATCH: leave it as it is)
 * - `null`, `""`, `"   "` → `null` (in a PATCH: clear it)
 *
 * The property must be typed `key?: T | null`; anything else is a compile error.
 */
export function Optional() {
  return <O extends object>(target: O, key: NullableOptionalKeys<O>): void => {
    presenceField(target, key, 'Optional').optional = true;
  };
}

/**
 * The key must be present, but its value may be `null`, `""` or whitespace (→ `null`).
 * The property must be typed `key: T | null`.
 */
export function Nullable() {
  return <O extends object>(target: O, key: NullableKeys<O>): void => {
    presenceField(target, key, 'Nullable').nullable = true;
  };
}

/**
 * The property type a default is checked against: arrays and objects are also accepted
 * `readonly`, because `@Default` infers its value with `const` (`['x']` is `readonly ['x']`).
 * A tuple stays a tuple, position by position (`['a', 'a']` does not fit `[string, number]`).
 * Exported because `DefaultFits` (in `@Default`'s signature) refers to it.
 */
export type DefaultTarget<P> = P extends readonly [] | readonly [unknown, ...unknown[]]
  ? { readonly [Index in keyof P]: DefaultTarget<P[Index]> }
  : P extends readonly (infer I)[]
    ? readonly DefaultTarget<I>[]
    : P extends Date
      ? P
      : P extends object
        ? { readonly [Key in keyof P]: DefaultTarget<P[Key]> }
        : P;

/**
 * `K` when the default `V` can be stored in a property typed `P` (ignoring `null` and `undefined`),
 * else `never`, which makes `@Default` a compile error. Same direction as `ValueFits`.
 */
export type DefaultFits<V, P, K> = [V] extends [DefaultTarget<Exclude<P, null | undefined>>] ? K : never;

/**
 * Value used when the key is missing, `null`, `""` or whitespace.
 * `PartialDto` removes defaults, so a PATCH never overwrites fields it did not send.
 *
 * The value must fit the property type: `@Default('gone')` on `status!: 'draft' | 'live'` is a
 * compile error. It must also pass the field's own rules: the first time the DTO's request
 * schema is built (the first parse, or OpenAPI generation), a default the field would reject
 * throws an Error naming the field, the value and the codes. What the field makes of the value
 * is used (`@Default(' A@B.COM ') @Email()` defaults to `'a@b.com'`).
 *
 * @example
 * @Default('draft') @Enum(['draft', 'live']) status!: 'draft' | 'live';
 */
export function Default<const V>(value: V) {
  return <O extends object, K extends keyof O & string>(
    target: O,
    key: K & DefaultFits<V, O[K], K> & PresentKey<O[K], K>,
  ): void => {
    presenceField(target, key, 'Default').default = { value };
  };
}

/**
 * Optional, except that it is `REQUIRED` when `when(obj)` is true.
 * The property must be typed `key?: T | null`, and the class must be what `when` takes.
 *
 * @example
 * @RequiredIf((o: Plan) => o.kind === 'paid') @Int({ min: 1 }) pricePaisa?: number | null;
 */
export function RequiredIf<T>(when: (obj: T) => boolean) {
  return <O extends T & object>(target: O, key: NullableOptionalKeys<O>): void => {
    presenceField(target, key, 'RequiredIf').requiredIf = when;
  };
}
