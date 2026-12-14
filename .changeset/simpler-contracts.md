---
'nest-zod-kit': minor
---

Simpler contracts before 1.0 (changes since the preview builds):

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
