# Migrating from class-validator

## Decorators

| class-validator / class-transformer     | nest-zod-kit                            |
| --------------------------------------- | --------------------------------------- |
| `@IsString()` + `@MaxLength(120)`       | `@Str({ max: 120 })`                    |
| `@IsString()` + `@Length(1, 120)`       | `@Str({ min: 1, max: 120 })`            |
| `@IsOptional()`                         | `@Optional()`, typed `key?: T \| null`  |
| `@IsEmail()`                            | `@Email()`                              |
| `@IsUrl()`                              | `@Url()`                                |
| `@IsInt()` + `@Min(0)` + `@Max(100)`    | `@Int({ min: 0, max: 100 })`            |
| `@IsNumber()`                           | `@Num()`                                |
| `@IsBoolean()`                          | `@Bool()`; `@QueryBool()` in queries    |
| `@IsIn([...])` / `@IsEnum(E)`           | `@Enum([...])` / `@Enum(E)`             |
| `@IsMongoId()`                          | `@ObjectId()`                           |
| `@IsUUID()`                             | `@Uuid()`                               |
| `@Matches(re)`                          | `@Matches(re, { max })`                 |
| `@IsDateString()`                       | `@DateTime()` or `@DateOnly()`          |
| `@ValidateNested()` + `@Type(() => X)`  | `@Nested(() => X)`                      |
| `@ValidateNested({ each: true })`       | `@ArrayOf(() => X, { max })`            |
| `@ArrayMaxSize(n)`                      | `@ArrayOf(item, { max: n })`            |
| `@Type(() => Number)` on a query param  | `@QueryInt()`, `@QueryArray(…)`         |
| `@Transform(...)`                       | see below                               |
| `@Expose()` / `@Exclude()` on responses | `@Returns(ResponseDto)`                 |
| `ValidationPipe({ whitelist })`         | `NestZodModule.forRoot()`               |
| `PartialType`, `PickType`, `OmitType`   | `PartialDto`, `PickDto`, `OmitDto`      |
| `IntersectionType`                      | `IntersectDto`                          |
| a custom `@ValidatorConstraint`         | `customField(z…)` or an extend callback |

- **`@Transform(...)`** is not needed for trimming, lowercasing or Unicode normalization: the decorators do it. For anything else, use an [extend callback](raw-zod.md#extend-callbacks) or a [custom decorator](raw-zod.md#custom-decorators).
- **`@Expose()` / `@Exclude()`**: `@Returns(ResponseDto)` strips every key the DTO does not declare. Use separate request and response DTOs.
- **`ValidationPipe`**: remove it. `NestZodModule.forRoot()` registers the only validation pipe, and unknown keys are always rejected. Do not run both (see [One module, one pipe](nest-integration.md#one-module-one-pipe)).
- **`ClassSerializerInterceptor`** and other interceptors that map entities to DTOs run outside the `@Returns` check: return the response shape from the handler instead (see [Mapping interceptors](responses.md#mapping-interceptors)).

## Differences to watch for

- **Blank and `null` are "missing".** `""` and `"   "` are never a value: a required field reports `REQUIRED`, an `@Optional()` one becomes `null`. `@IsOptional()` let `""` reach `@IsString()`; here it does not.
- **No coercion in bodies.** `"12"` is not a number and `"true"` is not a boolean, whatever `enableImplicitConversion` did before. Only the `Query*` decorators convert.
- **`max` is required** on `@Str`, `@Matches`, `@ArrayOf` and `@QueryArray`.
- **Plain objects, not instances.** Handlers get plain objects typed as the DTO. Methods and getters on DTO classes do not exist at runtime, and `instanceof CreateJobRequest` is `false`.
- **`@Url` and `@DateTime` are stricter.** `@Url` needs an absolute `http` or `https` URL (`localhost` is fine), where `@IsUrl()` accepted `example.com`. `@DateTime` needs `Z` or an offset and a real date, where `@IsDateString()` accepted local times and February 30. Use `@Matches` or an extend callback for anything looser.
- **Strings are trimmed** before any rule runs: `@Str` and `@Matches` also NFC-normalize, `@Email` lowercases, and `@Email`, `@Url`, `@Format` and `@Uuid` only trim. `@Enum` and `@Literal` match exactly (`' a'` is not `'a'`).
- **Errors are codes**, not English sentences: `{ field, code, params }`. Turn on [`messages`](errors-and-messages.md#server-side-messages) for text.
- **Unknown keys fail the request** (`UNKNOWN_FIELD`) instead of being silently removed.
- **Untyped arguments fail at startup.** A `@Body()` typed with an interface used to pass through unvalidated; here the app refuses to start (see [What the pipe validates](nest-integration.md#what-the-pipe-validates)).
- **Validation is synchronous.** There are no async or injectable validators: do lookups in the service and throw [`fieldError()`](errors-and-messages.md#errors-found-in-services-fielderror).
- **No validation groups.** Write one DTO per use, with the [mapped helpers](presence-and-mapped-dtos.md#mapped-dtos).
