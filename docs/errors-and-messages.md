# Errors and messages

## The error body

A validation error is answered with status 422 (the module's `status` option changes it) and this body:

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "details": [
      { "field": "company", "code": "REQUIRED" },
      { "field": "experience.2.bullets.0", "code": "TOO_LONG", "params": { "max": 300 } }
    ]
  }
}
```

Each detail is an `IssueDetail`; the whole body is a `ValidationErrorBody`. Both types come from `nest-zod-kit/core` (`ValidationErrorBody` from `nest-zod-kit/nest` too):

```ts
// issue-detail.ts
import { ErrorCode, type IssueDetail, type ValidationErrorBody } from 'nest-zod-kit/core';

const detail: IssueDetail = {
  field: 'experience.2.bullets.0', // a dot path; null for the whole object
  code: 'TOO_LONG', // a stable code
  params: { max: 300 }, // what a message needs
  // message: only with server-side messages
};

export const body: ValidationErrorBody = { error: { code: ErrorCode.VALIDATION_FAILED, details: [detail] } };
```

- **Values are never echoed** in errors or logs. Keys that come from the client (unknown keys, record and map keys) are echoed in `field` with control, line-separator and bidi characters (including the marks LRM, RLM and ALM) and unpaired surrogates escaped as `\uXXXX`, and each key cut to 100 characters with `…`. A cut never splits a character as the user sees it (an emoji sequence such as 👨‍👩‍👧 or 🇧🇩, a letter with its accents) or an escape. The whole `field` is at most 300 characters: a longer path keeps the segments that fit from its start and ends with `.…` (`children.0.children.0.…`). A cut path no longer matches the DTO path, so a field label does not apply to it (the message says "This field"); the field's own `error` code and message still apply. Paths are cut when they are very deep (such as `TOO_DEEP` at the default depth through `@ArrayOf`) or when the client sends long record keys.
- **How `field` is written.** Segments are joined with dots: `experience.2.bullets.0`. A key that is empty or contains `.`, `[`, `]`, `"`, `\` or `…` (only a client can send such a key: an unknown key, a record or map key) is written in brackets as a quoted string, right after the segment before it: `meta["b.c"]`, `[""]` (an empty key at the root), `a[""].b`. Inside the quotes, `"` and `\` are escaped with a backslash and `…` as `\u2026`. So one `field` names one path: `meta["b.c"]` is the key `b.c`, `meta.b.c` is `c` inside `b`. A bare `…` in a `field` always means it was cut.
- **One issue per field** by default (`errors: 'first'`); `errors: 'all'` reports every one.
- **Paths are relative to the validated argument.** A named argument such as `@Query('page', { schema })` is a single value, so its errors have `field: null`, like errors of a whole object. On a form, [`applyApiErrors`](frontend.md#applyapierrors) puts them on `root.serverError`.

### Caps

A hostile payload cannot produce a huge error body:

1. After 20 `UNKNOWN_FIELD` details, one `TOO_MANY_UNKNOWN_FIELDS` detail (`field: null`, `params: { max: 20, count }`) stands for the rest, right after the 20th. Its `count` is the number of unknown keys, all of them: 27 unknown keys give `{ max: 20, count: 27 }`.
2. Then, after 100 details in all, one `TOO_MANY_ISSUES` detail (`field: null`, `params: { max: 100, count }`) is appended. Its `count` is the number of details after step 1, so the unknown keys past the 20th are counted once, as their `TOO_MANY_UNKNOWN_FIELDS` detail: 150 invalid items and 25 unknown keys give `count: 171` (150 + 20 + 1).

Errors from other Standard Schema libraries (valibot, arktype) given as `{ schema }` are escaped and capped the same way.

## Codes

Built-in codes are in `ErrorCode`, from `nest-zod-kit/core`. It is a constant object and also a union type of its values.

| Code                      | `params`              |
| ------------------------- | --------------------- |
| `REQUIRED`                |                       |
| `INVALID_TYPE`            | `{ expected }`        |
| `TOO_SHORT` / `TOO_LONG`  | `{ min }` / `{ max }` |
| `TOO_FEW` / `TOO_MANY`    | `{ min }` / `{ max }` |
| `TOO_SMALL` / `TOO_BIG`   | `{ min }` / `{ max }` |
| `NOT_MULTIPLE_OF`         | `{ multipleOf }`      |
| `TOO_MANY_DECIMALS`       | `{ decimals }`        |
| `INVALID_FORMAT`          | `{ format }`          |
| `INVALID_EMAIL`           | `{ format: 'email' }` |
| `INVALID_URL`             | `{ format: 'url' }`   |
| `INVALID_DATE`            | `{ format }`          |
| `TOO_EARLY` / `TOO_LATE`  | `{ min }` / `{ max }` |
| `INVALID_OPTION`          | `{ options }`         |
| `NOT_UNIQUE`              |                       |
| `INVALID_TIMEZONE`        |                       |
| `INVALID_LOCALE`          |                       |
| `UNKNOWN_FIELD`           |                       |
| `TOO_MANY_UNKNOWN_FIELDS` | `{ max: 20, count }`  |
| `TOO_MANY_ISSUES`         | `{ max: 100, count }` |
| `TOO_DEEP`                | `{ max }`             |
| `INVALID`                 |                       |

- **`REQUIRED`**: missing, `null` or blank where a value is needed. A blank value in a union of literals is `REQUIRED`, also inside raw zod.
- **`INVALID_TYPE`**: the wrong JSON type. `"5"` for `@Int` gives `expected: 'number'`, `1.5` gives `expected: 'int'`. A value that matches no option of a plain union is `INVALID_TYPE` with `{ expected: 'union' }`. When exactly one option had the value's type, that option's own codes are reported instead (e.g. `TOO_LONG` from `@Str({ max }, (s) => s.or(…))`).
- **`TOO_SHORT` / `TOO_LONG`** are string lengths, **`TOO_FEW` / `TOO_MANY`** array sizes, **`TOO_SMALL` / `TOO_BIG`** numbers.
- **Exclusive bounds** add `inclusive: false`: `z.number().positive()` and `.gt(0)` give `TOO_SMALL` `{ min: 0, inclusive: false }`, `.lt(10)` gives `TOO_BIG` `{ max: 10, inclusive: false }`.
- **`INVALID_FORMAT`**: `@Uuid`, `@ObjectId`, `@Format`; `@Matches` and other regexes give no params.
- **`INVALID_DATE`**, **`TOO_EARLY` / `TOO_LATE`**: `@DateOnly`, `@DateTime`; `params` holds the bound the value was compared with.
- **`INVALID_OPTION`**: `@Enum`, `@Literal`, `@QueryBool`, a `oneOf` discriminator. Numeric options stay numbers.
- **`NOT_UNIQUE`**: `unique` / `uniqueBy`, on each repeated item.
- **`UNKNOWN_FIELD`**: a key the DTO does not declare.
- **`TOO_DEEP`**: see [the depth limit](nested-objects.md#depth-limit).
- **`INVALID`**: anything else, such as a refinement without a code.

New codes come in minor releases (see [Stability](../README.md#stability-and-versioning)): treat an unknown code like `INVALID`.

## Your own codes

Give a field its own code with `error`. Add `message` to give the code a server-side message:

```ts
// rename.dto.ts
import { ArrayOf, Dto, Str } from 'nest-zod-kit/core';

@Dto('RenameUserRequest')
export class RenameUserRequest {
  @Str(
    {
      max: 30,
      error: 'INVALID_USERNAME',
      message: { en: 'Use a-z, 0-9 and _ only.', bn: 'শুধু a-z, 0-9 এবং _ ব্যবহার করুন।' },
    },
    (s) => s.regex(/^[a-z0-9_]+$/),
  )
  username!: string;

  @ArrayOf(Str({ max: 20, error: 'BAD_TAG' }), { max: 5 }) tags!: string[]; // bad items: BAD_TAG; 6 tags: TOO_MANY
}
```

- `error` replaces every code of the field, including those of its items, record keys and values, and keys inside raw zod objects. On a field that holds a DTO (`@Nested`, `@ArrayOf(() => Dto)`, `oneOf`), `error` covers the field and its items themselves; the nested DTO's fields keep their own codes. An `error` on a field that holds a DTO in raw zod (`@Field(schemaOf(Dto), { error })`) likewise applies to the value itself (not an object), not to the DTO's fields, which keep their own codes, as with `@Nested`.
- `error` replaces the codes of that field's own rules (its type, format, length, bounds, extend-callback checks). It does not replace `REQUIRED`, `UNKNOWN_FIELD`, `TOO_DEEP` or the issue caps (`TOO_MANY_UNKNOWN_FIELDS`, `TOO_MANY_ISSUES`), the codes inside a nested DTO (they keep the nested DTO's own codes), or any code a `@Check` reports, even at that field: with a root `@Check(…, { error: 'TOO_EARLY', path: ['end'] })` and `@DateOnly({ min: '2020-01-01', error: 'BAD_END' }) end`, an `end` before the minimum is `BAD_END`, and a valid `end` the check rejects is `TOO_EARLY`.
- An item decorator's own `error` wins over the list's: `@ArrayOf(Str({ max: 20, error: 'BAD_TAG' }), { max: 5, error: 'BAD_TAGS' })` reports `BAD_TAG` for a bad item and `BAD_TAGS` for the list.
- `NOT_UNIQUE` is about the list, so on an item it takes the list field's `error`. An item decorator's `error`, or the `error` of the `uniqueBy` key's field, does not replace it.
- Codes are `UPPER_SNAKE_CASE`. A zod message written as a code (`{ error: 'INVALID_PHONE' }`) is reported as that code.
- `error` must be an `UPPER_SNAKE_CASE` code, like `@Check`'s: `@Str({ max: 2, error: 'bad code' })` throws `nest-zod-kit: @Str: error 'bad code' must be an UPPER_SNAKE_CASE code, e.g. 'INVALID_PHONE'.` when the decorator is created.
- `message` needs a code of your own. A code's message is app-wide: it is used wherever the code is reported, in every DTO. So `message` with a built-in code (`TOO_LONG`, `REQUIRED`, …) throws `nest-zod-kit: @Str: 'message' needs a code of your own: 'TOO_LONG' is built in and its message is app-wide. Reword built-in codes in messages.catalog.` To reword a built-in code, use `messages.catalog`. One code has one message: in production, giving it two different messages throws when the second decorator is created. Outside production the later message replaces the earlier one with a warning, since a hot reload runs the decorators again with the edited text. The same holds for `@Check` (`nest-zod-kit: @Check: 'message' needs a code of your own: …`).

## Errors found in services: `fieldError`

Some rules need the database ("this email is taken"). Throw `fieldError(field, code, params?)` from `nest-zod-kit/nest`: it is answered like a pipe error, with the same body and messages.

```ts
// signup.controller.ts
import { Body, Controller, Post } from '@nestjs/common';
import { ArrayOf, Dto, Email, Optional, Str, Url } from 'nest-zod-kit/core';
import { fieldError, Returns } from 'nest-zod-kit/nest';

@Dto('SignupRequest')
export class SignupRequest {
  @Str({ min: 1, max: 80 }) name!: string;
  @Email() email!: string;
  @Optional() @Url() website?: string | null;
  @ArrayOf(Str({ max: 30 }), { max: 10, unique: true }) interests!: string[];
}

const takenEmails = new Set(['ada@example.com']);

@Controller('signup')
export class SignupController {
  @Post()
  @Returns(null, 201)
  signup(@Body() body: SignupRequest) {
    if (takenEmails.has(body.email)) throw fieldError('email', 'EMAIL_TAKEN');
    if (body.interests.length > 5) throw fieldError('interests', 'TOO_MANY_FOR_PLAN', { max: 5 });
    if (body.website?.startsWith('http:')) throw fieldError(null, 'INSECURE_WEBSITE'); // a root error
  }
}
```

```json
{ "error": { "code": "VALIDATION_FAILED", "details": [{ "field": "email", "code": "EMAIL_TAKEN" }] } }
```

- **Status.** A `fieldError` is answered with the `status` option of the app that handles the request (for example 400 with `forRoot({ status: 400 })`). Its own `getStatus()` (what a catch-all filter of yours or code that catches it sees) is that same status when it is built during a request the module handles, a streamed body included. Built outside one (in a guard or a middleware, which run before the module's interceptor, or outside any request) it is 422; `DtoValidationFilter` still answers with the app's `status`.
- **An explicit status** wins over the module's status and over `exceptionFactory`: `new DtoValidationHttpException(details, dto?, status?)`. For example, `throw new DtoValidationHttpException([{ field: 'email', code: 'EMAIL_TAKEN' }], undefined, 409)` is answered with 409 and the default body, whatever `options.status` or `exceptionFactory` say. The same holds for a subclass (`class EmailTaken extends DtoValidationHttpException { constructor() { super([...], undefined, 409); } }`). Without a status it follows the module's.
- **`exceptionFactory`**, when configured, builds the reply for `fieldError` and `parseDto` errors too, exactly as for pipe errors, also when thrown inside a streamed body (an async generator, a `Readable`, a `ReadableStream`) before its first chunk; after it, the response is cut off and no filter runs. Your own filters for the factory's exception see them (see [Module options](nest-integration.md#module-options)). Each app uses its own factory. Errors thrown where no interceptor runs (a guard, a middleware) are built with the factory by `DtoValidationFilter`, but your own filters do not see them: an `HttpException` is answered with its status and body, anything else with a 500. Throw an `HttpException` from the factory if guards may fail validation.
- **`parseDto` on server-side data** (an upstream response, a database row, a webhook payload you fetch) should be `safeParseDto`, or wrapped in a `try` that turns `DtoValidationError` into your own error (a 502). Otherwise the filter answers it as a client 422 and sends your internal field paths and codes.
- With server-side messages on, add templates for your codes to `messages.catalog`.

## Codes only (default)

With `messages: false`, the default, the response carries codes and params, and the client owns the wording. This suits apps that already translate their UI. In the browser, [`applyApiErrors`](frontend.md#applyapierrors) puts the details on a form.

## Server-side messages

Pass an object to `messages`, and each detail and the response get a `message` in the request's locale:

```ts
// app-with-messages.module.ts
import { Module } from '@nestjs/common';
import { NestZodModule } from 'nest-zod-kit/nest';

@Module({
  imports: [
    NestZodModule.forRoot({
      messages: {
        locales: ['bn', 'en'], // default ['en', 'bn']
        defaultLocale: 'bn', // default 'en'
        attributes: {
          // field labels, by full path or last segment
          bn: { company: 'প্রতিষ্ঠানের নাম', contactEmail: 'ইমেইল' },
          en: { company: 'Company', contactEmail: 'Email' },
        },
        catalog: {
          // extra or replacement templates: locale → code → template
          bn: {
            SALARY_RANGE: 'সর্বোচ্চ বেতন সর্বনিম্ন বেতনের চেয়ে কম হতে পারে না।',
            EMAIL_TAKEN: 'এই ইমেইল আগেই ব্যবহার হয়েছে।',
          },
          en: { SALARY_RANGE: 'The maximum salary cannot be below the minimum.', EMAIL_TAKEN: 'This email is taken.' },
        },
        resolveLocale: (req) => (req as { user?: { locale?: string } }).user?.locale, // else Accept-Language
      },
    }),
  ],
})
export class AppWithMessagesModule {}
```

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "কিছু তথ্য সঠিক নয়।",
    "details": [
      {
        "field": "company",
        "code": "TOO_LONG",
        "params": { "max": 120 },
        "message": "প্রতিষ্ঠানের নাম সর্বোচ্চ ১২০ অক্ষরের হতে পারে।"
      }
    ]
  }
}
```

- **Templates** use `{attribute}` and the code's params (`{min}`, `{max}`, `{options}`, …). Numbers, lists and dates are formatted for the locale (`১২০` in Bangla). A template whose placeholders cannot all be filled is skipped.
- **Labels.** `{attribute}` is looked up by the full path (`salary.maxPaisa`), then by the last segment that is not an index (`maxPaisa`), then the `'*'` entry, else a generic "This field" (built in for `en` and `bn` only). A key written in brackets (`meta["a.b"]`) or a cut path has no label of its own.
- **Lookup order** for a code: the `message` given to its decorator, then `catalog`, then the built-in English and Bangla templates; first in the request's locale, then in each shorter prefix of it (`bn-BD` → `bn`), then the same for `defaultLocale`. So `locales: ['bn-BD', 'en']` answers in Bangla with the `bn` templates and labels; `catalog['bn-BD']` and `attributes['bn-BD']` entries, when given, come first.
- **Variants.** Exclusive bounds (`inclusive: false`) look for `TOO_SMALL.exclusive` / `TOO_BIG.exclusive` ("must be greater than 0") first, in `catalog` and then in the built-in templates. So a `TOO_SMALL` template of your own does not cover exclusive bounds: the built-in `TOO_SMALL.exclusive` wins. Override those keys in `catalog` too.
- **Plurals.** `TOO_SHORT`, `TOO_LONG`, `TOO_FEW`, `TOO_MANY` (`{min}`/`{max}`), `TOO_MANY_DECIMALS` (`{decimals}`) and `TOO_DEEP` (`{max}`) look for `'<CODE>.<category>'` before the code's own key, where the category is the count's plural category in the locale (`Intl.PluralRules`: `one`, `few`, `many`, `other`, …). The order is `catalog` (variant, then code), then the built-in templates (variant, then code). So your own `TOO_LONG` in `catalog.en` covers every count, 1 included. Add `TOO_LONG.one` only if you want a separate singular wording. English has built-in `.one` templates ("must be at most 1 character"); Bangla needs none. For a language with more forms, add them to `catalog` (`{ ru: { 'TOO_LONG.few': '…' } }`). Your own codes have no plural variants. A count given as a bigint (`1n`) or a whole-number string (`'1'`) is treated like the number.
- **Other locales.** A locale other than `en` and `bn` needs its templates in `catalog` and a generic label: `attributes: { fr: { '*': 'Ce champ' } }`. Without the `'*'` label, every template with `{attribute}` is skipped for a field without a label, and the message falls back to `defaultLocale`. `missingMessages` reports a missing generic label as `{ locale: 'fr', code: '*' }`.
- **Locale keys** of `locales`, `catalog` and `attributes` (and of a decorator's `message` record) match case-insensitively, with `_` = `-`: `locales: ['BN']` uses the built-in `bn` templates, and `catalog: { 'bn-BD': … }` serves a request resolved to `bn-bd`. An exact key wins over one that differs only in case.
- **Setup check.** `NestZodModule.forRoot` throws at startup when `messages.locales` is not a list of locale strings (`nest-zod-kit: messages.locales must be a list of locale strings, such as ['en', 'bn'].`) or `messages.defaultLocale` is not a locale string (`nest-zod-kit: messages.defaultLocale must be a locale string, such as 'en'.`). Translating never throws: `translateDetails` and `summaryMessage`, called directly, treat a `defaultLocale` that is not a string as `'en'`. A params object that cannot be read (a throwing getter or Proxy) counts as missing params, so the template is skipped.
- **Params of any value** never make the error response fail: a param that cannot be written as text (a null-prototype object from your own `@Check({ params })`) skips the template, and a hole in a list is written as empty text. A date-only bound is written as a date from year 1 (`0099-12-31` → "Dec 31, 99"); year `0000` is left as written.
- **Locale choice** (`Accept-Language`, `navigator.languages`): tags by `q`, then in order. A `q` must be `0` to `1` with at most three decimals; a tag with any other `q` is ignored (also `q=0.5=3`: the value is everything after the first `=`). A tag matches a locale exactly, then by each shorter prefix (`zh-Hant-TW` → `zh-Hant` → `zh`, so the script decides), each exactly or as the start of a configured locale (`bn` → `bn-BD`). `q=0` refuses a language range (`en;q=0` refuses `en` and `en-GB`): no tag and no `*` picks it. `*` picks `defaultLocale`, or the first configured locale not refused. Nothing matches: `defaultLocale`.
- **`resolveLocale`** returning `undefined`, `''` or anything but a string, or throwing, leaves the choice to `Accept-Language`.

The same functions work without Nest, from `nest-zod-kit/core`:

- `translateDetails(details, locale, options)` adds the messages.
- `resolveLocale(acceptLanguage, locales, defaultLocale)` picks a locale.
- `missingMessages(codes, options)` lists every `{ locale, code }` without a template (a regional locale is covered by its language: `bn-BD` by `bn`), and `{ locale, code: '*' }` for a locale without a generic label, for a CI check.
- `defaultCatalog` holds the built-in templates.

```ts
// messages.test.ts
import { ErrorCode, missingMessages } from 'nest-zod-kit/core';
import { expect, it } from 'vitest';

it('has a message for every code', () => {
  const catalog = { en: { EMAIL_TAKEN: 'This email is taken.' }, bn: { EMAIL_TAKEN: 'এই ইমেইল আগেই ব্যবহার হয়েছে।' } };
  expect(missingMessages([...Object.values(ErrorCode), 'EMAIL_TAKEN'], { catalog })).toEqual([]);
});
```

## Logging

`describeIssues(details, limit = 10)` gives one safe line for a log. With five details, `describeIssues(details, 2)` gives `"company REQUIRED, tags.0 TOO_LONG … and 3 more"`; with the default limit, all five are listed. Codes and escaped paths only, never values. `DtoValidationError.message` and `DtoValidationHttpException.message` use it.
