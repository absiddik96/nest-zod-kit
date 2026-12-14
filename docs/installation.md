# Installation

## Install

```sh
npm install nest-zod-kit zod
```

Naming `zod` works with every package manager. Left out, npm 7+, pnpm (`auto-install-peers`, on by default) and bun install it for you as a peer, but yarn does not:

```sh
pnpm add nest-zod-kit
bun add nest-zod-kit
yarn add nest-zod-kit zod
```

`@nestjs/swagger` is optional. When it is installed, routes are documented from the DTOs (see [OpenAPI](openapi.md)). Without it, validation works the same and nothing is documented. It counts as not installed whether the loader reports `ERR_MODULE_NOT_FOUND` (Node's `import()`) or `MODULE_NOT_FOUND` (Jest, webpack bundles). A missing dependency of `@nestjs/swagger` itself still fails at startup.

## Entry points

| Import                 | Runs in              |
| ---------------------- | -------------------- |
| `nest-zod-kit/core`    | Node.js and browsers |
| `nest-zod-kit/nest`    | Node.js, with NestJS |
| `nest-zod-kit/testing` | any test runner      |

- **`nest-zod-kit/core`**: the decorators, `schemaOf`, `parseDto` and `safeParseDto`, `ErrorCode`, the message functions, `applyApiErrors`, and zod's `z`. It imports no Nest package and no Node.js built-in, so a frontend can share DTO classes with the API (see [Frontend](frontend.md)).
- **`nest-zod-kit/nest`**: `NestZodModule`, `@Returns`, `fieldError`, `DtoValidationHttpException`, `DtoValidationFilter` and `validationFilter`, `ZodValidationPipe`, the error classes and the injection tokens.
- **`nest-zod-kit/testing`**: `expectValid`, `expectInvalid` and `collectRouteViolations` (see [Testing](testing.md)).

There is no root import (`import … from 'nest-zod-kit'`): pick the entry you need.

## Requirements

| Package                          | Version               |
| -------------------------------- | --------------------- |
| Node.js                          | 22.12 or newer        |
| `zod`                            | `^4.6.6`              |
| `@nestjs/common`, `@nestjs/core` | `^12.5.0`             |
| `reflect-metadata`               | `^0.1.12 \|\| ^0.2.0` |
| `rxjs`                           | `^7.5.5`              |
| `@nestjs/swagger` (optional)     | `^12.0.0`             |

All peers but zod are optional: `nest-zod-kit/core` and `nest-zod-kit/testing` (apart from `collectRouteViolations`, which takes a Nest app) do not load Nest.

Why the floors are where they are:

- **Node.js 22.12:** the first 22.x release that loads ES modules from `require()` without a flag, so CommonJS apps can use the package.
- **NestJS 12.5.0:** a handler may return a stream (a Node `Readable`, a web `ReadableStream` or another async iterable, or a web `Response`; `@Returns` checks the object chunks of all but the `Response`), and Nest streams them only from 12.4.0 on; older 12.x versions serialize them as JSON. From 12.5.0, Nest reads a handler's route-argument metadata from its "params host" (the controller, or the class a `Proxy` wraps or a mixin copied the method from). The package reads and writes that metadata in the same place, so such controllers are validated and fail closed like any other.
- **rxjs 7.5.5:** the first version whose package `exports` declare its type declarations. The package's own `.d.ts` files do not import rxjs, and its code needs only 7.2 (`map` and `throwError` from the package root). Nest's `.d.ts` files do import it: with an older rxjs, `node16`, `nodenext` and `bundler` resolution find no rxjs types in Nest's API (TS7016).
- **zod 4.6.6:** the oldest zod the test suite passes with.

## TypeScript settings

```json
{
  "compilerOptions": {
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true
  }
}
```

- Both flags are on in every Nest project. `emitDecoratorMetadata` is how the pipe learns that `@Body() body: CreateJobRequest` is a DTO; without it, the argument has no type and fails the startup check.
- Turn them on in a frontend that imports DTO classes too, and use a bundler that honours them (see [Frontend](frontend.md)).
- With `strict`, declare fields with `!` (`name!: string`): the class is never instantiated, the pipe hands your handler a plain object.
- TypeScript 5.5 or newer is recommended, because zod 4 is tested on 5.5+. The published `.d.ts` files type-check with `skipLibCheck: false`, `strict` and `exactOptionalPropertyTypes` on TypeScript 5.4, 5.5, 5.9, 6.0 and 7.0 (on 5.4 and 5.5, with an `@types/node` older than 26: version 26's own `.d.ts` files do not type-check there). The package itself is built with TypeScript 6.0.
- In a test runner, the files under test need the same flags (see [Testing](testing.md#test-runner-setup)).

## One copy of zod

zod is a peer dependency, so your app and this package share one zod. Two copies of zod do not recognize each other's schemas. After an upgrade, check with `npm ls zod` or `pnpm why zod`, and the same for `nest-zod-kit`.

Two copies of nest-zod-kit in one process (from a linked package, or two bundles that each include it) are not supported. The second one to load throws at import, naming both:

```text
nest-zod-kit: two copies of nest-zod-kit are loaded (<url A> and <url B>). Install one copy (npm dedupe / pnpm dedupe), and check that no two bundles each include it.
```

- The same file loaded again with another query or hash (a cache-busting loader, HMR) is the same copy.
- The check compares the URLs of the two copies' files. It cannot see two copies that have the same URL, or none: two CommonJS bundles from esbuild (which leaves `import.meta.url` empty), two webpack bundles (which write the URL in as a constant), or a test runner that inlines the package (Vitest's `server.deps.inline`) while a dependency loads it natively. Such copies do not throw, but they do not recognize each other's DTOs and errors (`instanceof DtoValidationError` is `false` across them).
- pnpm can install the package twice, under two directories, when two workspace packages see different optional peers (one has `@nestjs/swagger`, one does not). Give them the same peers.

## CommonJS apps

The package is ESM only. A CommonJS app can still use it: Node.js loads ES modules from `require()` without a flag from 22.12 on. Node 22.12 prints an `ExperimentalWarning` for it, which is harmless.

What TypeScript needs depends on its version:

| TypeScript | `module` and `moduleResolution`                    |
| ---------- | -------------------------------------------------- |
| before 5.8 | `commonjs` + `node10`                              |
| 5.8 to 6.x | `nodenext` (recommended), or `commonjs` + `node10` |
| 7          | `nodenext`                                         |

- **`nodenext`** compiles `require()` of an ES module from TypeScript 5.8 on. It is the recommended setting, and the only one on TypeScript 7.
- **`node10`** (also written `node`) finds `nest-zod-kit/core`, `/nest` and `/testing` through the package's `typesVersions`. Use it with TypeScript before 5.8. TypeScript 6 deprecates `node10`: add `"ignoreDeprecations": "6.0"` there (TypeScript 5 rejects that value, so leave it out before 6). TypeScript 7 removed `node10`.
- **`node16` does not work** for CommonJS: it refuses to `require()` an ES module.

```json
{
  "compilerOptions": {
    "module": "commonjs",
    "moduleResolution": "node10",
    "ignoreDeprecations": "6.0",
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true
  }
}
```

The top-level `await` of the examples in these docs (`const app = await NestFactory.create(AppModule)`) works only in ES modules. In a CommonJS `main.ts`, wrap it in an `async function bootstrap()`, as the Nest CLI template does.

Jest needs its ESM mode for the package: see [Testing](testing.md#jest).
