# nest-zod-kit

Readable, class-validator-style decorators for NestJS 12 DTOs, with [zod 4](https://zod.dev) doing the validation underneath. You write `@Str({ max: 80 })` and `@Email()` on a class; the package builds one zod schema per DTO and wires it into a fail-closed global pipe. Unknown keys are rejected, untyped `@Body()` and `@Query()` arguments stop the app at startup, `@Returns(Dto)` strips the fields a response does not declare, the same schemas document the routes in OpenAPI, and errors are stable codes (`TOO_LONG`, `{ max: 80 }`), with optional English and Bangla messages.

```sh
npm install nest-zod-kit zod
```

`zod` is a peer dependency, so your app and the package share one copy. A Nest app already has the other peers (`@nestjs/common` and `@nestjs/core` 12.5 or newer, `reflect-metadata`, `rxjs`). `@nestjs/swagger` is optional. `nest-zod-kit/core` on its own, in a browser for example, needs only zod. [Installation](docs/installation.md) covers pnpm, yarn, bun, TypeScript settings and CommonJS apps.

<!-- The docs/ links are relative: npmjs.com turns them into absolute links only once package.json has a `repository` (the GitHub owner is still undecided). -->

## Quick start

```ts
// main.ts (ESM only: it uses top-level await)
import 'reflect-metadata';
import { Body, Controller, Module, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Dto, Email, Int, Str } from 'nest-zod-kit/core';
import { NestZodModule, Returns } from 'nest-zod-kit/nest';

@Dto('CreateUserRequest')
class CreateUserRequest {
  @Str({ min: 1, max: 80 }) name!: string;
  @Email() email!: string;
}

@Dto('UserResponse')
class UserResponse extends CreateUserRequest {
  @Int({ min: 1 }) id!: number;
}

@Controller('users')
class UsersController {
  @Post()
  @Returns(UserResponse, 201)
  create(@Body() body: CreateUserRequest) {
    return { ...body, id: 1, passwordHash: 'never sent' }; // @Returns strips passwordHash
  }
}

@Module({ imports: [NestZodModule.forRoot()], controllers: [UsersController] })
class AppModule {}

const app = await NestFactory.create(AppModule);
await app.listen(3000);
```

`POST /users` with `{"name":"  Ada Lovelace ","email":"ADA@Example.COM"}` answers `201`. The name is trimmed, the email lowercased, and `passwordHash` is gone:

```json
{ "name": "Ada Lovelace", "email": "ada@example.com", "id": 1 }
```

`{"email":"not-an-email","role":"admin"}` answers `422`:

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "details": [
      { "field": "name", "code": "REQUIRED" },
      { "field": "email", "code": "INVALID_EMAIL", "params": { "format": "email" } },
      { "field": "role", "code": "UNKNOWN_FIELD" }
    ]
  }
}
```

`tsconfig.json` needs `experimentalDecorators` and `emitDecoratorMetadata`, as in every Nest project. [`examples/basic-app`](examples/basic-app) is the same app split into files, with its own README. [Getting started](docs/getting-started.md) walks through a fuller API: a service, path params and `@Returns(null)`, with links to the module options.

## Key features

- **Decorators you can read.** DTOs look like class-validator DTOs, and every decorator builds zod. Each DTO gets one schema, built once at startup and cached.
- **Fail-closed validation.** Unknown keys are rejected at every level. A `@Body()`, `@Query()` or `@Param()` without a DTO type or a schema stops the app at startup, instead of reaching the handler unvalidated.
- **Response allowlist.** `@Returns(JobResponse)` checks the shape of what a handler returns and strips every key the DTO does not declare (`passwordHash`, `__v`, …).
- **OpenAPI from the same schemas.** With `@nestjs/swagger` installed, `createOpenApiDocument(app, config)` documents request bodies, queries, params, responses and the error body without `@ApiProperty()`.
- **Stable error codes.** Errors are `{ field, code, params }` that a client can translate. Server-side messages in English and Bangla (`bn`) are built in and optional.
- **Safe defaults.** String decorators trim their input (`@Str` and `@Matches` also NFC-normalize it), `max` is required on strings and arrays, a blank string is never a value, and deep or key-flooded input is rejected before it reaches your handler. Validation errors and logs never echo input values. (A body that is not valid JSON never reaches validation: it gets Nest's own 400, whose message, from `JSON.parse`, can quote the start of the body; see [Malformed bodies](docs/nest-integration.md#malformed-bodies).)
- **Browser-safe core.** `nest-zod-kit/core` has no Nest or Node.js imports: share DTOs with a frontend and put API errors on a form with `applyApiErrors`.
- **Test helpers.** `expectValid`, `expectInvalid` and `collectRouteViolations` work with any test runner.

## Entry points

| Import                 | What it has                                        |
| ---------------------- | -------------------------------------------------- |
| `nest-zod-kit/core`    | decorators, `parseDto`, error codes, messages      |
| `nest-zod-kit/nest`    | `NestZodModule`, `@Returns`, `fieldError`, OpenAPI |
| `nest-zod-kit/testing` | `expectValid`, `expectInvalid`, route checks       |

There is no root import (`nest-zod-kit`): a browser bundle that imports `nest-zod-kit/core` never pulls in Nest. `core` re-exports zod's `z`, so `import { z } from 'nest-zod-kit/core'` is the same zod your DTOs use.

## Requirements

| Package                          | Version               | Needed for          |
| -------------------------------- | --------------------- | ------------------- |
| Node.js                          | 22.12 or newer        | the server          |
| `zod`                            | `^4.6.6`              | everything          |
| `@nestjs/common`, `@nestjs/core` | `^12.5.0`             | `nest-zod-kit/nest` |
| `reflect-metadata`               | `^0.1.12 \|\| ^0.2.0` | `nest-zod-kit/nest` |
| `rxjs`                           | `^7.5.5`              | `nest-zod-kit/nest` |
| `@nestjs/swagger`                | `^12.0.0`             | OpenAPI (optional)  |

- **NestJS 12.5:** from 12.5 on, Nest reads route-argument metadata from the "params host" (the class a `Proxy` wraps, or a mixin copied a method from), and the package reads it from the same place, so such controllers are validated too. Streamed results (a `Readable`, an async generator) need 12.4 or newer.
- **rxjs 7.5.5** is the first version whose package `exports` declare its types. The package's own `.d.ts` files do not import rxjs (its code needs 7.2 or newer), but Nest's do: with an older rxjs, `node16`, `nodenext` and `bundler` resolution find no rxjs types in Nest's API.
- **TypeScript:** turn on `experimentalDecorators` and `emitDecoratorMetadata`. Do this in a frontend that imports DTO classes from `nest-zod-kit/core` too. TypeScript 5.5 or newer is recommended (zod 4 is tested on 5.5+); the published types type-check with `skipLibCheck: false` on TypeScript 5.4 to 7.0.
- **CommonJS apps:** the package is ESM only, and Node.js `require()`s it from 22.12 on (22.12 prints a harmless `ExperimentalWarning`). Use `"module": "nodenext"` with TypeScript 5.8 or newer, or `"module": "commonjs"` with `"moduleResolution": "node10"` on older versions. `node16` does not work. Details in [Installation](docs/installation.md#commonjs-apps).

## Documentation

- [Installation](docs/installation.md): package managers, TypeScript settings, CommonJS apps, one copy of zod.
- [Getting started](docs/getting-started.md): a small jobs API, step by step.
- [Decorators](docs/decorators.md): strings, numbers, dates, query strings, pages, `@Dto`, `@Check`.
- [Presence and mapped DTOs](docs/presence-and-mapped-dtos.md): missing, `null` and blank values, `@Default`, inheritance, `PartialDto` & co., DTO names.
- [Nested objects, arrays and unions](docs/nested-objects.md): `@Nested`, `@ArrayOf`, `oneOf`, the depth limit.
- [Raw zod](docs/raw-zod.md): custom decorators, `@Field`, extend callbacks, and why raw zod is an escape hatch.
- [Responses and `@Returns`](docs/responses.md): the response allowlist, streams, what a response refuses.
- [Errors and messages](docs/errors-and-messages.md): codes, your own codes, `fieldError`, server-side messages.
- [Nest integration](docs/nest-integration.md): module options, the startup check, the pipe, exception filters, microservices.
- [OpenAPI](docs/openapi.md): Swagger setup and its known limits.
- [Frontend](docs/frontend.md): `nest-zod-kit/core` in the browser and `applyApiErrors`.
- [Testing](docs/testing.md): the test helpers, Vitest and Jest setup.
- [Migrating from class-validator](docs/migrating-from-class-validator.md): a decorator table and the differences in behaviour.
- [Safety defaults](docs/safety-defaults.md) and [limitations](docs/limitations.md): what the package does for you, and what it does not do on purpose.

## Stability and versioning

The package follows [semantic versioning](https://semver.org).

- **The error response is public API:** the body `{ error: { code: 'VALIDATION_FAILED', message?, details: [{ field, code, params?, message? }] } }`, the built-in codes and their `params`, and the default status, 422.
- New codes, or new params on a code, come in a **minor** release. Treat an unknown code like `INVALID`.
- Renaming or removing a code or a param, or changing the body shape, is a **major** release.
- The wording of messages, log lines and exception messages is not API: it may change in any release.
- The decorators and the error contract are the stable API. What you write with zod itself (`@Field(z…)`, extend callbacks, `customField`) follows zod's releases within the `zod` peer range: see [Raw zod is an escape hatch](docs/raw-zod.md#raw-zod-is-an-escape-hatch).

**Before 1.0:** while the version is `0.x`, a minor release (`0.2.0` → `0.3.0`) may break things, error codes included. Read the release notes before you upgrade a minor. `CHANGELOG.md` is written by [Changesets](https://github.com/changesets/changesets) from the first release on and ships in the package.

## Contributing, security, license

- [CONTRIBUTING.md](CONTRIBUTING.md): setup, tests, the CI jobs and the release flow.
- [SECURITY.md](SECURITY.md): how to report a vulnerability privately.
- [MIT](LICENSE) license.
