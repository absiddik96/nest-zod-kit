# Nested objects, arrays and unions

| Decorator                                   | Value    |
| ------------------------------------------- | -------- |
| `@Nested(() => Dto)`                        | `Dto`    |
| `@ArrayOf(item, { max, min?, unique?, … })` | `T[]`    |
| `oneOf(key, [A, B])`                        | `A \| B` |

- **`@Nested(() => Dto)`**: an object checked against another DTO, strict at every level. The thunk allows any declaration order, and a DTO that refers to itself.
- **`@ArrayOf(item, { max, min?, unique?, uniqueBy? })`**: `max` is required. `item` is a field decorator (`Str({ max: 30 })`), a DTO thunk (`() => Item`), `oneOf(...)` or a zod schema. Sizes fail with `TOO_MANY` / `TOO_FEW`. An extend callback that changes the array's type needs a response schema of its own (see [Response schemas you give](responses.md#response-schemas-you-give)).
- **`unique: true`** compares items by value, by their JSON with the keys of objects in sorted order (so `{ "a": 1, "b": 2 }` and `{ "b": 2, "a": 1 }` repeat: records, loose and catchall items), bigints as bigints (`1n` and `1n` repeat but `1n`, `1` and `"1"` do not; a value JSON cannot write, such as a cycle or a throwing `toJSON`, repeats only when it is the same object). **`uniqueBy: 'id'`** compares one key the same way. The items must be objects (a DTO, or a zod object): `uniqueBy` on scalar items throws at startup. The key is checked against a DTO's fields or a zod object's keys; for `@Nested`/`oneOf` items only TypeScript checks it. Items are compared after their defaults are applied; items without the key (missing, `null`, blank) are never duplicates. `unique` and `uniqueBy` cannot be used together, and only `unique` is documented as `uniqueItems` in OpenAPI. Each repeat fails with `NOT_UNIQUE`, at `<index>` or `<index>.<uniqueBy>`.
- **`oneOf(key, [A, B])`**: a discriminated union of DTOs, for `@Field` and `@ArrayOf`. See [Unions](#unions-oneof).

```ts
// resume.dto.ts
import { ArrayOf, Dto, Literal, Nested, oneOf, Optional, Str, Url } from 'nest-zod-kit/core';
import { SalaryRange } from './salary.dto.js';

@Dto('ExperienceItem')
export class ExperienceItem {
  @Str({ min: 1, max: 120 }) company!: string;
  @ArrayOf(Str({ min: 1, max: 300 }), { max: 20 }) bullets!: string[];
}

@Dto('TextSection')
export class TextSection {
  @Literal('text') type!: 'text';
  @Str({ max: 5000 }) body!: string;
}

@Dto('ListSection')
export class ListSection {
  @Literal('list') type!: 'list';
  @ArrayOf(Str({ max: 300 }), { max: 50 }) items!: string[];
}

@Dto('ResumeLink')
export class ResumeLink {
  @Str({ min: 1, max: 60 }) label!: string;
  @Url() url!: string;
}

@Dto('Resume')
export class Resume {
  @Optional() @Nested(() => SalaryRange) salary?: SalaryRange | null;
  @ArrayOf(() => ExperienceItem, { max: 50 }) experience!: ExperienceItem[];
  @ArrayOf(oneOf('type', [TextSection, ListSection]), { max: 30 }) sections!: (TextSection | ListSection)[];
  @ArrayOf(() => ResumeLink, { max: 10, uniqueBy: 'url' }) links!: ResumeLink[];
}

@Dto('Category', { maxDepth: 5 })
export class Category {
  @Str({ max: 60 }) name!: string;
  @Optional() @Nested(() => Category) parent?: Category | null;
}
```

Error paths point at the exact place: `experience.2.bullets.0`, `sections.1.type`, `salary.maxPaisa`. The `@Check` of `SalaryRange` (from [Decorators](decorators.md#classes)) runs inside `Resume` too.

## Unions (`oneOf`)

- `key` must be a field of every variant: `oneOf('tpye', …)`, or a key only some variants have, is a compile error.
- `key` must be a required `@Literal` or `@Enum` in every variant, and no two variants may accept the same value. This is checked when the schema is built, with the DTO field in the message: `oneOf('k', …): 'A.k' and 'B.k' both accept 'x', so the variants cannot be told apart.`
- A wrong discriminator gives one `INVALID_OPTION` on `key` (with the allowed `options`), not one error per variant. A missing, `null` or blank one gives `REQUIRED`.
- A variant may hold the union itself, for trees of branches and leaves. The variants' schemas are built on first use, and a request is limited by [the depth limit](#depth-limit).

```ts
// tree.dto.ts
import { ArrayOf, Dto, Field, Literal, oneOf, Str } from 'nest-zod-kit/core';

@Dto('TreeLeaf')
export class TreeLeaf {
  @Literal('leaf') kind!: 'leaf';
  @Str({ max: 60 }) label!: string;
}

@Dto('TreeBranch')
export class TreeBranch {
  @Literal('branch') kind!: 'branch';
  @ArrayOf(oneOf('kind', [TreeBranch, TreeLeaf]), { max: 20 }) children!: (TreeBranch | TreeLeaf)[];
}

@Dto('Tree')
export class Tree {
  @Field(oneOf('kind', [TreeBranch, TreeLeaf])) root!: TreeBranch | TreeLeaf;
}
```

Recursive unions work in requests, in responses and in OpenAPI.

## Depth limit

A self-referencing DTO (`Category.parent`) would recurse as deep as the client nests its JSON. So every parse has a depth limit: input nested deeper fails with one `TOO_DEEP` (`params: { max }`) at the first value past the limit, and nothing else is checked. With `Category` above (`maxDepth: 5`):

```json
{ "field": "parent.parent.parent.parent.parent", "code": "TOO_DEEP", "params": { "max": 5 } }
```

- **The limit** is 32 levels of objects by default. Change it for what the pipe parses in the whole app (bodies, queries, params, `{ schema }` arguments) with the module option `maxDepth` (`NestZodModule.forRoot({ maxDepth: 16 })`; `parseDto` / `safeParseDto` in a handler do not read it), for one call with `parseDto(Dto, input, { maxDepth })` / `safeParseDto`, and for one DTO with `@Dto('Category', { maxDepth: 5 })`. The DTO's own `maxDepth` wins over the other two when the input is parsed with that DTO.
- **One limit per parse**, counted from what is parsed: the DTO itself is level 1. The `maxDepth` of a DTO nested inside it does not apply.
- **Where:** `parseDto`, `safeParseDto` and the Nest pipe, for DTOs and for zod `{ schema }` arguments alike. A schema parsed directly (`schemaOf(Dto).safeParse(…)`) has **no** depth limit: use `safeParseDto`.
- **Objects count.** The limit is on levels of objects. Arrays do not count towards it, but objects and arrays together may nest at most `2 × maxDepth` levels below the DTO, so 6000 nested arrays fail with `TOO_DEEP` too.
- **What counts:** arrays and plain objects (`{}`, `Object.create(null)`), which is all JSON, urlencoded and query parsers build. Class instances (an entity, a `Date`, a `Buffer`, a `Map`) are not counted, and the depth check never calls a getter. `parseDto`, `safeParseDto` and the pipe never throw for deep input: plain objects and arrays are counted before parsing; class instances, `Map`s, `Set`s and values behind getters are not, but a stack overflow while parsing them is one `TOO_DEEP` at the root (`field: null`). A stack overflow on input that is not deep (a transform or a check that recurses) is thrown.
- **`maxDepth`** must be a whole number from 1 to 256, or it throws: `nest-zod-kit: @Dto('Category'): maxDepth must be a whole number from 1 to 256, got 0.`
- **Requests only.** Responses come from your own server and are not depth-limited.
