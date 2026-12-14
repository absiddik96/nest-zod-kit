# Responses and `@Returns`

## `@Returns`

```ts
// returns-examples.controller.ts
import { Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { Returns } from 'nest-zod-kit/nest';
import { JobResponse } from './jobs.dto.js';

declare const job: JobResponse; // stands for your own data

@Controller('examples')
export class ReturnsExamplesController {
  @Get('one')
  @Returns(JobResponse) // one object
  one() {
    return job;
  }

  @Get('many')
  @Returns([JobResponse]) // an array
  many() {
    return [job];
  }

  @Post()
  @Returns(JobResponse, 201) // with a status: also sets @HttpCode(201) and the OpenAPI status
  create() {
    return job;
  }

  @Delete(':id')
  @Returns(null) // no body: 204 unless you give a status, and the result is dropped
  remove(@Param('id') _id: string) {}
}
```

- `@Returns` parses **what the handler returned** with the DTO's response schema: keys the DTO does not declare (`passwordHash`, `__v`, …) are stripped, and the shape is checked.
- It is a method-level interceptor, kept the innermost one. Project interceptors that wrap the result in an envelope (`{ data: … }`) or cache it, at method, controller or global level, see the checked value and work as before.
- A result that does not match its DTO is a bug in the server. It is logged as an error, `nest-zod-kit: UsersController.find returned a value that does not match @Returns(UserResponse): email INVALID_TYPE`, naming the handler, the paths and the codes, never the values, and answered with Nest's default 500 body, `{"statusCode":500,"message":"Internal server error"}`.
- `@Returns(Dto)` does not check the handler's return type at compile time: a handler may be typed to return anything, and a mismatch shows up only at runtime as the 500 above. Type the handler yourself (`Promise<UserResponse>`) to get the compiler's help.
- A route without `@Returns` is reported at startup: a warning by default, see `onMissingReturns` in [Module options](nest-integration.md#module-options). A route that declares a body that is not JSON is checked on each request instead (see [What passes through unchecked](#what-passes-through-unchecked)).

### Streams

A handler may return a stream instead of a value: an async generator, a Node `Readable`, a web `ReadableStream`. Nest sends each object it yields as a line of JSON (`application/x-ndjson`), and strings and binary data as they are.

- With `@Returns(Dto)`, **every object chunk is parsed** with the DTO's response schema, as a single result is: undeclared keys are stripped. On a stream, `@Returns(Dto)` and `@Returns([Dto])` mean the same: each chunk that is an array is checked as `Dto[]` (a batch), every other chunk as one `Dto`. Strings and binary chunks pass.
- The checked stream is the same kind as the one the handler returned: an interceptor of yours still gets a `Readable` it can `.pipe()` (into `csv-stringify`, say) or a `ReadableStream` it can `.pipeThrough()`.
- A chunk that does not match is logged the same way and stops the stream (the generator's `finally` runs). If it is the first chunk, the client gets the 500 body, `{"statusCode":500,"message":"Internal server error"}`, and nothing of the chunk. Later on, the status and the earlier chunks are sent already, so the response is cut off, as Nest does for any stream that fails once it has started.
- A route that returns a stream of objects needs `@Returns(Dto)` like any other: async generator methods and methods declared to return `Readable` or `ReadableStream` are reported by `onMissingReturns`.
- A stream of bytes needs no `@Returns`: return a `StreamableFile` or a web `Response`. Declare the method's return type as `StreamableFile` (or `Response`) and make the method non-`async`: TypeScript emits no return type for `async f(): Promise<StreamableFile>`, so such a route is reported as missing `@Returns`. The declared type is only trusted at startup: a value with fields that such a route returns (a cast, an `any` from a service) is still reported per request. For a `Readable` of text or bytes, wrap it, `new StreamableFile(readable)`, or declare its type with `@Header('Content-Type', 'text/plain')` (see below). Do not add `@Returns(null)` to such a route: it means "no body", and the bytes are dropped.

<!-- docs-check: skip -->

```ts
@Get('export')
@Returns(JobResponse) // each line is a JobResponse
async *export() {
  for await (const job of this.jobs.cursor()) yield job;
}
```

### What passes through unchecked

- These routes need no `@Returns`, and their result passes through unchecked, because Nest never sends it as a JSON body:
  - routes that write their own response: `@Res()` without `passthrough` (the result is ignored);
  - routes that redirect: `@Redirect()` (the result is the redirect target);
  - routes that send events: `@Sse()`. The `data` objects of the events are sent as JSON **unchecked**, with or without `@Returns`: map them to response objects yourself;
  - routes that render a view: `@Render('template')` (the result is the template's data). `@Render('')` renders nothing (Nest sends the result as JSON), so it needs `@Returns`.
- `@Returns(ViewDto)` on a `@Render()` route still allowlists the template variables.
- **A route that declares a body other than JSON** needs no `@Returns` at startup: `@Header('Content-Type', …)` with a type that does not contain `json` (for example `text/plain`, `text/csv` or `text/html; charset=utf-8`), or a method declared to return `StreamableFile` or a web `Response`. With several `@Header('Content-Type', …)` on one method, the one written first (the top one) is sent and counts. Any type that contains `json` (`application/json`, `text/json`, `application/problem+json`) is JSON. A value computed by a function, or an empty one, counts as JSON too, so such a route is still reported.
  - Such a route is checked on every request instead: when the handler returns a value that carries fields, or streams one, it is reported like a missing `@Returns`. With `onMissingReturns: 'throw'` that is a `MissingReturnsError` and a 500; with `'warn'`, one warning per route, and the value is sent. A value carries fields when it is an object (a `Map`, a class instance, …) or an array that holds one at any depth. These pass: strings, numbers, booleans, `null`, binary data (`Buffer`, typed arrays, `ArrayBuffer`), a `Date`, a `StreamableFile`, a web `Response`, arrays of those (`['email', 'a@x.io']`, rows of strings), and streams of them. A `Date`, `ArrayBuffer`, `DataView` or boxed value with keys of its own, and any value with its own `toJSON`, carries fields. A typed array or `Buffer` with extra properties of its own is not looked at (its keys are its indexes); such a value is sent as Express serializes it.
  - **A CSV or text route whose interceptor serializes objects** (the handler returns entities, a `CsvInterceptor` turns them into rows) needs `@Returns([Dto])`: the check runs before the interceptor, so the CSV holds only the DTO's columns. Without it, every column of the entity, `passwordHash` included, ends up in the file.
  - A route that returns the text itself needs no `@Returns`. With `@Returns(Dto)` it fails with a 500, because a string is not the DTO.
- An `async` method that returns a stream (`Promise<Readable>`) cannot be recognized at startup and is reported as missing `@Returns`. For a stream of objects, add `@Returns(Dto)`: it checks the stream the promise resolves to. For bytes, make it a non-`async` method declared `: StreamableFile`, or set `onMissingReturns` for that app. Do not use `@Returns(null)`: that means "no body".

### Decorators that wrap the method

A method decorator that replaces the handler (tracing, timing: `descriptor.value = function wrapped(...) {…}`) is fine when it is the decorator closest to the method (the last one written): routes are found by their method name, not by the function's name, and a mismatch is logged with `Controller.method`. Decorators written below it store their metadata on the function it replaces, so `@Get() @Trace() @Returns(Dto) m()` loses `@Returns` (reported at startup as a missing `@Returns`, and the result is sent unchecked); write `@Get() @Returns(Dto) @Trace() m()`.

### Mapping interceptors

A method-level interceptor that maps the result to another shape, such as a `SerializeInterceptor(UserDto)` that turns an entity into a DTO, runs **outside** the `@Returns` check: the check always sees what the handler returned, before any project interceptor. So the handler itself must return something that fits the `@Returns` DTO. Map entities to response objects in the handler or the service instead of in an interceptor.

## Requests and responses differ

Every DTO has two schemas: `schemaOf(Dto)`, the request schema the pipe and `parseDto` use, and `schemaOf(Dto, 'response')`, which `@Returns` uses. A request is untrusted input. A response is your own data on its way out, so the response schema is an **allowlist and a shape check**, not a second validation: an old record that breaks today's `max` must not turn into a 500.

| Rule                       | Request         | Response           |
| -------------------------- | --------------- | ------------------ |
| Unknown keys               | `UNKNOWN_FIELD` | stripped           |
| Types, nesting, `null`     | checked         | checked            |
| Enum and literal values    | checked         | checked            |
| Trim, normalize, lowercase | applied         | not applied        |
| Lengths, sizes, bounds     | checked         | not checked        |
| Formats and patterns       | checked         | "is a string"      |
| `@Check`, `@RequiredIf`    | applied         | not applied        |
| Extend callbacks           | applied         | not applied        |
| `@Default`                 | fills in        | not filled in      |
| Depth limit                | applied         | not applied        |
| Open-ended fields          | allowed         | refused at startup |

Details:

- "Lengths, sizes, bounds" covers string lengths, array sizes, number and date bounds, `multipleOf`, `decimals` and `unique`. "Formats" covers `@Email`, `@Url`, `@Uuid`, `@Matches`, `@Format` and the like.
- `@Default`: in a response the field must be present.
- `@DateTime` / `@DateOnly`: a response takes a string as it is, or a `Date`, sent as an ISO string (`@DateOnly`: its UTC `YYYY-MM-DD`).
- `@ObjectId`: a response takes a string as it is, or an object with `toHexString()`, sent as its hex string.
- `@Int` and `@QueryInt` check for an integer in a response, `@Num` for a number; no bounds.
- Raw zod (`@Field`, `customField`, `@ArrayOf` / `@QueryArray` items): used as written, its checks included (`z.string().max(2)` rejects a longer string in a response too), except that strict objects strip unknown keys. What changes a value on the way in needs a response schema of its own (see below).
- Extend callbacks: a callback that keeps the type (`.regex()`, `.refine()`, `.overwrite()`) does not run in a response, and the decorator's response rules apply (`@DateTime` still sends a `Date` as an ISO string). A callback that changes the type needs a response schema of its own (see below).

## Response schemas you give

A built-in decorator knows its response schema. When a field's value changes type on its way in, the response cannot know what a handler returns, so you give it: `@Field(schema, { response: z.… })`, `customField(schema, { response })`, or `{ response }` in the options of any decorator that takes an extend callback. It is the schema of what the handler returns, used as written for `@Returns` and in the OpenAPI response (a transform or a pipe is fine there), but it is still the allowlist of what is sent: building it throws when what it sends allows anything, at any depth (`z.any`, `z.unknown`, a `z.record` with open keys or `z.looseRecord`, `looseObject`/`.passthrough()`/`.catchall()`, `z.custom`, `z.instanceof`), or holds a DTO's request schema (`schemaOf(Dto)`: use `schemaOf(Dto, 'response')`). The `response` schema is not type-checked against the property: it must accept what the handler returns (TypeScript does not compare the two). Only what a pipe or transform gives is checked, not its input side: `z.looseObject({ id }).transform((o) => ({ id: o.id }))` is accepted. A record with a closed set of keys (`z.enum`, `z.literal`, a union of them, `z.partialRecord`) is accepted too; unlike an object, it rejects extra keys instead of stripping them.

```ts
// response-schemas.dto.ts
import { Dto, Field, Int, z } from 'nest-zod-kit/core';

@Dto('StatsResponse')
export class StatsResponse {
  @Int({ response: z.number().int().nullable() }, (n) => n.or(z.null())) count!: number | null;

  @Field(
    z
      .string()
      .transform((s) => s.length)
      .pipe(z.number()),
    { response: z.number() },
  )
  length!: number;
}
```

It is needed for:

- an extend callback that changes the type: `.nullable()`, `.or(…)`, `.transform()`, `.pipe()`, a default;
- raw zod that holds a pipe, a transform, a preprocess, a codec, a `.default()`, `.prefault()` or `.catch()`, a `z.lazy()` (`z.json()` too) or a getter that refers to its own object;
- a bigint (`z.int64()`, `z.bigint()`, `z.coerce.bigint()`): JSON cannot carry one, so return it as a string from the handler and give `{ response: z.string() }`.

Without it, the app stops at startup, when the response schema is built:

```text
nest-zod-kit: the response schema of StatsResponse (used by GET /stats (StatsController.get)) cannot be built: 'StatsResponse.count': its extend callback changes the value's type, so a response cannot check it with the decorator's own rules: give the decorator { response: z.… }, the schema of what a handler returns (e.g. { response: z.number().nullable() }).
nest-zod-kit: the response schema of StatsResponse (used by GET /stats (StatsController.get)) cannot be built: 'StatsResponse.length': a response cannot use a .pipe(), .transform(), z.preprocess() or z.codec() as written: give the field { response: z.… }, the schema of what a handler returns (for a DTO inside it, schemaOf(Dto, 'response')).
```

- A DTO inside a response schema of yours is `schemaOf(Dto, 'response')`. `schemaOf(Dto)` is the request schema, which a response refuses. A DTO's response schema inside raw zod (`@Field(z.array(schemaOf(Item, 'response')))`) needs no `{ response }`.
- A request DTO never builds its response schema, so these fields need `{ response }` only in DTOs that `@Returns` uses (and the DTOs nested in them).

## What a response refuses

A response cannot allowlist what it does not describe. A `@Returns` DTO (or a DTO nested in one) holding any of these stops the app at startup, `{ response }` or not:

- open-ended values: `z.any()`, `z.unknown()`, `z.record()` with open keys, `z.looseObject()`, `.catchall()`, `.passthrough()`;
- `z.custom()` and `z.instanceof()`: their shape cannot be checked.

```text
nest-zod-kit: the response schema of AuditEntry (used by GET /audit (AuditController.list)) cannot be built: 'AuditEntry.data': a response cannot hold z.unknown(): it allows anything.
```

Describe the field with a DTO instead: `@Nested`, `oneOf`, or `@Field(z.object({ … }))`. A request DTO may hold all of these; the refusal is about responses only.
