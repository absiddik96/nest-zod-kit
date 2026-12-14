# Presence and mapped DTOs

## Missing, null and blank

A field without a presence decorator is required. The presence decorators say what a missing key, `null` and a blank string become.

| Decorator         | Property type     | Missing     | `null` or blank |
| ----------------- | ----------------- | ----------- | --------------- |
| _(none)_          | `key!: T`         | `REQUIRED`  | `REQUIRED`      |
| `@Optional()`     | `key?: T \| null` | `undefined` | `null`          |
| `@Nullable()`     | `key!: T \| null` | `REQUIRED`  | `null`          |
| `@Default(v)`     | `key!: T`         | `v`         | `v`             |
| `@RequiredIf(fn)` | `key?: T \| null` | see below   | see below       |

- "Blank" is `""`, a whitespace-only string such as `"   "`, or a string of only zero-width characters (U+200B, U+200C, U+200D, U+2060, U+FEFF) and whitespace.
- `undefined` means the key is absent from the parsed object.
- Any other value is validated by the type decorator.
- `@RequiredIf((obj) => boolean)` behaves like `@Optional()` while the function returns `false`, and like a required field (`REQUIRED` for missing, `null` and blank) while it returns `true`.

This makes PATCH requests unambiguous: a missing key means "leave it as it is", `null` (or a cleared text box) means "clear it".

Blank items inside arrays are not turned into `null`: `["a", ""]` fails with `REQUIRED` on `tags.1`.

### Checked by the compiler

The property type must match the presence decorator: `@Optional()` on a property typed `key!: string` is a compile error. `@Default('gone')` on `status!: 'draft' | 'live'` is one too: the value is inferred as written, so it must fit the property type. A tuple default is checked position by position: `@Default(['a', 'a'])` on `[string, number]` is a compile error.

```ts
// plan.dto.ts
import { Default, Dto, Enum, Int, Nullable, Optional, RequiredIf, Str } from 'nest-zod-kit/core';

@Dto('PlanRequest')
export class PlanRequest {
  @Enum(['free', 'paid']) kind!: 'free' | 'paid';
  @Optional() @Str({ max: 500 }) note?: string | null;
  @Nullable() @Str({ max: 80 }) coupon!: string | null;
  @Default('monthly') @Enum(['monthly', 'yearly']) billing!: 'monthly' | 'yearly';
  @RequiredIf((p: PlanRequest) => p.kind === 'paid') @Int({ min: 1 }) pricePaisa?: number | null;
}
```

### `@Default`

A `@Default` value must also pass the field's own rules. The check runs when the DTO's request schema is first built: at startup in a Nest app, otherwise on the first parse or OpenAPI generation. (The type decorator may come after `@Default`, and nested DTOs are resolved lazily, so it cannot run earlier.) A default the field rejects throws:

```text
nest-zod-kit: 'CreateUser.name' has @Default(""), which the field rejects (TOO_SHORT).
```

- The default is what the field makes of the value, so normalization applies: `@Default(' A@B.COM ') @Email()` defaults to `'a@b.com'`.
- A query decorator checks its default as the parsed value: `@Default(1) @QueryInt({ min: 1 })`, `@Default(false) @QueryBool()`.
- Object, array and `Date` defaults are copied for every parse.
- `@Default(null)` is an error: use `@Optional()` or `@Nullable()`.
- On a field that ends in `.transform()`, a default of the type the transform takes is run through the field like a value sent (its rules first, then the transform), and must keep its type. The transformed value is the one stored: `@Default('ab')` with an uppercase transform fills `'AB'`, `@Default(5)` with a `n * 100` transform fills `500`. A transform that throws on the default throws when the schema is built, naming the field. A default of the type the transform gives cannot be checked by the field's rules: it is checked against the field's `{ response }`, when there is one, and otherwise used as written. A default the field rejects for what it is (its type, or a value that is not one of an enum's or a literal's: `@Default(false)` on `z.enum(['yes', 'no']).transform(…)`, `@Default('USER')` on an uppercase transform of `z.enum(['admin', 'user'])`) counts as one of the type the transform gives; one that breaks a rule (`max`, a regex) is refused.

### `@RequiredIf`

The condition runs on input that may be invalid elsewhere. One that throws (`o.tags.includes('x')` with no `tags`) counts as `false`, and the issues of the other fields are reported as usual.

## Inheritance

A subclass inherits its parent's fields, and needs its own `@Dto`. Re-declaring a field replaces one group of decorators at a time:

- A type decorator replaces the type, with its `error`, nested DTO or items.
- A presence decorator replaces the presence: `@Optional()` on the child drops a parent `@Default`.
- A field re-declared with only a type decorator keeps the parent's presence.
- `@Doc` merges.

To change an inherited field's type or presence, leave it out with `OmitDto` and declare it again. Re-declaring a field in a subclass compiles only with `useDefineForClassFields: false` (TS2612 otherwise, the default for ES2022+ targets); prefer `OmitDto`.

## Mapped DTOs

| Helper                     | Result                                   |
| -------------------------- | ---------------------------------------- |
| `PartialDto(Dto)`          | every field `@Optional()`, for PATCH     |
| `PickDto(Dto, ['a', 'b'])` | only these fields                        |
| `OmitDto(Dto, ['a'])`      | all fields except these                  |
| `IntersectDto(A, B)`       | the fields of both (`B` wins on a clash) |

- `PartialDto` **removes defaults**, so a PATCH never resets a field it did not send, and drops `@Nullable` and `@RequiredIf`. It is shallow: only the DTO's own (top-level) fields change. A nested DTO is validated as declared, defaults included, so `{ settings: { theme: 'dark' } }` still fills in `settings.notify` from its `@Default(false)`. If a nested PATCH must not fill in defaults either, leave the nested field out of the partial and declare it yourself, with a partial of the nested DTO: `@Dto('SettingsUpdate') class SettingsUpdate extends PartialDto(Settings) {}` and `@Dto('UpdateUser') class UpdateUser extends PartialDto(OmitDto(User, ['settings'])) { @Optional() @Nested(() => SettingsUpdate) settings?: SettingsUpdate | null }`. Re-declaring `settings` on `PartialDto(User)` itself is a TypeScript error, because `SettingsUpdate` is not assignable to the parent's `Settings`.
- `PartialDto`, `PickDto` and `OmitDto` drop the `@Check`s: their fields may be missing. Add them again on the subclass.
- `IntersectDto` keeps the `@Check`s of both. `B` wins on a clash, in the type too.
- `PickDto` and `OmitDto` take the DTO's keys: a typo is a compile error, and they also work inside generic helpers (`function pickName<T extends { name: string }>(dto: DtoClass<T>) { return PickDto(dto, ['name']); }`). A method name compiles but is no field. At runtime they also throw for a key that is not a field: `nest-zod-kit: PickDto(Job): no field 'Job.nope', 'Job.other'.`

The helpers return a class to extend; give the subclass its own `@Dto`:

```ts
// update-job.dto.ts
import { Dto, Int, IntersectDto, OmitDto, PartialDto } from 'nest-zod-kit/core';
import { CreateJobRequest } from './jobs.dto.js';
import { SalaryRange } from './salary.dto.js';

@Dto('UpdateJobRequest')
export class UpdateJobRequest extends PartialDto(CreateJobRequest) {
  @Int({ min: 0 }) expectedVersion!: number;
}

@Dto('JobWithoutLink')
export class JobWithoutLink extends OmitDto(CreateJobRequest, ['link']) {}

@Dto('JobWithSalary')
export class JobWithSalary extends IntersectDto(CreateJobRequest, SalaryRange) {}
```

In `UpdateJobRequest`, a missing `status` stays missing instead of being reset to `'applied'`. (`CreateJobRequest` is from [Getting started](getting-started.md#1-dtos), `SalaryRange` from [Decorators](decorators.md#classes).)

## DTO names

`@Dto(name)` names the OpenAPI component, so a name stands for one class.

- **Allowed characters.** A DTO name is an OpenAPI component name: ASCII letters and digits, `.`, `_` and `-` only (`Ünï` or `জব` throw too). Anything else throws when the class is declared: `nest-zod-kit: @Dto('Job Request'): a DTO name is an OpenAPI component name and may hold only letters, digits, '.', '_' and '-'.` This applies to the class name `@Dto()` falls back to too (a class name with `$`, say). `ValidationFailedResponse` is reserved for the package's own component.

- **Two different classes with one name throw** in production (`NODE_ENV=production`): `nest-zod-kit: two classes use @Dto('Job'). DTO names must be unique.` This holds even when both classes have the same class name.
- **Hot reload.** Outside production, a class with the same class name declared again (hot reload, a test that re-imports a module) replaces the old one, with a warning. Two classes with different class names still throw.
- **Built-in DTOs give way.** A DTO of your own named `PaginationQuery` takes the name from the built-in one, but only if it is declared before any schema of the built-in one is built (import its module first, before the modules of DTOs that extend or nest `PaginationQuery`). Declared later, it throws: `nest-zod-kit: @Dto('PaginationQuery') (class X) is declared after the built-in PaginationQuery was used. Declare your PaginationQuery first: import its module before any DTO that uses the built-in one is built.` The built-in class is then no `@Dto` any more: extending it still works, but it can no longer be a parameter type itself (`@Query() q: PaginationQuery`); use your own DTO there.
- **Pages.** `Paginated(Item)` names its class `<Item name>Page`. A DTO of your own with that name follows the rules above.

The production check reads `process.env.NODE_ENV` inside a `try`, so a bundler that defines `process.env.NODE_ENV` folds it to a constant. Without that definition, a browser (no `process`) counts as not production.
