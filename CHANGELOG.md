# nest-zod-kit

## 0.1.0

### Minor Changes

- 96cf93b: Initial release.
- 96cf93b: Simpler contracts before 1.0 (changes since the preview builds):
  
  - OpenAPI: build the document with `createOpenApiDocument(app, config, options?)` from `nest-zod-kit/nest` instead of `SwaggerModule.createDocument`. It splits `X` / `XInput` per document, writes envelopes' DTOs from their own schemas, supports OpenAPI 3.1, and throws for a `@Dto` class that `@nestjs/swagger` would document as an empty object. `@ApiExtraModels(Dto)` no longer stops the app (the document reports it), and `@ApiResponse({ type: Dto })` / `@ApiBody({ type: Dto })` are no longer rewritten: use `@Returns` or `standardSchema: schemaOf(Dto, 'response')`.
  - Whole `@Query()` / `@Param()` DTOs refuse `@Int` / `@Num` / `@Bool` fields: use `@QueryInt` / `@QueryBool`.
  - Responses: a field whose value changes type on the way in (a type-changing extend callback, a raw transform, pipe, preprocess, codec, default, `catch` or `z.lazy`, a bigint) needs `{ response: z.… }`; raw zod is otherwise used as written in a response, its checks included. Codecs are no longer re-encoded.
  - Depth: one limit per parse, the module option `maxDepth` (default 32, 1–256), overridden by `@Dto(name, { maxDepth })` on the DTO being parsed. `maxDepth` on `@Nested` / `@ArrayOf` is removed. `schemaOf(Dto).safeParse` has no depth limit: use `safeParseDto`.
  - Two copies of nest-zod-kit in one process throw at import. `isDtoValidationError` is removed: use `instanceof DtoValidationError`.
  - A field's `error` never replaces a `@Check`'s code. `toIssueDetails` loses its `dto` option.
  - `exceptionFactory` is applied by the module's interceptor (HTTP and GraphQL), also to errors thrown inside streamed bodies; the pipe never applies it. A `ZodValidationPipe` other than the module's passes values through in requests the module handles.
  - `fieldError().getStatus()` is the status of the app handling the current request, else 422.
  - `DtoValidationFilter` answers HTTP only and rethrows elsewhere; the built-in WebSocket `exception` event and the Socket.IO `Accept-Language` lookup are removed (see the filter recipe in the docs). **Migration:** remove `@UseFilters(DtoValidationFilter)` from gateways (there the client now gets no reply at all) and use a filter of your own, as in the recipe.
  - Decorator options are validated when the class is decorated, so a declaration that was accepted before can now stop the app: a field named after an `Object.prototype` member; `@QueryBool` `truthy` / `falsy` lists that are empty, padded or overlap; `@Url` `protocols` that are empty or not scheme names (and `@Url` accepts absolute URLs only); an unknown `@Uuid` `version`; an unknown `normalize` value; bounds that are not numbers; a `@Matches` pattern that is not a `RegExp`; `unique` together with `uniqueBy`.
  - A value that matches no option of a plain union is `INVALID_TYPE` with `params: { expected: 'union' }`; when exactly one option has the value's type, that option's own codes are reported instead.
  - Routes declared `: StreamableFile` / `: Response` are checked per request like non-JSON routes. On streams, `@Returns(Dto)` and `@Returns([Dto])` mean the same; the checked stream keeps the kind of the original. `MissingReturnsError.contentType` is renamed `declared`.
  - `@Returns`, `schemaOf`, `parseDto` and the mapped helpers accept classes with a protected or private constructor.
  - Field paths write odd client keys in brackets: an empty key is `[""]` (was `''`), a dotted key `["b.c"]` (was `b.c`). `resolveLocale` ignores tags with an invalid `q` and honours `q=0` with `*`; regional locales fall back to their language (`bn-BD` → `bn`). English messages use the singular for a count of 1.
  - In production, one code given two different messages throws; outside production the later one replaces it with a warning.

### Patch Changes

- 96cf93b: Fixes found by the last review before 1.0:
  
  - GraphQL: an app that imports `NestZodModule` and `@nestjs/graphql` no longer crashes at startup when `@nestjs/swagger` is installed.
  - `exceptionFactory` now also applies to a validation error thrown by a streamed body (async generator, `Readable`, `ReadableStream`) when an interceptor of yours wraps it (`{ data }` envelope) or pipes it (`csv-stringify`); the factory runs once.
  - Overriding `NEST_ZOD_OPTIONS` with partial options now stops the app with a clear error, instead of answering invalid input with the route's success status.
  - Routes exempt from `@Returns` (`text/csv`, `: StreamableFile`, `: Response`): a `Date` / `ArrayBuffer` / `DataView` / boxed value with keys of its own, any value or array with its own `toJSON`, and a hand-made async iterable that claims `readableObjectMode: false` are now reported like other values that carry fields.
  - Messages: your own `catalog` template for a count code (`TOO_LONG`, `TOO_FEW`, …) now also covers a count of 1. Before, the built-in English `.one` variant won.
  - Messages: locale keys of `locales`, `catalog` and `attributes` match case-insensitively (`locales: ['BN']` finds the `bn` templates).
  - Messages: an `Accept-Language` q-value with a second `=` (`q=0.5=3`) is ignored, as RFC 9110 requires.
  - Messages: translating never throws on a `defaultLocale` that is not a string, or on params that cannot be read. `NestZodModule.forRoot` reports bad `messages.locales` / `messages.defaultLocale` at startup.
  - Messages: a count given as `1n` or `'1'` picks the singular wording.
  - Performance: field paths and echoed keys skip grapheme segmentation for short keys with nothing to escape (up to ~20× faster issue mapping for issue-heavy bodies). Output is unchanged.
  - Testing: `expectValid` / `expectInvalid` accept DTO classes with a protected or private constructor.
  - OpenAPI: `createOpenApiDocument` documents the app's own `status` / `exceptionFactory`, also while another app shares a controller.
  - OpenAPI: the `@nestjs/swagger` CLI plugin's automatic `@ApiResponse({ type })` no longer breaks typed `@Returns` routes: its entry for the `@Returns` DTO, or `type: Object` for a handler typed `any`, `unknown`, a `Record` or an interface, is replaced by the package's response, and a `@Returns(null)` route no longer lists the plugin's empty 200 or 201 next to its 204. Only the plugin's own entry, at the `@Returns` status or the verb's default, is replaced: your own `@ApiResponse({ type: Dto })` at another success status (a 201 next to a 200, a 206) is reported, naming the route.
  - OpenAPI: a class of your own named like a DTO the document does not use (a `PaginationQuery` with `@ApiProperty` fields) is no longer reported, and component names no longer depend on unused `@Dto` names.
  - `@Body({ schema: schemaOf(Dto) })` behaves as the DTO, whatever the argument is typed with: it keeps the DTO's field codes and `maxDepth`, and is documented as the DTO, without a false name clash.
  - Whole `@Query()` / `@Param()` DTOs also refuse numeric enums and literals, `@Literal(true)`, number|boolean unions and `@QueryArray(Int())` at startup.
  - OpenAPI: a raw `meta({ id: 'ValidationFailedResponse' })` is refused on the request side too (it was renamed `ValidationFailedResponseInput`).
  - OpenAPI 3.0: a lone `allOf: [{ $ref }]` is written as the `$ref`, and the output bytes no longer depend on the order of the controllers.
  - `createOpenApiDocument`'s options and config are typed (`OpenApiDocumentOptions`, `OpenApiConfig`, exported from `nest-zod-kit/nest`).
  - Responses: an explicit `{ response }` schema is checked like a DTO's own response fields. One that sends anything at any depth (`z.any`, `z.unknown`, a `z.record` with open keys, loose / passthrough / catchall objects, `z.custom`, `z.instanceof`) or holds a DTO's request schema (`schemaOf(Dto)`, use `schemaOf(Dto, 'response')`) stops the app at startup. A DTO's response schema inside raw zod needs no `{ response }`.
  - `schemaOf(Dto)` inside raw zod (`z.array(schemaOf(Dto))`, `z.record(…, schemaOf(Dto))`, `@ArrayOf(schemaOf(Dto), …)`) keeps the DTO's field `error` codes and `@RequiredIf`, and an enclosing field's `error` no longer replaces the DTO's own codes.
  - Decorators: a field named `__proto__` throws like the other `Object.prototype` names; `@Url` needs a host (`https:///evil.com` is `INVALID_URL`); `uniqueBy` on scalar items throws at startup; length and size checks apply only to values of their own kind; a `@Default` on a field that ends in `.transform()` is checked again (rules first, then the transform).
  - Extend callbacks: "keeps the type" now compares the final output, the kind, literal and enum values and the children, so `.array()` or another literal needs `{ response }`, and `.pipe()` to the same type or `.exclude()` does not.
  - Depth: a stack overflow on input built from getters, `Map`s or `Set`s is one `TOO_DEEP`, not a thrown `RangeError`; an `invalid_type` issue on hostile input (a `constructor.name` trap) no longer gives a 500.
  - A blank value in a union of literals is `REQUIRED`, also inside raw zod and with `toIssueDetails(issues, { input })`.
  - A project `@Dto('PaginationQuery')` declared after the built-in one was used throws, asking to declare it first.
  - Two-copy guard: the same file loaded again with another query or hash (a cache-busting loader) is the same copy.
  - OpenAPI: `createOpenApiDocument` with a config that has no `openapi` key (from JavaScript) builds a 3.0 document, instead of throwing a `TypeError`.
  - OpenAPI: the report of `@nestjs/swagger`'s own model of a `@Dto` class no longer says the model "documents none of its fields" when the CLI plugin listed them.
  - `exceptionFactory` also applies to the error of a stream returned by a route without `@Returns` that an interceptor of yours wraps or pipes, and to a `text/csv` route's stream under `onMissingReturns: 'ignore'`. The factory runs once.
  - `@Body({ schema: schemaOf(A) }) body: B`, with B another `@Dto`, is parsed as A: A's `maxDepth`, and A's name in the error.
  - `@Default` on a field whose transform starts from an enum or a literal builds again (`@Default(false)` on `@Enum(['yes', 'no'], { response: z.boolean() }, (e) => e.transform((v) => v === 'yes'))`). A default the field rejects only for its type, or for not being one of the options, is taken as the transform's result and checked against `{ response }` when there is one. A default that breaks one of the field's rules is still refused.
  - A `@Default` of the type a transform takes is stored transformed (`'ab'` becomes `'AB'` with an uppercase transform). A transform that throws on the default stops the build with an error that names the field.
  - Responses: an explicit `{ response }` is checked only on what it sends. The input side of a pipe or transform may be open-ended (`z.unknown().pipe(z.string())` is accepted; `z.string().pipe(z.unknown())` is refused). A `z.record` / `z.partialRecord` whose keys are a closed set (`z.enum`, `z.literal`, a union of them) is accepted.
  - `@Doc` on `@Field(schemaOf(Dto))` keeps that DTO's field `error` codes and its `@RequiredIf`.
