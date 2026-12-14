# Raw zod

## Raw zod is an escape hatch

`@Field(z…)`, extend callbacks, `customField` and the `z` re-export are an **advanced escape hatch**: they tie your DTOs to zod. Prefer the built-in decorators and their options, and reach for raw zod only for rules those cannot express.

- **Stable API:** the decorators and the error contract (the codes and their `params`, the 422 body, the messages). These would survive a future change of validation engine.
- **Tied to zod:** whatever you write with `z`. It follows zod's own releases, within the range of the `zod` peer dependency.

## Custom decorators

`customField(schema, options?)` turns a zod schema into a decorator; `@Field(schema)` uses one in place. Write the error code as the zod message: it is reported as the code. A custom decorator works everywhere a built-in one does: with presence decorators, as an `@ArrayOf` / `@QueryArray` item, and in OpenAPI.

The decorator below is project code you write yourself, not an export of this package:

```ts
// validation.ts
import { customField, z } from 'nest-zod-kit/core';

/** A Bangladeshi mobile number, normalized to +8801XXXXXXXXX. */
export const BdPhone = () =>
  customField<string>(
    z
      .string()
      .trim()
      .max(20)
      .transform((s) => s.replace(/[\s-]/g, ''))
      .pipe(z.string().regex(/^(?:\+?88)?01[3-9]\d{8}$/, { error: 'INVALID_PHONE' }))
      .transform((s) => `+880${s.slice(-10)}`),
    {
      response: z.string(), // what a handler returns: transforms need a response schema of their own
      error: 'INVALID_PHONE',
      message: { en: '{attribute} must be a valid mobile number.', bn: '{attribute} সঠিক মোবাইল নম্বর নয়।' },
    },
  );
```

```ts
// contact.dto.ts
import { Dto, Field, ObjectId, Optional, z } from 'nest-zod-kit/core';
import { BdPhone } from './validation.js';

@Dto('CreateContactRequest')
export class CreateContactRequest {
  @ObjectId() companyId!: string;
  @Optional() @BdPhone() phone?: string | null;
  @Field(z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }))
  location!: { lat: number; lng: number };
}
```

- `{ error, message }` gives the decorator its code and the code's server-side message (see [messages](errors-and-messages.md#server-side-messages)). One code has one message: giving the same code two different messages throws in production (outside production the later one replaces it with a warning, for hot reload).
- `{ response }` is the field's schema in a response (see [Response schemas you give](responses.md#response-schemas-you-give)). A custom decorator that transforms, like `BdPhone`, needs one to be used in a `@Returns` DTO.
- Codes are `UPPER_SNAKE_CASE`. A zod message written as a code (`{ error: 'INVALID_PHONE' }`) is reported as that code; any other message becomes `INVALID` (or the code zod's issue maps to).

## How raw zod is adapted

Raw zod given to `@Field`, `customField`, `@ArrayOf` or `@QueryArray`, and a zod schema given to `@Body({ schema })` and friends, is adapted like a DTO.

**In a request:**

- Every object rejects unknown keys (`UNKNOWN_FIELD` on `location.alt`), at every level, as if you had written `z.strictObject`.
- An explicit `z.looseObject(...)` or `.catchall(...)` keeps what it was given. The schema inside a `.catchall(schema)` is adapted too: `.catchall(z.object({ b: z.string() }))` rejects unknown keys inside each extra value (`extra.c` gives `UNKNOWN_FIELD`).
- Open-ended values (`z.any()`, `z.unknown()`, `z.record(z.string(), z.any())`, a loose object) hand on what the client sent, with own keys named `constructor` (`JSON.parse` creates such keys as ordinary keys). `z.any()` and `z.unknown()` keep an own `__proto__` key too; `z.record(…)` and a loose object drop a top-level one (zod's own behaviour), but keep one deeper inside an open-ended value. The package never merges such a value into another object, but your code must not either: `Object.assign(target, value)` or a spread-and-merge helper with a client's `__proto__` key changes `target`'s prototype. Copy the keys you expect, or prefer a typed schema.
- `.catch(fallback)` around an object also catches `UNKNOWN_FIELD`: `z.object({ a: z.string() }).catch(fallback)` parses `{ a: 'x', b: 1 }` to the fallback, neither rejected nor stripped. Put `.catch()` on the fields instead if unknown keys must fail.
- A recursive schema (`z.lazy`, a getter that refers to its own object, `z.json()`) is limited by the [depth limit](nested-objects.md#depth-limit) of the parse, like nested DTOs.
- `z.lazy` getters run when the DTO schema is built, so a mistake behind one throws then (a response refusal names the DTO field; other errors, such as a getter that returns `undefined`, are zod's own). A `z.lazy` that refers back to the DTO being built (`z.lazy(() => schemaOf(Node))` inside `Node`, or two DTOs referring to each other) is resolved at the first parse instead. In a response it needs `{ response }` (see below).
- A DTO inside raw zod in a request is `schemaOf(Dto)`: `z.array(schemaOf(Dto))`, `z.record(z.string(), schemaOf(Dto))` or `@ArrayOf(schemaOf(Dto), …)` is that DTO's own schema, field `error` codes and `@RequiredIf` included (`.optional()` and `.nullable()` keep them, and so does `@Doc` on the field; a copy made with `.extend()`, `.clone()`, `.describe()` or `.meta()` is a new schema, without the field `error` codes and the `@RequiredIf` after an aborting sibling; `.pick()` and `.omit()` throw on a DTO schema, which has refinements); in a `{ response }` schema it is `schemaOf(Dto, 'response')`, the schema `@Returns` uses (unknown keys stripped, a `Date` in a `@DateTime` field sent as an ISO string, an ObjectId as its hex string). A `@Default` that refers to its own DTO throws when the schema is built, also when that DTO is reached through a `z.lazy`.
- Metadata (`.describe()`, `.meta()`) is kept, except on a `z.lazy()` wrapper itself: put it on the schema the getter returns. A `meta({ id })` names the adapted, strict schema, so OpenAPI documents what is checked (`additionalProperties: false`).

**In a response**, raw zod is used as written, its checks included, except that strict objects strip unknown keys. What changes a value on the way in (a pipe, transform, preprocess, codec, default, `catch`, `z.lazy`) or a bigint needs `{ response }`, and what an allowlist cannot check is refused: see [Response schemas you give](responses.md#response-schemas-you-give) and [What a response refuses](responses.md#what-a-response-refuses).

### Schema ids and zod's registry

zod keeps `meta({ id })` in a global registry, and after adaptation the id points at the strict copy. If you convert both your original schema and a DTO that uses it in one `z.toJSONSchema()` call of your own, zod throws `Duplicate schema id`. The package's own paths (the pipe, `@Returns`, OpenAPI) never do this. A raw schema used unchanged in a response keeps its id; zod's unnamed recursive schemas that are identical (two `z.json()`) are one OpenAPI component.

## Extend callbacks

Most decorators take a last argument that receives the zod schema they built and returns a new one. Use it for rules the options do not cover:

```ts
// account.dto.ts
import { ArrayOf, Dto, Int, Str } from 'nest-zod-kit/core';

@Dto('CreateAccountRequest')
export class CreateAccountRequest {
  @Str({ max: 30 }, (s) => s.toLowerCase().regex(/^[a-z0-9_]+$/, { error: 'INVALID_USERNAME' }))
  username!: string;

  @ArrayOf(Int({ min: 1 }), { max: 10 }, (a) => a.refine((xs) => xs.length % 2 === 0, { error: 'EVEN_COUNT' }))
  pairs!: number[];
}
```

- The callback runs when a schema is built, not on every request.
- In a response, a callback that keeps the type (`.regex()`, `.refine()`, `.overwrite()`) does not run: the decorator's own response rules apply. A callback keeps the type when the value it gives has the same shape: refinements, checks, `.exclude()`/`.extract()` on an enum, and `.pipe()` to the same type. Anything else (`.nullable()`, `.or(…)`, `.array()`, another literal, `.transform()`) needs `{ response }`. A callback that changes the type (`.or(…)`, `.nullable()`, `.transform(…)`, `.pipe(…)` to another type, a default) needs `{ response }` in the decorator's options, or building the response schema throws: `@Int({ response: z.number().int().nullable() }, (n) => n.or(z.null())) count!: number | null`. See [Response schemas you give](responses.md#response-schemas-you-give).
- `max` runs before the callback: an over-long string fails with `TOO_LONG` and the callback's regex never sees it.
- Keep validation synchronous: async refinements are not supported (see [Limitations](limitations.md#not-supported-on-purpose)).
