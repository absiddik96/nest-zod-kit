# Decorators

All decorators on this page come from `nest-zod-kit/core`. `@Returns`, which checks responses, comes from `nest-zod-kit/nest` (see [Responses](responses.md)).

- Every field decorator accepts `{ error, message }`: a code of your own instead of the built-in ones (see [Your own codes](errors-and-messages.md#your-own-codes)).
- Most take an [extend callback](raw-zod.md#extend-callbacks) as their last argument, for rules the options do not cover. Those also accept `{ response }`, the field's schema in a response, needed when the callback changes the type (see [Response schemas you give](responses.md#response-schemas-you-give)).
- A field cannot be named after an `Object.prototype` member (`__proto__`, `toString`, `constructor`, `hasOwnProperty`, …): decorating it throws.
- One type decorator per field, plus at most one [presence decorator](presence-and-mapped-dtos.md) (`@Optional()`, `@Nullable()`, `@Default()`, `@RequiredIf()`).

Nested DTOs, arrays and unions are on their own page: [Nested objects, arrays and unions](nested-objects.md).

## Strings

| Decorator                    | Fails with                    |
| ---------------------------- | ----------------------------- |
| `@Str({ max, min? })`        | `TOO_LONG`, `TOO_SHORT`       |
| `@Email({ max? })`           | `INVALID_EMAIL`               |
| `@Url({ protocols?, max? })` | `INVALID_URL`                 |
| `@Uuid({ version? })`        | `INVALID_FORMAT` (`uuid`)     |
| `@ObjectId()`                | `INVALID_FORMAT` (`objectId`) |
| `@Matches(regex, { max })`   | `INVALID_FORMAT` (no params)  |
| `@Format(name, { max? })`    | `INVALID_FORMAT` (`name`)     |
| `@TimeZone()`                | `INVALID_TIMEZONE`            |
| `@Locale()`                  | `INVALID_LOCALE`              |

The value is a `string` for all of them.

- **`@Str({ max, min?, trim?, normalize? })`**: `max` is required. The value is trimmed (`trim: false` keeps the spaces) and NFC-normalized (`normalize: 'NFKC'`, `'NFD'`, `'NFKD'` or `false`). The value is normalized first, then trimmed. Lengths count Unicode code points after trimming and normalizing: `'😀'` is 1, `'বাংলা'` is 5.
- **`@Email({ max?, lowercase? })`**: trimmed and lowercased (`lowercase: false` keeps the case). `max` defaults to 254. Fails with `params: { format: 'email' }`.
- **`@Url({ protocols?, max? })`**: an absolute URL with a host (`scheme://host…`; `file:///…` needs no host), with no spaces, control characters or backslashes. `protocols` defaults to `['http', 'https']`, so `javascript:` and `data:` URLs fail. `protocols` are compared without case; each must be a scheme name (`'https'`, not `'https:'`). `max` defaults to 2048. Trimmed, otherwise kept as sent.
- **`@Uuid({ version? })`**: any RFC 9562 UUID, or only `version: 'v4'`, `'v7'`, ….
- **`@ObjectId()`**: a MongoDB ObjectId, 24 hex digits, trimmed and lowercased. An extend callback receives the parsed string; the check that it is 24 hex characters runs first. In a response, an `ObjectId` object (anything with `toHexString()`) is sent as its hex string.
- **`@Matches(regex, { max, min?, trim?, normalize? })`**: trimmed and normalized like `@Str`, then matched. `max` is required. Give it an `error` for a useful code: `@Matches(/^[A-Z]{3}$/, { max: 3, error: 'INVALID_CURRENCY' })`.
- **`@Format(name, { max? })`**: one of zod's string formats: `ipv4`, `ipv6`, `cidrv4`, `cidrv6`, `mac`, `hostname`, `base64`, `base64url`, `hex`, `jwt`, `e164`, `emoji`, `guid`, `ulid`, `nanoid`, `cuid`, `cuid2`, `xid`, `ksuid`, or a hash such as `sha256_hex` (`md5`, `sha1`, `sha256`, `sha384`, `sha512` with `_hex`, `_base64` or `_base64url`). Trimmed. `max` defaults to 2048. Fails with `params: { format: name }`.
- **`@TimeZone()`**: an IANA time zone (`Asia/Dhaka`). Letter case is corrected; UTC offsets are rejected.
- **`@Locale()`**: a BCP 47 language tag (`bn-BD`), canonicalized (`en-us` → `en-US`).

`max` is checked first and stops the field: an over-long value fails with `TOO_LONG` and no regex, format or extend rule runs on it, so a slow pattern never sees a long input.

## Numbers, booleans, choices

| Decorator                           | Value             | Fails with                 |
| ----------------------------------- | ----------------- | -------------------------- |
| `@Int({ min?, max?, multipleOf? })` | `number`          | `INVALID_TYPE`, `TOO_BIG`… |
| `@Num({ min?, max?, decimals? })`   | `number`          | `INVALID_TYPE`, `TOO_BIG`… |
| `@Bool()`                           | `boolean`         | `INVALID_TYPE`             |
| `@Enum(values)`                     | union of `values` | `INVALID_OPTION`           |
| `@Literal(value)`                   | `value`           | `INVALID_OPTION`           |

- **`@Int`**: a safe integer. `"5"` is rejected (use `@QueryInt` in query strings); `1.5` fails with `INVALID_TYPE` (`expected: 'int'`). `min` and `max` are checked first, so `{ max: 5 }` is what any too-big value reports, `2 ** 60` included. A bound beyond the safe-integer range is clamped to it. `multipleOf` fails with `NOT_MULTIPLE_OF`; a whole-number step is exact at any size.
- **`@Num`**: a finite number (no `NaN` or `Infinity`). `decimals` caps the decimal places (`TOO_MANY_DECIMALS`).
- Bounds are inclusive and fail with `TOO_SMALL` (`{ min }`) or `TOO_BIG` (`{ max }`).
- **`@Bool`**: `true` or `false` only. `"true"` is rejected; use `@QueryBool` in query strings.
- **`@Enum(values)`**: a tuple of strings (`['draft', 'published']`), a TypeScript enum, or an `as const` object. Matched exactly. `params.options` lists the allowed values; numeric ones stay numbers.
- **`@Literal(value)`**: one exact string, number or boolean. Useful as the discriminator of [`oneOf`](nested-objects.md#unions-oneof).

## Dates

| Decorator                            | Value                   |
| ------------------------------------ | ----------------------- |
| `@DateOnly({ min?, max? })`          | `string` (`YYYY-MM-DD`) |
| `@DateTime({ min?, max?, offset? })` | `string` (ISO 8601)     |

- **`@DateOnly`**: a real calendar date: `2025-02-30` fails with `INVALID_DATE`. It stays a string. Bounds are `YYYY-MM-DD` or `'now'` (today, in UTC).
- **`@DateTime`**: an ISO 8601 date-time with seconds and `Z` or an offset: `2025-01-01T10:00:00Z`, `2025-01-01T10:00:00.5+06:00` (`offset: false` allows only `Z`). A value without seconds (`10:00Z`), an offset without its colon (`+0600`) and a local time fail with `INVALID_DATE`. It stays a string, as sent. Bounds are compared as instants, at full precision.
- Bounds fail with `TOO_EARLY` and `TOO_LATE`. `max: 'now'` rejects future values (`TOO_LATE`), `min: 'now'` past ones (`TOO_EARLY`). `'now'` is read on every check, not once at startup. `params` holds the bound the value was compared with.
- In a response, both also accept a `Date` and send it as an ISO string (`@DateOnly`: its UTC date).

## Query strings

Query values arrive as strings, or arrays of strings for a repeated key. These decorators convert them; body decorators never do.

| Decorator                                      | Value     |
| ---------------------------------------------- | --------- |
| `@QueryInt({ min?, max? })`                    | `number`  |
| `@QueryBool({ truthy?, falsy? })`              | `boolean` |
| `@QueryArray(item, { max, min?, separator? })` | `T[]`     |

- **`@QueryInt`**: `" 20 "` becomes `20`. Plain digits only, with an optional leading `-` (`"-5"` is `-5`): `"1e3"`, `"0x10"` and `"1.5"` fail with `INVALID_TYPE` (`expected: 'number'`). A value that is not a string (a repeated key, say) fails with `INVALID_TYPE` (`expected: 'string'`). Digits beyond the safe-integer range fail with `TOO_BIG` / `TOO_SMALL` and the configured bound, clamped to the safe range (`{ max: 2 ** 60 }` reports `max: 9007199254740991`), as `@Int` does.
- **`@QueryBool`**: zod's `stringbool`, trimmed. By default `true 1 yes on y enabled` and `false 0 no off n disabled`, in any letter case. Any other string fails with `INVALID_OPTION`; a value that is not a string fails with `INVALID_TYPE`. `truthy` and `falsy` must each list at least one non-blank string without surrounding spaces, and must not share an entry (compared without case).
- **`@QueryArray`**: `?tag=a&tag=b`, `?tag=a,b`, or both (`?tag=a,b&tag=c` is `['a', 'b', 'c']`). `separator` defaults to `,`. Items are trimmed, and a blank item (`?tag=a,,b`) is `REQUIRED`. Splitting stops one item past `max`. `item` is a decorator (`Str({ max: 30 })`, `QueryInt()`, `Enum([...])`) or a zod schema.

### Pages

- **`PaginationQuery`** is a DTO to extend: `page` (default 1, from 1 to 10000) and `limit` (default 20, from 1 to 100).
- **`Paginated(Item, { max? })`** is a response DTO for one page, `{ items: Item[], total, page, limit }`, named `<Item name>Page` (`JobResponsePage`). `max` (default 100) checks `items` where the page is parsed as a request (`parseDto`, a `@Body`) and is the `maxItems` of the request-side component (`<Item>PageInput` when the page is also a request). Like every size, `@Returns` does not enforce it, so the response component shows no `maxItems`. `PageOf<T>` is its type.
- `Paginated(Item)` returns the same class every time for one item DTO. Asking again with another `max` throws.
- A project DTO of your own named `PaginationQuery` takes the name over: see [DTO names](presence-and-mapped-dtos.md#dto-names).

```ts
// jobs-list.controller.ts
import { Controller, Get, Query } from '@nestjs/common';
import {
  Dto,
  Enum,
  Optional,
  type PageOf,
  Paginated,
  PaginationQuery,
  QueryArray,
  QueryBool,
  Str,
} from 'nest-zod-kit/core';
import { Returns } from 'nest-zod-kit/nest';
import { JOB_STATUSES, JobResponse, type JobStatus } from './jobs.dto.js';

@Dto('ListJobsQuery')
export class ListJobsQuery extends PaginationQuery {
  @Optional() @Enum(JOB_STATUSES) status?: JobStatus | null;
  @Optional() @QueryBool() archived?: boolean | null;
  @Optional() @QueryArray(Str({ max: 30 }), { max: 10 }) tag?: string[] | null;
}

@Controller('jobs')
export class JobsListController {
  @Get()
  @Returns(Paginated(JobResponse))
  list(@Query() query: ListJobsQuery): PageOf<JobResponse> {
    // GET /jobs?status=offer&tag=remote,senior → { page: 1, limit: 20, status: 'offer', tag: ['remote', 'senior'] }
    return { items: [], total: 0, page: query.page, limit: query.limit };
  }
}
```

`JobResponse` and `JOB_STATUSES` come from [Getting started](getting-started.md#1-dtos).

## Classes

| Decorator                                       | What it does                     |
| ----------------------------------------------- | -------------------------------- |
| `@Dto(name?, options?)`                         | marks a class as a DTO           |
| `@Check(fn, { error, path?, params? })`         | a rule across fields             |
| `@Doc({ description?, example?, deprecated? })` | OpenAPI documentation of a field |

- **`@Dto(name?, options?)`**: `name` must be unique in the app: it names the OpenAPI component. Left out, the class name is used; keep it explicit if your code is minified: outside production, a class name of one or two characters (what a minifier makes) logs a warning, and an anonymous class throws. A subclass needs its own `@Dto`. `options` is `{ description?, example?, deprecated? }` for the DTO's documentation, and `maxDepth`, the [depth limit](nested-objects.md#depth-limit) of input parsed with this DTO (it wins over the module's `maxDepth`). The rules for two classes with one name are in [DTO names](presence-and-mapped-dtos.md#dto-names).
- **`@Check((obj) => boolean, { error, path?, params?, message? })`**: runs only when the object it belongs to has no other issue (a field error, `REQUIRED`, an unknown key), so it sees well-formed values. `error` must be an `UPPER_SNAKE_CASE` code. `path: ['maxPaisa']` puts the error on a field; without it, the error is on the object. `path` may point into a nested DTO (`path: ['salary', 'max']`; the first key must be a field of the class), and TypeScript checks that the function's parameter type is the decorated class. Checks of a nested DTO run inside the parent too. Several `@Check`s on one class run and report in source order, top to bottom: with `errors: 'first'` and one path, the upper one wins. `message` needs a code of your own, as for a field (see [Your own codes](errors-and-messages.md#your-own-codes)).
- `@Dto` and `@Check` also work on classes with a `protected` or `private` constructor.
- **`@Doc(...)`**: see [OpenAPI](openapi.md).

```ts
// salary.dto.ts
import { Check, Dto, Int } from 'nest-zod-kit/core';

@Dto('SalaryRange')
@Check((s: SalaryRange) => s.maxPaisa >= s.minPaisa, { error: 'SALARY_RANGE', path: ['maxPaisa'] })
export class SalaryRange {
  @Int({ min: 0 }) minPaisa!: number;
  @Int({ min: 0 }) maxPaisa!: number;
}
```

The mapped helpers (`PartialDto`, `PickDto`, `OmitDto`, `IntersectDto`) are in [Presence and mapped DTOs](presence-and-mapped-dtos.md#mapped-dtos).

## Mistakes caught at declaration

A mistake in a declaration throws when the class is decorated, not on the first request:

- `@Str`, `@Matches`, `@ArrayOf` or `@QueryArray` without `max`, or with no options at all (`@Str()`, `@ArrayOf(item)`): `nest-zod-kit: @ArrayOf needs { max }.`
- A length `max` that is not a whole number of at least 1 (`0`, `Infinity`, `NaN`, `2.5`), or a `min` that is not a whole number of at least 0. This applies to `@Str`, `@Matches`, `@Email`, `@Url`, `@Format`, `@ArrayOf`, `@QueryArray` and `Paginated(Item, { max })`: `nest-zod-kit: @Str: max must be a whole number >= 1.`
- `min` greater than `max`, for strings, numbers, arrays and dates.
- `@Int({ multipleOf })` that is not a finite number above 0: `nest-zod-kit: @Int: multipleOf must be a finite number > 0.`
- `@Num({ decimals })` that is not a whole number of at least 0.
- `maxDepth` that is not a whole number from 1 to 256 (see [the depth limit](nested-objects.md#depth-limit)).
- `@Enum([])`, an unknown `@Format` name, `@Url({ protocols: [] })` or a protocol that is not a scheme name (`'https:'`), an empty `@QueryArray` separator, `@QueryBool` `truthy`/`falsy` lists that are empty, padded or overlap, an unknown `@Uuid` `version` or `normalize` value, a bound that is not a number, a `@Matches` pattern that is not a `RegExp`, `unique` and `uniqueBy` together.
- A field named after an `Object.prototype` member (`__proto__`, `toString`, `constructor`, …).
- `ArrayOf(Str, …)` instead of `ArrayOf(Str({ … }), …)`, and, for a `@Dto` class `Item`, `Nested(Item)` or `ArrayOf(Item, …)` instead of a thunk, `() => Item`.
- Two type decorators, or two presence decorators, on one field.
- A decorator on a `static` property. Decorators go on instance properties: `nest-zod-kit: @Int cannot decorate a static property ('Job.count'). Decorate an instance property.`
- A field `error` that is not `UPPER_SNAKE_CASE`, or a `message` with a built-in code (see [Your own codes](errors-and-messages.md#your-own-codes)).
- A `@Check` code that is not `UPPER_SNAKE_CASE`, and a `message` without an `error`.

Other mistakes need the whole DTO and throw when its schema is built, which a Nest app does at startup for every DTO a route uses: a field without a type decorator, a `@Default` the field rejects (for a DTO used only in responses, its request schema is not built, so such a default is reported only where the request schema is built: `parseDto`, a `@Body`), a `oneOf` whose variants lack the key or accept the same discriminator value, a `uniqueBy` that names no field of the items or is given scalar items, a `@Default` that a field ending in `.transform()` turns into another kind of value, an open-ended field in a response DTO, a response field that needs `{ response }`, a `@Nested` class with no decorators at all (a class with field decorators but no `@Dto` is accepted, named after the class). Outside Nest, the schema is built on the first parse or OpenAPI generation, and a nested DTO's when a parse first reaches it.
