# Nest integration

## Module options

```ts
// app-options.module.ts
import { Module, UnprocessableEntityException } from '@nestjs/common';
import { NestZodModule } from 'nest-zod-kit/nest';

@Module({
  imports: [
    NestZodModule.forRoot({
      errors: 'first', // 'first' (default): one issue per field; 'all': every issue
      status: 422, // HTTP status of a validation error (default 422)
      maxDepth: 32, // levels of objects an input may hold, the root included (default 32)
      messages: false, // false (default): codes only; or an object, see "Server-side messages"
      onMissingSchema: 'throw', // body/query/param without a DTO or schema: 'throw' at startup (default) or 'warn'
      onMissingReturns: 'warn', // route without @Returns: 'warn' (default), 'throw' or 'ignore'
      // optional: your own exception instead of DtoValidationHttpException
      exceptionFactory: (details, dtoName) => new UnprocessableEntityException({ dto: dtoName, details }),
    }),
  ],
})
export class AppOptionsModule {}
```

- **`messages`**: see [Server-side messages](errors-and-messages.md#server-side-messages).
- **`maxDepth`** (default 32, a whole number from 1 to 256): how many levels of objects a body, query, param or `{ schema }` argument may hold, the root included. Deeper input is one `TOO_DEEP` detail (`params: { max }`), found before the input is parsed. A DTO's own `@Dto(name, { maxDepth })` wins for that DTO. Any other value stops the app at startup: `nest-zod-kit: NestZodModule options: maxDepth must be a whole number from 1 to 256, got 0.` See [the depth limit](nested-objects.md#depth-limit).
- **`onMissingSchema: 'warn'`** logs the problem instead of stopping the app. The argument is still never passed on unvalidated: a request that reaches it fails with `MissingSchemaError` (500).
- **`onMissingReturns`** reports routes without `@Returns` at startup. A route that declares a body other than JSON (a non-JSON `@Header('Content-Type', …)`, or a `: StreamableFile` / `: Response` return type) is checked per request instead: one that returns a value with fields gets a `MissingReturnsError` (500) under `'throw'`, and one warning per route under `'warn'` (the value is sent). See [What passes through unchecked](responses.md#what-passes-through-unchecked).
- **`exceptionFactory(details, dtoName)`** builds the exception for invalid input, on HTTP and GraphQL.
  - The module's interceptor applies it to every validation error raised inside it: pipe errors, and `fieldError()` / `parseDto()` errors thrown by a handler, a service it calls, an interceptor inside the module's, or the async generator / `Readable` / `ReadableStream` the handler returned (before its first chunk; later, the response is cut off as for any stream error). This holds when an interceptor of yours wraps or pipes that stream (a `{ data }` envelope, a `pipe()` into `csv-stringify`): the error is mapped where the stream is made, by the `@Returns` check, the check of a `text/csv` route, or, on a route without `@Returns` (allowed under `onMissingReturns: 'warn'` or `'ignore'`), an interceptor the module puts innermost on it. They become the factory's exception before any exception filter sees them, so your own filter for it (an `APP_FILTER` with `@Catch(ApiError)`) answers all of them, with its headers and logging.
  - Returning `undefined` or `null` keeps the default reply.
  - Anything else is thrown as it is: an `HttpException` is answered with its status and body (a string body as `{"statusCode":…,"message":…}`); a plain `Error`, or a factory that throws, gets Nest's generic 500.
  - A `DtoValidationHttpException` given a status explicitly (`new DtoValidationHttpException(details, dto, 409)`, or a subclass that passes one) is **not** passed to the factory. It keeps its status and the default body.
  - Errors thrown where no interceptor runs (a guard, a middleware) are built with the factory by `DtoValidationFilter`, but your own filters do not see them: an `HttpException` is answered with its status and body, anything else with a 500. Throw an `HttpException` from the factory if guards may fail validation.
  - Interceptors of your own that run inside the module's see the original `DtoValidationHttpException` / `DtoValidationError` for pipe and handler errors (the error of a stream the handler returned is already the factory's exception): those registered with `app.useGlobalInterceptors()`, `APP_INTERCEPTOR`s of modules imported after `NestZodModule`, and controller- and method-level ones. Only interceptors that run outside the module's (an `APP_INTERCEPTOR` of the root module or of a module imported before `NestZodModule`) see the factory's exception, and a validation error thrown inside one of them takes the filter path.
  - A web `Response` whose body stream fails takes the filter path: `DtoValidationFilter` applies the factory, and your own `@Catch(ApiError)` filter does not see it.
  - Not used in gateways and microservices: there the validation error itself is thrown (see [Microservices, WebSockets, GraphQL](#microservices-websockets-graphql)). A `ZodValidationPipe` that runs where the module does not (a microservice connected without `inheritAppConfig`) never applies it either.

### `forRootAsync`

`forRootAsync()` takes the same options from a factory, for example from `ConfigService`: `{ imports, useFactory, inject }`, `useExisting`, or `useClass`. A `useClass` (or `useExisting`) provider must have a `create()` method that returns the options:

```ts
// async-options.module.ts
import { Injectable, Module } from '@nestjs/common';
import { NestZodModule, type NestZodModuleOptions } from 'nest-zod-kit/nest';

@Injectable()
export class ValidationOptions {
  create(): NestZodModuleOptions {
    return { status: process.env.API_V1 === 'true' ? 400 : 422 };
  }
}

@Module({ imports: [NestZodModule.forRootAsync({ useClass: ValidationOptions })] })
export class AsyncOptionsModule {}
```

### One module, one pipe

- The module is always global (there is no `isGlobal` option): the pipe and the filter are app-wide, and any module can inject `NEST_ZOD_OPTIONS` (the options with their defaults applied). Overriding it in a test (`overrideProvider(NEST_ZOD_OPTIONS)`) needs complete options: a partial value (`useValue({ status: 400 })`) stops the app with `nest-zod-kit: NEST_ZOD_OPTIONS has no …`. Pass the options to `NestZodModule.forRoot({ … })` instead.
- **Import it once**, in the root module. Importing it twice (`forRoot()` in two modules, or `forRoot()` and `forRootAsync()`) stops the app at startup:

  ```text
  nest-zod-kit: NestZodModule is imported 2 times in this app (forRoot() / forRootAsync()). Import it once, in the root module: it is global, so every module already gets its pipe, filter and options.
  ```

  Not in a lazily loaded module (`LazyModuleLoader.load()`): Nest does not apply the `APP_PIPE`, `APP_INTERCEPTOR` and `APP_FILTER` of a module loaded lazily, so nothing would be validated, and no error says so.

- **Do not register another library's validation pipe** next to it: not Nest's `ValidationPipe`, not `StandardSchemaValidationPipe`. Another library's pipe validates every argument a second time, on values that are already converted (`page: 2` instead of `"2"`): `StandardSchemaValidationPipe` rejects them, and `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })` rejects every field (a DTO has no class-validator metadata). A plain `ValidationPipe()` happens to let them through, but only adds work.
  - Another `ZodValidationPipe` is harmless and does nothing where the module runs: in a request the module handles, only the module's own pipe validates, and every other `ZodValidationPipe` (`useGlobalPipes(new ZodValidationPipe(…))`, `@UsePipes(ZodValidationPipe)`, `@Body(ZodValidationPipe)`, an `APP_PIPE` of your own in any module) passes values through untouched. So every argument is parsed exactly once. Such a pipe validates only where the module does not run: see [hybrid apps and GraphQL field resolvers](#microservices-websockets-graphql).
  - This is about the arguments Nest hands to pipes: do not call `new ZodValidationPipe(…).transform()` yourself inside a request, it passes the value through there. Use `parseDto` / `safeParseDto`.

## At startup

`NestZodModule` checks every controller route while the app is created, inside `NestFactory.create()` or `Test.createTestingModule(...).compile()`:

- It binds each `@Body()`, `@Query()` and `@Param()` argument to its DTO's schema.
- It **builds every DTO a route uses**, request DTOs and `@Returns` DTOs, nested ones included. A broken DTO (a `@Default` the field rejects, an open-ended response field, a `oneOf` whose variants lack the key, a `@Nested` class with no decorators at all, …) stops the app now, not on the first request. The error names the DTO by its class name, the route, and the field:

  ```text
  nest-zod-kit: the request schema of Job (used by POST /jobs (JobsController.create)) cannot be built: 'Job.salary' has @Default(-5), which the field rejects (TOO_SMALL).
  ```

  The same form is used for the route's own `@Body()`/`@Query()`/`@Param()` DTO, a nested DTO and a `@Returns` DTO (`the response schema of …` for its response side). When the problem is inside a nested DTO, the error names the route's DTO and appends the field that holds it, ` (field 'Wrap.job')`, even when the cause names a field of its own. When the cause names no field, the field is appended the same way: ` (field 'Job.salary')`.

- It reports arguments without a schema (`onMissingSchema`) and routes without `@Returns` (`onMissingReturns`), in one error or as warnings:

  ```text
  nest-zod-kit: 1 route problem(s) found at startup:
    - GET /jobs/search (JobsController.search): @Query('q') (index 0, typed String) has no schema. Type it with a @Dto class or pass { schema }.
  ```

  With `onMissingSchema: 'warn'` the same line is logged as a warning, without the `nest-zod-kit: … found at startup:` header, and every request that reaches the argument fails with a `MissingSchemaError` (500), logged as:

  ```text
  MissingSchemaError: nest-zod-kit: BadController.create has @Body() (index 0, typed Object) without a schema, so it cannot be validated. Type it with a class that has @Dto('Name') (an interface, 'any' or a primitive is not enough), or pass { schema } to the decorator. Path params by name (@Param('id')) need neither.
  ```

- Route paths include the `RouterModule` path and the version (`GET /admin/jobs (version 2)`), but not the global prefix: `app.setGlobalPrefix()` runs after the check.
- The same report is available in tests: see [`collectRouteViolations`](testing.md#route-checks).

**Controllers wrapped by a class decorator** (in a `Proxy`) **or built by a mixin** are checked and validated like any other: the module reads and writes argument metadata where Nest 12.5 reads it. (`@nestjs/swagger` does not document the parameters of a mixin's copied methods: see [OpenAPI](openapi.md#known-limitations).)

## What the pipe validates

| Argument                                                       | What happens               |
| -------------------------------------------------------------- | -------------------------- |
| `@Body() b: Dto`, `@Query() q: Dto`, `@Param() p: Dto`         | parsed with the DTO        |
| any argument given `{ schema }`                                | parsed with the schema     |
| `@Param('id') id: string`                                      | passed through             |
| `@Body()`, `@Query()`, `@Param()` without a DTO type or schema | **refused**                |
| custom param decorators without a schema                       | passed through             |
| `@Payload()`, `@MessageBody()`, `@Args()`                      | parsed if typed with a DTO |

- **A `@Dto` type** is what the argument is parsed with. That holds for one field too: `@Query('filter') filter: FilterDto`. A nested query object (`?filter[q]=ab`) needs Express's extended query parser, `app.set('query parser', 'extended')`: Express 5's default parser keeps `filter[q]` as a flat key, so `filter` is missing (`{ field: null, code: 'REQUIRED' }`: a named argument reports at its own root).
- **`{ schema }`** works on `@Body({ schema })`, `@Query('page', { schema })`, `@RawBody({ schema })` and custom param decorators. A zod schema gets the request rules of [raw zod](raw-zod.md#how-raw-zod-is-adapted): objects reject unknown keys, `z.looseObject` and `.catchall()` are kept as written, and nesting past `maxDepth` levels of objects (default 32) gives `TOO_DEEP`. Other Standard Schema libraries (valibot, arktype) are used as written; their errors are `INVALID`, or their message when it is written as a code. A `{ schema }` reports its own codes, even when the argument is typed with a `@Dto`. OpenAPI documents a zod schema as the request checks it (objects strict), and other libraries' schemas as written when they provide Standard JSON Schema (`~standard.jsonSchema`, as arktype does). Without it (valibot 1.x), the body is documented as an empty object: describe it with `@ApiBody()`.
- **One path param by name** (`@Param('id')`) is a string and passes through; add `ParseIntPipe` and friends as usual.
- **Refused** means: typed with an interface, `any`, `object` or a primitive, and no schema. That is a startup error, or with `onMissingSchema: 'warn'`, a `MissingSchemaError` and a 500 on every request. Never passed on unvalidated.
  - At startup the error is the route report:
    ```text
    nest-zod-kit: 1 route problem(s) found at startup:
      - POST /bad (BadController.create): @Body() (index 0, typed Object) has no schema. Type it with a @Dto class or pass { schema }.
    ```
  - With `'warn'`, each request gets a 500 and the log names the handler and the argument: `MissingSchemaError: nest-zod-kit: BadController.create has @Body() (index 0, typed Object) without a schema, so it cannot be validated. …`.
- **Custom param decorators** without a schema (`@CurrentUser()`) and Nest's own `@Headers()`, `@Cookies()`, `@SignedCookies()`, `@Session()`, `@Ip()`, `@HostParam()`, `@UploadedFile()`, `@UploadedFiles()` and `@RawBody()` (without `{ schema }`) pass through untouched, even when typed with a DTO.
  - For Nest's own decorators, a `@Dto` type is reported at startup as a warning, never fatal, whatever `onMissingSchema` says. It is also listed in `collectRouteViolations()` with `kind: 'unvalidated-dto'`:
    ```text
    GET /me (MeController.get): @Cookies() (index 0, typed CookieDto) is not validated: Nest passes @Cookies() arguments through, so the @Dto type is not applied. Parse the value in the handler with parseDto(CookieDto, value).
    ```
  - Parse such values in the handler: `parseDto(CookieDto, cookies)`.
- **Other transports**: see [Microservices, WebSockets, GraphQL](#microservices-websockets-graphql).

```ts
// webhooks.controller.ts
import { Body, Controller, createParamDecorator, type ExecutionContext, Post } from '@nestjs/common';
import { z } from 'nest-zod-kit/core';
import { Returns } from 'nest-zod-kit/nest';

const ClientVersion = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext) =>
    ctx.switchToHttp().getRequest<{ headers: Record<string, string | undefined> }>().headers['x-client-version'],
);

const PingBody = z.strictObject({ event: z.literal('ping'), sentAt: z.iso.datetime() });

@Controller('webhooks')
export class WebhooksController {
  @Post('ping')
  @Returns(null)
  ping(
    @Body({ schema: PingBody }) body: z.infer<typeof PingBody>,
    @ClientVersion({ schema: z.string().regex(/^\d+\.\d+\.\d+$/) }) version: string,
  ) {
    console.log(body.sentAt, version);
  }
}
```

The value a handler gets is the parsed value: a plain object, unknown keys rejected, blanks normalized, defaults applied. Invalid input throws `DtoValidationHttpException`.

## Validation errors are `HttpException`s

The pipe and `fieldError()` throw `DtoValidationHttpException` (from `nest-zod-kit/nest`): an `HttpException` with the configured status, `getResponse()` returning the codes-only body, and `.details` and `.dto`. `parseDto()` throws the core `DtoValidationError`, which is not an `HttpException`. The module's `DtoValidationFilter` answers both, with messages when they are on.

### Your own exception filters

Nest checks global filters **from the last registered to the first**:

- Filters added with `app.useGlobalFilters(a, b)` come after the `APP_FILTER` providers, so they are checked first, and `b` is checked before `a`.
- `APP_FILTER` providers are registered in module order: a module imported **after** `NestZodModule` is checked before the module's filter, one imported **before** it after.

So a catch-all `@Catch()` or an `@Catch(HttpException)` filter of your own takes over validation errors when it is registered with `useGlobalFilters()`, or is an `APP_FILTER` in a module imported after `NestZodModule`. What it then does:

- A catch-all extending `BaseExceptionFilter` still answers pipe and `fieldError()` errors with their status and the codes-only body (they are `HttpException`s), but without messages. `parseDto`'s `DtoValidationError` gets a **500**.
- An `@Catch(HttpException)` filter answers pipe and `fieldError()` errors its own way.
- With `exceptionFactory`, the factory's exception is what your filters see, for pipe errors and for `fieldError()` and `parseDto()` errors thrown by handlers alike. A filter that catches it (`@Catch(ApiError)`) answers all of them.

The fix: list `validationFilter(app)` (from `nest-zod-kit/nest`) **last**. It builds a `DtoValidationFilter` with the app's own `NestZodModule` options (status, messages, `exceptionFactory`):

```ts
// filters-main.ts (ESM only: it uses top-level await)
import 'reflect-metadata';
import { type ArgumentsHost, Catch } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost, NestFactory } from '@nestjs/core';
import { validationFilter } from 'nest-zod-kit/nest';
import { AppModule } from './app.module.js';

@Catch()
class AllExceptionsFilter extends BaseExceptionFilter {
  override catch(exception: unknown, host: ArgumentsHost): void {
    // report the error somewhere, then answer as Nest would
    super.catch(exception, host);
  }
}

const app = await NestFactory.create(AppModule);
const { httpAdapter } = app.get(HttpAdapterHost);
app.useGlobalFilters(new AllExceptionsFilter(httpAdapter), validationFilter(app));
await app.listen(3000);
```

- `useGlobalFilters(validationFilter(app), new AllExceptionsFilter(httpAdapter))` does **not** work: the filter listed first is checked last.
- With an `APP_FILTER` catch-all in a module imported after `NestZodModule`, either import that module before `NestZodModule`, or add `app.useGlobalFilters(validationFilter(app))`.
- `validationFilter(app)` throws `nest-zod-kit: NestZodModule is not imported in this app.` when the module is missing.

### 500 responses

Every 500 answers with Nest's default body for an unknown error, `{"statusCode":500,"message":"Internal server error"}`: a `MissingSchemaError`, a `ReturnsMismatchError`, a `MissingReturnsError`, an `exceptionFactory` that returns a plain `Error` or throws (for pipe, `fieldError()` and `parseDto()` errors alike). What went wrong is in the log, never in the response.

- **`ReturnsMismatchError`**: a `@Returns` route returned a value (or streamed a chunk) that does not match its DTO. Logged with paths and codes, never values. On a stream: as the first chunk it is the 500; later, the response is cut off and the stream stopped. Its `expected` is `Dto` or `[Dto]` (for an array result or an array chunk).
- **`MissingReturnsError`**: a route without `@Returns` that declares a body other than JSON returned (or streamed) a value with fields. Its `handler` names the route and `declared` what it declares (`Content-Type text/csv`, `return type StreamableFile`). Thrown under `onMissingReturns: 'throw'`, logged once per route under `'warn'`:

  ```text
  nest-zod-kit: ExportController.csv has no @Returns and returned an object, but its route declares Content-Type text/csv: the object's fields are not checked and may leak. Add @Returns(Dto) or @Returns([Dto]) (it checks what the handler returns, before any interceptor turns it into the response), or return only strings, binary data or a StreamableFile.
  ```

### Malformed bodies

A body that is not valid JSON never reaches the pipe: Express's body parser fails first, and Nest answers `400 {"message":…,"error":"Bad Request","statusCode":400}` with the message of `JSON.parse` (`Unexpected token … is not valid JSON`, `Unexpected end of JSON input`, `Expected property name or '}' in JSON at position 1 …`), which can quote up to about ten characters of the body. To answer it in your own format, add a filter for it:

```ts
// malformed-body.filter.ts
import { type ArgumentsHost, BadRequestException, Catch } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import type { Response } from 'express';

@Catch(BadRequestException)
export class MalformedBodyFilter extends BaseExceptionFilter {
  override catch(exception: BadRequestException, host: ArgumentsHost): void {
    if (!(exception.cause instanceof SyntaxError)) {
      super.catch(exception, host);
      return;
    }
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(400)
      .json({ error: { code: 'MALFORMED_BODY', details: [] } });
  }
}
// providers: [{ provide: APP_FILTER, useClass: MalformedBodyFilter }]
```

## Validating outside HTTP

Use the same DTOs for job payloads, queue messages, WebSocket events or CLI input:

```ts
// send-email.job.ts
import { DtoValidationError, Dto, Email, parseDto, safeParseDto, Str } from 'nest-zod-kit/core';

@Dto('SendEmailJob')
export class SendEmailJob {
  @Email() to!: string;
  @Str({ min: 1, max: 200 }) subject!: string;
}

export function handle(payload: unknown): void {
  const job = parseDto(SendEmailJob, payload); // throws DtoValidationError (with .details)
  console.log(job.to);
}

export function tryHandle(payload: unknown): void {
  const result = safeParseDto(SendEmailJob, payload, { errors: 'all' });
  if (!result.success) console.warn('bad job payload', result.details);
}

export function isValidationError(error: unknown): error is DtoValidationError {
  return error instanceof DtoValidationError;
}
```

- Parsed values are plain objects typed as the DTO, never class instances. An optional key given as `undefined` is absent from the result, so the type holds under `exactOptionalPropertyTypes`.
- `{ schema: schemaOf(Dto) }` (a DTO's request schema given as an argument's schema, as in `@Body({ schema: schemaOf(Dto) })`) always behaves as that DTO, whatever the argument is typed with: it is documented as the DTO's component, built at startup, and parsed as the DTO (its field `error` codes and its own `maxDepth`).
- `schemaOf(Dto)` returns the DTO's zod schema itself (`schemaOf(Dto, 'response')` the response schema), field `error` codes included. Prefer `safeParseDto`: a schema parsed directly has no [depth limit](nested-objects.md#depth-limit). If you parse it yourself, parse with `{ reportInput: true }` and pass the issues to `toIssueDetails(issues, { errors? })`, or pass the value you parsed as `input`: `toIssueDetails(issues, { input })`. Either way, a required literal, enum or union of literals that got nothing (missing, `null`, `""`, whitespace) is `REQUIRED`, not `INVALID_OPTION` / `INVALID_TYPE`. With neither, a missing value is recognized only from zod's English message, so under another zod locale (`z.config(z.locales.fr())`) it is `INVALID_TYPE`, and a missing literal, enum or union is `INVALID_OPTION` / `INVALID_TYPE` even in English. `input` is compared with the issues as given: when a `z.preprocess` reshapes the value before checking it, use `{ reportInput: true }` instead.
- In a Nest service, prefer `fieldError()` to `parseDto()`: it is an `HttpException`, so any filter answers it with the right status.
- **`parseDto` on data that is not the client's** (an upstream API's response, a database row, a webhook you fetch): the filter answers **every** `DtoValidationError` with a 422 carrying its `details`, so a failure there sends your internal field paths and codes to the client, as if the client had sent bad input. Use `safeParseDto` and handle the failure, or catch `DtoValidationError` and throw your own error (a 502, say).

### Microservices, WebSockets, GraphQL

Fail-closed applies to HTTP routes only.

- A microservice `@Payload()`, a gateway `@MessageBody()` or a resolver `@Args()` typed with a `@Dto` class is validated by the pipe. One typed `unknown`, or anything else, passes through: call `parseDto` / `safeParseDto` yourself.
- `DtoValidationFilter` answers HTTP only. Without a filter of yours, Nest's own handling of the transport applies (for a gateway or a microservice: `Internal server error`; GraphQL formats the error). Do not put `DtoValidationFilter` itself on a gateway (`@UseFilters(DtoValidationFilter)`): it rethrows there, and the client gets no reply at all. Send `details` in your transport's format with a filter of your own, for example on a gateway:

  ```ts
  // ws-validation.filter.ts
  import { type ArgumentsHost, Catch, type ExceptionFilter } from '@nestjs/common';
  import { DtoValidationError } from 'nest-zod-kit/core';
  import { DtoValidationHttpException } from 'nest-zod-kit/nest';

  @Catch(DtoValidationHttpException, DtoValidationError)
  export class WsValidationFilter implements ExceptionFilter {
    catch(exception: DtoValidationHttpException | DtoValidationError, host: ArgumentsHost): void {
      const client = host.switchToWs().getClient<{ emit(event: string, data: unknown): void }>();
      client.emit('exception', { status: 'error', error: { code: 'VALIDATION_FAILED', details: exception.details } });
    }
  }
  // @UseFilters(WsValidationFilter) on the gateway. A native `ws` client:
  // client.send(JSON.stringify({ event: 'exception', data: … })).
  ```

  For translated messages, call `translateDetails(details, locale, messages)` from `nest-zod-kit/core` with the locale you pick.

- `exceptionFactory` applies on HTTP and GraphQL only.
- **GraphQL field resolvers** (`@ResolveField`) run Nest's pipes but no interceptors unless you enable them: `GraphQLModule.forRoot({ …, fieldResolverEnhancers: ['interceptors'] })`. Without it, a DTO argument of a field resolver is still validated once by the module's pipe, but `exceptionFactory` is not applied to it, and another `ZodValidationPipe` (`@UsePipes(ZodValidationPipe)`, `useGlobalPipes(…)`) parses it a second time, so a field that transforms its value is transformed twice. Root queries and mutations are not affected.
- **Hybrid apps:** a microservice connected to an HTTP app does not get the app's global pipe by default, so `@Payload()` is **not validated**. Connect it with `app.connectMicroservice(options, { inheritAppConfig: true })`, or add `@UsePipes(ZodValidationPipe)` to its controllers. Such a pipe throws `DtoValidationHttpException` with its options' `status`; `exceptionFactory` is not applied there, and Nest's RPC filter answers it as `Internal server error` unless a filter of yours maps it. Keeping `@UsePipes(ZodValidationPipe)` when you also connect with `inheritAppConfig: true` is safe: in a request the module handles, it passes values through.

```ts
// hybrid-main.ts (ESM only: it uses top-level await)
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { type MicroserviceOptions, Transport } from '@nestjs/microservices';
import { AppModule } from './app.module.js';

const app = await NestFactory.create(AppModule);
app.connectMicroservice<MicroserviceOptions>(
  { transport: Transport.TCP, options: { port: 4000 } },
  { inheritAppConfig: true }, // without it, @Payload() reaches the handler unvalidated
);
await app.startAllMicroservices();
await app.listen(3000);
```
