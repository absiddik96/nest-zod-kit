# Testing

## DTO tests

`nest-zod-kit/testing` works with any test runner: the helpers throw an `Error` with every issue listed.

```ts
// jobs.dto.test.ts
import { expect, it } from 'vitest';
import { expectInvalid, expectValid } from 'nest-zod-kit/testing';
import { CreateJobRequest } from './jobs.dto.js';

const job = { company: ' Acme ', title: 'Engineer', contactEmail: 'A@B.COM', tags: [] };

it('accepts a minimal job', () => {
  const parsed = expectValid(CreateJobRequest, job);
  expect(parsed.company).toBe('Acme');
  expect(parsed.contactEmail).toBe('a@b.com');
  expect(parsed.status).toBe('applied');
});

it('rejects a long company name', () => {
  expectInvalid(CreateJobRequest, { ...job, company: 'x'.repeat(121) }, [{ field: 'company', code: 'TOO_LONG' }]);
});
```

- `expectValid(Dto, input)` returns the parsed value, or throws an error listing every issue. Both helpers take any DTO class, including one with a `protected` or `private` constructor.
- `expectInvalid(Dto, input, expected)` throws when the input is valid (also with `expected = []`, so `expectInvalid(Dto, input, [])` asserts "invalid, whatever the details"), and unless every `expected` entry is among the reported details. An entry matches on the keys it gives (a key set to `undefined` counts as not given): `{ field, code }` ignores `params`, and `params`, when given, is compared as a whole (`Date`s by time, `Map`s and `Set`s by entries). It returns all the details.
- The details are not translated, so an entry cannot give `message`: `expectInvalid` throws if one does. Check messages with `translateDetails(details, locale, messages)`.
- A failure message lists the missing entries and every reported detail, as `field CODE {params}` (`(root)` for a root detail). Values JSON cannot hold are still printed: a bigint as `"5n"`, a `Map` as its entries, a `Set` as its values, a cycle as `"[Circular]"`.
- Both report every issue (`errors: 'all'`) unless you pass `{ errors: 'first' }` as the last argument.

## Route checks

`collectRouteViolations(app)` lists the body, query and param arguments without a schema and the routes without `@Returns`, as far as the module options report them: a test that fails before production does. It takes a Nest app or a `TestingModule`, and throws if the app does not import `NestZodModule`. With `NestFactory.create()`, Nest's default `abortOnError` exits the process when the app fails to start, before `collectRouteViolations` can throw: create it with `NestFactory.create(AppModule, { abortOnError: false })`, or use `Test.createTestingModule()` as below.

A route that declares a body other than JSON (a non-JSON `@Header('Content-Type', …)`, or a `: StreamableFile` / `: Response` return type) is not listed by `collectRouteViolations`: it is checked per request (when it returns a value with fields: a `MissingReturnsError` under `onMissingReturns: 'throw'`; under the default `'warn'`, the value is sent and a warning is logged).

```ts
// routes.test.ts
import { Test } from '@nestjs/testing';
import { collectRouteViolations } from 'nest-zod-kit/testing';
import { expect, it } from 'vitest';
import { AppModule } from './app.module.js';

it('every route is validated and has @Returns', async () => {
  const app = await Test.createTestingModule({ imports: [AppModule] }).compile();
  expect(collectRouteViolations(app)).toEqual([]);
  await app.close();
});
```

With the default options, a missing schema already fails `compile()`; missing `@Returns` are only warnings, and this test turns them into a failure.

Each entry has a `kind`: `'missing-schema'`, `'missing-returns'` or `'unvalidated-dto'`. The last is an argument of one of Nest's pass-through decorators (`@Cookies()`, `@Headers()`, …) typed with a `@Dto` class: Nest hands it over unvalidated, so the DTO type is a promise nothing keeps. It is always a warning at startup, never fatal, but this test fails on it too; its `arg` names the argument, for example `@Cookies() (index 0, typed CookieDto)`. See [What the pipe validates](nest-integration.md#what-the-pipe-validates).

## Test runner setup

The package is ESM only, and Nest's dependency injection needs decorator metadata (`design:paramtypes`) in the compiled test files.

### Vitest

Vitest needs nothing extra when the `tsconfig.json` that covers the test files has `experimentalDecorators` and `emitDecoratorMetadata`. Otherwise, or when its transformer ignores them, compile with SWC through `unplugin-swc` (`npm install -D unplugin-swc @swc/core`):

```ts
// vitest.config.ts
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    swc.vite({
      jsc: {
        parser: { syntax: 'typescript', decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
      },
    }),
  ],
});
```

### Jest

Jest loads ES modules only in its native ESM mode: run it with `node --experimental-vm-modules`, and compile TypeScript with `@swc/jest` with legacy decorators and decorator metadata on. For example, in `package.json`:

```json
{
  "scripts": {
    "test": "node --experimental-vm-modules node_modules/jest/bin/jest.js"
  },
  "jest": {
    "extensionsToTreatAsEsm": [".ts"],
    "moduleNameMapper": { "^(\\.{1,2}/.*)\\.js$": "$1" },
    "transform": {
      "^.+\\.ts$": [
        "@swc/jest",
        {
          "jsc": {
            "parser": { "syntax": "typescript", "decorators": true },
            "transform": { "legacyDecorator": true, "decoratorMetadata": true }
          }
        }
      ]
    }
  }
}
```

In ESM mode the `jest` object (`jest.fn()`, `jest.mock()`) is not a global: import it from `@jest/globals`.
