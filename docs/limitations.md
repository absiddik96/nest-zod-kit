# Limitations

## Not supported, on purpose

| Feature                              | Instead                                  |
| ------------------------------------ | ---------------------------------------- |
| Async validators, validators with DI | lookups in the service, `fieldError()`   |
| Validation groups                    | one DTO per use, mapped helpers          |
| `plainToInstance`, methods on DTOs   | plain objects, behaviour in services     |
| `@Expose()` / `@Exclude()` groups    | separate request and response DTOs       |
| Coercion in request bodies           | `@QueryInt`, `@QueryBool`, `@QueryArray` |
| A second validation pipe alongside   | `NestZodModule` alone                    |

- **Async validators** ("is this email taken?"): validation checks the shape of input, synchronously. An async refinement (`refine(async …)`) throws zod's `$ZodAsyncError`. Do lookups in the service and throw [`fieldError()`](errors-and-messages.md#errors-found-in-services-fielderror).
- **Validation groups:** write one DTO per use (`CreateJobRequest`, `UpdateJobRequest`) with `PartialDto`, `PickDto`, `OmitDto` and `IntersectDto`.
- **Class instances:** parsed values are plain objects typed as the DTO.
- **Renaming keys, exposure groups:** map between your entities and response DTOs with explicit functions.
- **Coercion:** JSON already has numbers and booleans; only query strings need converting.
- **class-validator, class-transformer or another validation pipe** next to this one: one pipe keeps the error format and the rules consistent, and avoids parsing twice.

## Known limitations

### Two installed copies

Not supported: two copies of nest-zod-kit in one process throw at import. Keep one copy (see [Installation](installation.md#one-copy-of-zod)). Copies the check cannot tell apart (two esbuild CommonJS bundles, two webpack bundles) do not throw, and do not share DTOs and errors either.

### Responses

- An interceptor that maps the result to another shape (`SerializeInterceptor(UserDto)`, `ClassSerializerInterceptor`) runs outside the `@Returns` check, which sees what the handler returned. See [Mapping interceptors](responses.md#mapping-interceptors).
- An `async` method that returns a stream is reported as missing `@Returns`: TypeScript emits no return type for `async f(): Promise<StreamableFile>`. A stream of objects needs `@Returns(Dto)` anyway; for bytes, declare the method's return type as `StreamableFile` (or a web `Response`) and make it non-`async`. See [What passes through unchecked](responses.md#what-passes-through-unchecked).

### Transports

- Fail-closed applies to HTTP routes. Microservice, WebSocket and GraphQL arguments are validated only when typed with a `@Dto` class.
- `DtoValidationFilter` answers HTTP only: in gateways and microservices the validation error is rethrown, and a filter of yours formats it ([recipe](nest-integration.md#microservices-websockets-graphql)).
- A hybrid app's microservice does not get the global pipe unless connected with `{ inheritAppConfig: true }`. See [Microservices, WebSockets, GraphQL](nest-integration.md#microservices-websockets-graphql).

### Controllers

- Two controllers built from one class by mixins share one "params host", and so one set of argument metadata, as they do in Nest. A `MissingSchemaError` then names the controller bound last.
- `@nestjs/swagger` does not document the parameters of a mixin's copied methods. See [OpenAPI](openapi.md#known-limitations), which lists the documentation limits.

### Raw zod

- `.catch()` around an object swallows `UNKNOWN_FIELD`. See [How raw zod is adapted](raw-zod.md#how-raw-zod-is-adapted).
- Converting an original raw schema with `meta({ id })` and a DTO that uses it in one `z.toJSONSchema()` call throws `Duplicate schema id`. See [`meta({ id })`](raw-zod.md#schema-ids-and-zods-registry).

### Types

TypeScript catches most declaration mistakes: presence against the property type (a presence decorator on a property whose type does not allow it; the other way round, `@Str() a?: string | null` with no presence decorator compiles, and the field is required at runtime), `@Default` values (tuples position by position), `PickDto`/`OmitDto` keys, the `oneOf` key, the `@Check` parameter type and the first key of its `path`. Some gaps remain:

- `@Returns(Dto)` does not check the handler's return type against `Dto`. The response check does, at runtime (a mismatch is a 500).
- Pass the DTO class itself to `parseDto`, `safeParseDto` and `schemaOf`, not a thunk: `parseDto(() => Dto, body)` compiles (with an `any` result) and throws at runtime. Give DTO classes no type parameters: a generic class's `T` is `any` in the result.
- A `{ response }` schema is not type-checked against the property: it must accept what the handler returns.
- `PickDto` and `OmitDto` accept a method name, which is a key of the class but no field: they throw `no field` when called.
- Decorators work on public properties only: TypeScript does not let a decorator see a `protected` or `private` property's type.

Projects without `strictNullChecks` are supported (`@Nullable`, `@Default` compile). `@Nullable()` fits `unknown` and `any` properties. There, narrow a `safeParseDto` result with `result.success === false`: TypeScript does not narrow `!result.success` without `strictNullChecks`.

```ts
// no-strict-null-checks.ts
import { Dto, safeParseDto, Str } from 'nest-zod-kit/core';

@Dto('Ping')
class Ping {
  @Str({ max: 50 }) text!: string;
}

const result = safeParseDto(Ping, { text: '' });
if (result.success === false) console.log(result.details);
```

`@Field(z.string().optional()) key?: string` compiles and makes the key optional (a missing value is absent), but `null` and blank strings still fail with `REQUIRED`. Use `@Optional()` for presence, not zod's `.optional()`.

With `isolatedDeclarations`, a class cannot extend a call (`extends PartialDto(User)` is TS9021). Give the base an explicit type first:

```ts
// isolated-declarations.ts
import { Dto, type DtoClass, PartialDto, Str } from 'nest-zod-kit/core';

@Dto('User')
export class User {
  @Str({ max: 50 }) name!: string;
}

const UpdateUserBase: DtoClass<{ name?: string | null }> = PartialDto(User);

@Dto('UpdateUser')
export class UpdateUser extends UpdateUserBase {}
```
