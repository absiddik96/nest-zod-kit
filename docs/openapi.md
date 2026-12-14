# OpenAPI

When `@nestjs/swagger` 12 is installed, build the document with `createOpenApiDocument` and set up Swagger as usual. There are no `@ApiProperty()` decorators to write. Without it, validation works the same and nothing is documented.

```ts
// swagger-main.ts (ESM only: it uses top-level await)
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { createOpenApiDocument } from 'nest-zod-kit/nest';
import { AppModule } from './app.module.js';

const app = await NestFactory.create(AppModule);
SwaggerModule.setup('docs', app, createOpenApiDocument(app, new DocumentBuilder().setTitle('Jobs').build()));
await app.listen(3000);
```

`createOpenApiDocument(app, config, options?)` is `SwaggerModule.createDocument(app, config, options)`, finished for nest-zod-kit. Every component is written from the package's own schemas: the request and response sides of a DTO, the DTOs inside your own `@ApiResponse({ standardSchema })` envelopes, and recursive schemas. A wrong component is an error, not a silent empty object. The work is done on that one document: other apps and earlier documents never change it. It documents this app's own `status` and `exceptionFactory`, also while another app that shares a controller is alive. `config` is an `OpenApiConfig` and `options` an `OpenApiDocumentOptions` (both exported from `nest-zod-kit/nest`), with the keys of `@nestjs/swagger`'s own types: a typo (`deepScanRoute`) or a config that is no OpenAPI document (`{ title }`) is a type error. The app must import `NestZodModule.forRoot()`. `config.openapi` chooses the form: `'3.0.x'` (the default) or `'3.1.x'`, where schemas are JSON Schema 2020-12 (`type: ['string', 'null']`, `$ref` next to other keywords). `'3.2.0'` works too: the package writes its 3.0 forms and `@nestjs/swagger` 12 converts them.

Plain `SwaggerModule.createDocument` still works, but it lacks:

- the split: each DTO is one component under its `@Dto` name, and when the request and response sides differ the one converted last wins;
- most checks below: a `@Dto` class given as a `type` and two schemas under one name are not reported. It can still throw, without naming the route: for a raw `meta({ id })` equal to a `@Dto` name, an id OpenAPI does not allow, two classes with one `@Dto` name, or a type zod cannot represent (a raw `z.date()` in an envelope of your own);
- the 3.1 forms: the package's schemas are written in OpenAPI 3.0 form, and with `openapi: '3.1.0'` `@nestjs/swagger` converts only some of them (`nullable` becomes `type: ['string', 'null']`), so the document mixes both;
- envelopes: a zod schema you give `standardSchema` is converted by zod itself, so a DTO inside it is not the DTO's own response definition;
- an app's own options: with two apps alive in one process that share a controller, it documents the validation response (status, `exceptionFactory` description) of the app created last, or of the app `createOpenApiDocument` documented last.

- Request bodies, queries and params typed with a `@Dto` class are documented from the same zod schemas that validate them (zod 4 produces the JSON Schema), so the docs cannot drift from the rules. A whole `@Query()` or `@Param()` DTO is listed as one parameter per field.
- An argument given a zod `{ schema }` is documented as the request checks it: its objects are strict (`additionalProperties: false`), like a DTO's raw zod. A schema of another Standard Schema library is documented as written when its Standard JSON Schema (`~standard.jsonSchema`) can write OpenAPI 3.0, as arktype 3's can. Otherwise the body is an empty object: valibot 1.x has no Standard JSON Schema, and arktype 2.x writes JSON Schema drafts only. Describe such a body with `@ApiBody()`.
- `@Dto(name)` names the component. `@Dto(name, { description })` describes the DTO, and `@Doc()` adds a `description`, an `example` or `deprecated` to a field.
- `@Returns(Dto, status)` documents the response body and status (`@Returns(null)`: no body). Every validated route documents the validation error response too, with the module's `status` (component `ValidationFailedResponse`). Your own `@ApiResponse()` for a status always wins. Give it a zod schema with `standardSchema`: `@ApiOkResponse({ standardSchema: schemaOf(UserDto, 'response') })`, or an envelope `z.object({ data: schemaOf(UserDto, 'response') })`. The DTO inside is documented by its own response definition. A `@Dto` class given as a `type` is read by `@nestjs/swagger`, not by nest-zod-kit. This covers `@ApiResponse({ type })`, `@ApiQuery({ type })`, `@ApiParam({ type })`, a lazy `type: () => Dto`, `@ApiExtraModels(Dto)` and `extraModels`. `@nestjs/swagger` writes an empty object for it, which replaces the DTO's real component. `createOpenApiDocument` throws, naming the routes (`@ApiBody({ type })` on a route whose body is a `@Dto` is harmless: the package's `@Body` schema replaces it). A component counts as `@nestjs/swagger`'s model of a DTO when it is named after it (its `@Dto` name or its class name) and lists none of its fields, or only some of them (as the CLI plugin writes it). A class of yours with `@ApiProperty` fields that only shares its name with a DTO this document does not use (a `PaginationQuery` of your own, say) is left alone:

  ```text
  nest-zod-kit: GET /users: the OpenAPI component 'UserDto' is @nestjs/swagger's own model of the class UserDto (@Dto('UserDto')), which does not document its rules (it lists none of its fields, or only their names and types). A @Dto class given as a type (@ApiResponse({ type }), @ApiBody({ type }), @ApiQuery({ type }), @ApiParam({ type }), a lazy type: () => UserDto, @ApiExtraModels or extraModels) is read by @nestjs/swagger, not by nest-zod-kit: use @Returns(UserDto) for a response, or standardSchema: schemaOf(UserDto).
  ```

  (The routes are those whose schemas refer to `@nestjs/swagger`'s component. When none does, `no route (extraModels or @ApiExtraModels)` takes their place, also when a `@Returns` route uses the DTO under its own schema.)

- String fields of the built-in decorators show `minLength: 1`, since a blank value is never a valid string. A raw `@Field(z.string())` shows none, yet a blank value is `REQUIRED` there too.
- `@ObjectId` shows `format: objectId` and the pattern `^\s*[0-9a-fA-F]{24}\s*$` in requests: surrounding spaces and upper case are accepted, then trimmed and lowercased. A response shows it as a plain string (a response does not check the format, see Known limitations).
- A raw zod schema with `meta({ id })`, in a DTO field or an argument's `{ schema }`, is documented under that id, as the strict schema a request checks (see [Raw zod](raw-zod.md#schema-ids-and-zods-registry)).
- Types JSON cannot carry never break the document. In requests, `z.coerce.date()` and `z.coerce.bigint()` are documented as `{ type: string, format: date-time }` and `{ type: integer, format: int64 }`; `z.date()` and `z.bigint()`, `z.map`, `z.set`, `z.nan`, `z.symbol`, `z.custom`, `z.instanceof`, `z.undefined()` and the output of a `.transform()` are documented as `{}` (any value). A response documents what its `{ response }` schema says (a bigint field needs one: JSON cannot carry a bigint).
- In an OpenAPI 3.0 document (the default), every schema is written in 3.0.3 form: `z.literal(null)` is `{ type: object, nullable: true, enum: [null] }`, and `z.file()` is `{ type: string, format: binary }` (the 3.1-only `contentEncoding` and `contentMediaType` are left out). In a 3.1 document (`createOpenApiDocument` with `openapi: '3.1.0'`) they are JSON Schema 2020-12. A lone `allOf: [{ $ref }]` is written as the `$ref`.
- `required` lists what a request must send, as the server decides it: a field is required when leaving it out is an error. `@Nullable()` fields are required (`null` allowed). `@Optional()`, `@RequiredIf`, `@Default` fields, a raw `.default()`/`.optional()` and an extend callback that makes a field optional are not. In a response, every field the response schema always sends is required, `@Default` included.
- Nullable references and enums use the OpenAPI 3.0.3 form that allows `null` (also next to `type`, e.g. a nullable string with two patterns): a nullable nested DTO (or `oneOf`) is `anyOf: [{ $ref }, { type: object, nullable: true, enum: [null] }]`, and a nullable enum lists `null` in its `enum`.
- A whole `@Param()` DTO documents every field as a required path parameter (OpenAPI has no optional path parameter), an `@Optional()` field included. Parameter names follow path-to-regexp v8: `:id`, Unicode names (`:ид`), quoted names (`:"foo-bar"`, with `\"` escapes) and wildcards (`*path`). Each field must be a parameter of the route's path (`:id`, in the `RouterModule`, controller or method path; with several paths, any of them). Otherwise the app does not start:

  ```text
  nest-zod-kit: PUT /users/:id (UsersController.update): @Param() UserParams.slug: not a parameter of the route's path. A whole @Param() DTO holds path parameters only: add :slug to the path, or leave the field out (OmitDto/PickDto).
  ```

  The global prefix is set after the routes are bound, so a parameter in it (`app.setGlobalPrefix(':tenant')`) does not count. Read it with `@Param('tenant')`, not in a whole `@Param()` DTO.

- A whole `@Query()` or `@Param()` DTO may not hold an object or an array (`@Nested`, `@ArrayOf`, a raw `z.object` or `z.array`, a union of only those): the app does not start. Use `@QueryArray` for a list in a query. A union with a scalar (`z.union([z.string(), z.object(…)])`) and `z.json()` are allowed. With `@Param()` the message says `cannot travel in a path`; several fields are listed together:

  ```text
  nest-zod-kit: GET /jobs (JobsController.list): @Query() ListJobsQuery.filter: an object or an array cannot travel in a query string. Use @QueryArray for a list in a query, or move the field into the body.
  ```

- A whole `@Query()` or `@Param()` DTO may not hold a field that never accepts a string (`@Int`, `@Num`, `@Bool`, a raw `z.number()`, a numeric enum, `@Literal(1)` or `@Literal(true)`, a union of numbers and booleans, `@QueryArray(Int())`): every value in a query string or a path is a string. The app does not start:

  ```text
  nest-zod-kit: GET /jobs (JobsController.list): @Query() ListJobsQuery.page: every value in a query string is a string, which this field never accepts. Use @QueryInt or @QueryBool (or z.coerce) for a number or a boolean.
  ```

- With an `exceptionFactory`, the validation response is documented with the module's `status` and the description `Validation failed. The body (and the status, when it sets one) comes from the app's exceptionFactory.`, without a body schema. Document your own body with `@ApiResponse()` (it wins).
- `@ArrayOf` with `unique` shows `uniqueItems: true` (`uniqueBy` has no JSON Schema form). `@QueryBool` lists the strings it accepts as an `enum` (letter case aside: any case is accepted).

```ts
// company.dto.ts
import { Doc, Dto, Str } from 'nest-zod-kit/core';

@Dto('CreateCompanyRequest', { description: 'A company the user applies to.' })
export class CreateCompanyRequest {
  @Doc({ description: 'Company name as shown on the job post.', example: 'Acme Ltd' })
  @Str({ min: 1, max: 120 })
  name!: string;
}
```

## Component names

- A DTO keeps its plain name (`UserDto`) unless, in that one document, it is used both in a request and in a response and the two sides differ. Then the response is `UserDto` and the request side `UserDtoInput`. Differences come from a `@Default` (required in a response), `@QueryBool`, trimming, `{ response }` schemas, …. A request schema that refers to an `…Input` component is split too. A DTO used on one side only keeps its plain name. Names depend only on the document: the same app always gets the same names. Plain `SwaggerModule.createDocument` does not split (see above).
- When the name `UserDtoInput` is taken (another component of this document: a DTO named `UserDtoInput`, a raw `meta({ id: 'UserDtoInput' })`, or a class of `@nestjs/swagger`; a `@Dto('UserDtoInput')` that the document does not use takes nothing), the request side of `UserDto` is `UserDtoInput_2` (`_3`, … when that is taken as well).
- zod's unnamed recursive schemas (a getter or `z.lazy` without `meta({ id })`, `z.json()`) get a stable name from their content, `Recursive_<12 hex digits>`; identical ones (two `z.json()`) are one component. The content includes the unnamed schemas they refer to, so two schemas that differ only there get two names. Give them `meta({ id })` for a readable name.
- `ValidationFailedResponse` is the package's own component: `@Dto('ValidationFailedResponse')` throws `nest-zod-kit: @Dto('ValidationFailedResponse'): the package documents its own component under this name. Choose another.` A raw `meta({ id: 'ValidationFailedResponse' })`, in a request or a response, throws too: `nest-zod-kit: POST /a: the request schema of @Body() (index 0, typed Object) of A.create: meta({ id: 'ValidationFailedResponse' }) is the name of the package's own component (the validation error body). Choose another id.`
- A name collision is an error when the document is built: a raw `meta({ id })` equal to a `@Dto` name, two different schemas under one id or name (two raw schemas), a class of yours with `@ApiProperty` (or another library's schema) under a name the package writes, and a raw id OpenAPI does not allow:

  ```text
  nest-zod-kit: POST /b: the request schema of @Dto('B'): meta({ id: 'A' }) is also the name of @Dto('A') (class A). Two schemas cannot share one OpenAPI component name: rename one.
  nest-zod-kit: POST /a, POST /b: two different schemas are documented as the OpenAPI component 'X': one in the request schema of @Dto('A'), one in the request schema of @Dto('B'). Give one of them another name (@Dto(name) or meta({ id })).
  nest-zod-kit: POST /a: the request schema of @Dto('A'): 'Odd Name' is no valid OpenAPI component name (letters, digits, '.', '_' and '-' only). Rename its meta({ id }).
  ```

  `createOpenApiDocument` puts the routes that use the schema after `nest-zod-kit: `; plain `SwaggerModule.createDocument` throws the same messages without them.

- Two classes with one `@Dto` name outside production (a hot reload, or two DTOs named alike in different modules) make the document fail with:

  ```text
  nest-zod-kit: POST /x: the request schema of @Dto('X'): two classes use @Dto('X') (a hot reload, or two DTOs with one name). Restart the app, or rename one.
  ```

- A schema that still cannot be documented throws, naming the routes, the DTO and the field: `nest-zod-kit: POST /a: the request schema of @Dto('A') cannot be documented: <zod's reason> (field 'A.f')`.

## The `@nestjs/swagger` CLI plugin

The plugin (`"plugins": ["@nestjs/swagger"]` in `nest-cli.json`) works with `createOpenApiDocument`. It adds `@ApiResponse({ status: 200, type })` (201 for `@Post`, or the `@HttpCode` status) to each handler that has no success response decorator of its own, with the method's return type as `type`. On a `@Returns` route, its entry is replaced by the package's response (its description, from `introspectComments`, is kept) when it names the `@Returns` DTO (or an array of it), `Object` (what it writes for `any`, `unknown`, a `Record` or an interface, and `[Object]` for an array of them), or nothing at all, with no description (`void`, an object literal, a generator). On a `@Returns(null)` route such an entry is dropped. Only an entry at a status the plugin gives is replaced: the `@Returns` status, or the verb's default (200, 201 for `@Post`), since the plugin does not see the status `@Returns(Dto, status)` sets. An entry at another success status is your own, and one that names a `@Dto` class is reported (see above). When the return type names another class (`find(): Promise<UserEntity>` under `@Returns(UserDto)`), the plugin's entry counts as your own response and documents that class: declare the method's return type as the `@Returns` DTO, or write your own success `@ApiResponse`. On a route without `@Returns`, a `@Dto` class it names is reported like any other `type` (see above): add `@Returns`. DTOs need nothing from the plugin; options such as `introspectComments` do no harm, and `classValidatorShim` has nothing to read.

## Known limitations

- `@Default` values are not shown on fields whose schema transforms (`@QueryInt`, `@QueryBool`, `@QueryArray`, `@ArrayOf`, `@Nested`), a limit of zod's JSON Schema output. Validation still applies them.
- A response is documented from the DTO's response schema (`schemaOf(Dto, 'response')`), the one `@Returns` checks, so lengths, formats and patterns that only requests check are not shown in responses.
- String decorators trim before they check, but the documented constraints describe the trimmed value. The patterns of `@Email`, `@Uuid`, `@DateOnly`, `@DateTime`, every `@Format` with a pattern (`ipv4`, `ipv6`, …) and `@Matches` do not allow surrounding spaces, yet `' 192.168.0.1 '` is accepted by `@Format('ipv4')` and trimmed. Likewise a documented `maxLength` counts surrounding spaces the server trims first: `'   abc   '` passes `@Str({ max: 3 })`. The document is mostly stricter than the server, not always. The server trims and normalizes first (`' x'` fails `@Str({ min: 2 })` but passes the documented `minLength: 2`). A blank string becomes `null` or `REQUIRED`. Unique `@ObjectId`s are compared after normalizing. (`@ObjectId` is the exception: its request pattern allows the spaces, see above.) Two more cases are looser: `@Url` refuses a protocol outside its `protocols` (`http` and `https` by default), such as `ftp://x.io`, which `format: uri` allows, and `@QueryInt` documents `type: integer` but takes only strings, so the JSON number `3` in a body fails.
- A regex with the `i`, `m` or `s` flag (`@Matches(/^ab$/i)`) is not documented as a `pattern`, because JSON Schema patterns have no flags. Its other rules still are. A regex without the `u` flag is documented as written, but JSON Schema reads patterns with Unicode semantics: `/^.{2}$/` matches the emoji `'😀'` (two UTF-16 units) on the server, not in the document.
- A raw `z.tuple` is documented as zod's OpenAPI 3.0 output (`items: anyOf […]` with `minItems` and `maxItems`), looser than the runtime check.
- `@nestjs/swagger` does not document the parameters of a method a mixin copied onto a controller: it reads parameter types on the instance's own prototype chain. This happens with or without nest-zod-kit; validation is not affected. A controller wrapped in a `Proxy` is documented normally.
