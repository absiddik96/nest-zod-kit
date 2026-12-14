# Contributing

Thanks for helping. Bug reports with a minimal DTO and input are the most useful contribution of all.

## Setup

You need:

- **Node.js 22.18 or newer** for development: the dev tools need it (tsdown 0.23 needs 22.18+, ESLint 10 needs 22.13+). Apps that _use_ the package need only 22.12+ (package.json `engines`); CI checks that floor separately, with the packed tarball.
- **pnpm**, the exact version in package.json `packageManager`. Either:
  - Corepack: `corepack enable`. Node.js 22 and 24 ship Corepack; from Node.js 25 on it is no longer bundled, so run `npm install --global corepack` first.
  - npm: `npm install --global pnpm@<version>`, with the version from `packageManager` (for example `pnpm@12.3.4`).

```sh
pnpm install
pnpm run lint            # ESLint (type-aware)
pnpm run typecheck       # tsc
pnpm run test            # Vitest
pnpm run build           # tsdown → dist/
pnpm run check:package   # publint + are-the-types-wrong, after build
pnpm run smoke           # installs the packed package into consumer projects, after build (see below)
```

Tests run in the `Asia/Dhaka` time zone (UTC+6, no daylight saving), whatever your machine says; `vitest.config.ts` sets it. `TEST_TZ` picks another zone; CI also runs the suite in `Pacific/Pago_Pago` (UTC−11, no daylight saving), on the other side of UTC, so code that reads the local date where it should read the UTC date fails in one of the two. Run that leg locally with:

```sh
TEST_TZ=Pacific/Pago_Pago pnpm test
```

An unknown zone name fails the run instead of silently using UTC. Prefer test values that do not depend on the zone (UTC timestamps, `Date.UTC`).

## What CI runs

| Job                        | Node.js                           | What                                                                                                                                                                                                                                                                 |
| -------------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Check                      | 22.18.0, 22, 24, 26               | format, lint, typecheck, type-coverage, tests with coverage, the tests again in random order, build, publint + attw                                                                                                                                                  |
| Tests in Pacific/Pago_Pago | 24                                | the tests with `TEST_TZ=Pacific/Pago_Pago` (UTC−11) instead of the default `Asia/Dhaka` (UTC+6)                                                                                                                                                                      |
| Lowest supported peers     | 24                                | typecheck and tests with every peer at the lowest version `peerDependencies` allows (zod 4.6.6, NestJS 12.5.0, @nestjs/swagger 12.0.0, reflect-metadata 0.1.12, rxjs 7.5.5), and the OpenAPI documents of test/nest compared between the latest and the lowest peers |
| Property-based tests       | 24                                | test/properties with `PBT_RUNS=2000`, once with a fixed seed and once with a new seed per run (see below)                                                                                                                                                            |
| Docs code blocks           | 24                                | build and pack, then type-check and run every ` ```ts ` block of README.md and docs/ against the tarball (see below)                                                                                                                                                 |
| Package smoke              | 22.12.0 (`engines` floor), 24, 26 | build and pack, then install the tarball with npm into consumer projects and run them (see below)                                                                                                                                                                    |
| Package smoke (TypeScript) | 24                                | the same smoke cases with TypeScript 5.4, 5.5, 5.9 and 7 in the consumer (`--pin typescript@…`) instead of examples/basic-app's 6.0                                                                                                                                  |
| Canary (weekly)            | 26                                | the same checks against the newest zod, NestJS and other peers instead of the lockfile versions (see below)                                                                                                                                                          |

### Tests in random order

CI runs the suite a second time with `--sequence.shuffle`, so tests must not depend on each other: declare `@Dto` classes at module or `describe` scope with names that are unique across the suite, and share no mutable state between tests. The step name shows the seed; reproduce a failure with:

```sh
pnpm exec vitest run --sequence.shuffle --sequence.seed=<seed>
```

### Lowest peers

To run the suite against the lowest peers locally, use a scratch copy of the repository (the script rewrites package.json):

```sh
node scripts/min-peers.mjs && pnpm install --no-frozen-lockfile && pnpm test
```

The versions come from `peerDependencies`, so the job follows when a range changes. When code needs a newer peer than the range allows, raise the range; do not skip the test.

Why the floors are where they are:

- **NestJS 12.5.0** (`@nestjs/common`, `@nestjs/core`): `@Returns` passes streams through (a `Readable`, an async iterable, a `Response`), and Nest streams them only from 12.4.0 on; older 12.x versions serialize them as JSON. From 12.5.0 Nest reads route-argument metadata from the "params host" (`getParamsHost`), which the binder mirrors so that Proxy-decorated and mixin controllers stay fail-closed; 12.4.x reads it from `instance.constructor` instead.
- **rxjs 7.5.5**: the first version whose package `exports` include its type declarations. Our own `.d.ts` files do not import rxjs, and the code needs only 7.2 (`map` and `throwError` from the package root), but Nest's `.d.ts` files import it: with 7.5.4, `node16`, `nodenext` and `bundler` resolution find no rxjs types in Nest's API (TS7016).

The same job records every OpenAPI document test/nest builds, once at the lockfile versions and once at the floors (`OPENAPI_DUMP=<file>` loads scripts/openapi-dump.setup.mjs), and `node scripts/compare-openapi-dumps.mjs <latest> <floors>` fails on any difference, printing the first differing path of each document. A swagger or zod release that changes a document without failing an assertion shows up there. Documents are keyed by test file, test name and call order, so compare runs in the same (unshuffled) order.

### Property-based tests

test/properties holds invariants that span modules (a request's output passes the response check, hostile input never throws or pollutes, the documented schema accepts what the server accepts). They use fast-check with a small default number of cases, so `pnpm test` stays fast. `PBT_RUNS` scales them and `PBT_SEED` fixes the seed; a failure prints the seed and the shrunk counterexample. Reproduce a CI failure with:

```sh
PBT_RUNS=2000 PBT_SEED=<seed> pnpm exec vitest run test/properties
```

### Docs code blocks

`node scripts/docs-check.mjs` (after `pnpm build`; `--tarball <file>` tests an existing tarball, `--only testing.md` some docs, `--keep` keeps the temporary directory) writes every ` ```ts ` block of README.md and docs/ to a file (named by its first-line comment, such as `// jobs.dto.ts`), installs the tarball with npm, type-checks all blocks under `strict` with `skipLibCheck: false`, and runs them: each block is imported by Node.js, each exported `@Module()` is started and closed (so startup errors fail), an exported controller that no module lists is started in a module with `NestZodModule.forRoot()`, and `*.test.ts` blocks run with vitest under the docs' own `vitest.config.ts` block. `await app.listen(port)` is rewritten to listen on a free port and close. A block that cannot run as written gets a marker on the line before its fence: `<!-- docs-check: skip -->` (a fragment), `<!-- docs-check: no-run -->` (type-checked only) or `<!-- docs-check: expect-error TS2322 -->` (must fail with that code). Errors are reported with the doc's file and line.

### Package smoke tests

`pnpm run smoke` (`node scripts/smoke.mjs`) packs `dist/` with `pnpm pack` (as `changeset publish` does), installs the tarball with npm into a temporary consumer project and runs these cases:

| Case              | What it proves                                                                                                                                                                                                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `basic-app`       | [examples/basic-app](examples/basic-app) (ESM, `moduleResolution: nodenext`) compiles, starts and answers one 201 and one 422 over real HTTP, compared byte for byte                                                                                                                                                                  |
| `bundler`         | all three entries type-check with `moduleResolution: bundler`, `skipLibCheck: false` and `exactOptionalPropertyTypes`                                                                                                                                                                                                                 |
| `cjs-require`     | a CommonJS file can `require()` all three entries                                                                                                                                                                                                                                                                                     |
| `strict-libcheck` | the published `.d.ts` files type-check with `skipLibCheck: false`                                                                                                                                                                                                                                                                     |
| `cjs-node10`      | a CommonJS TypeScript project with `moduleResolution: node10` finds the types (through `typesVersions`), compiles and runs (TypeScript 6 gets `--ignoreDeprecations 6.0`; skipped on TypeScript 7, which removed `node10`)                                                                                                            |
| `cjs-nodenext`    | a CommonJS TypeScript project with `module: nodenext`, the setting the docs recommend, compiles and runs (skipped before TypeScript 5.8)                                                                                                                                                                                              |
| `dts-emit`        | a library of the app's own wrappers (`const AppDto = (name: string) => Dto(name)`, a `customField` decorator, a `Paginated` page, an `applyApiErrors` wrapper), compiled with `declaration: true`: the emitted `.d.ts` names every type through a public entry, never `dist/` or a hashed chunk (the case prints the offending lines) |
| `unbundled`       | `dist/` mirrors `src/` (tsdown `unbundle`): `dist/core/index.js` only re-exports, so a bundler drops what an app does not import, and there is exactly one metadata store module for `core`, `nest` and `testing`                                                                                                                     |

A case that does not apply to the consumer's TypeScript version is reported as `SKIP` and does not fail the run. Options: `--tarball <file>` tests an existing tarball, `--only basic-app,cjs-require` runs some cases, `--keep` keeps the temporary directory, `--pin <name>@<version>` (repeatable) installs that version in the consumer instead of the one examples/basic-app asks for, and can add a package (the canary pins every peer it tests, @nestjs/swagger included). The fixtures live in `examples/` and `scripts/smoke/fixtures/`; they are not part of the root tsconfig, ESLint, Vitest or the published package. When you change the error body or the example's DTOs, update the expected responses in `scripts/smoke.mjs`.

The smoke test needs only Node.js and npm, so you can try the `engines` floor locally after building with a newer Node.js, for example `nvm exec 22.12.0 node scripts/smoke.mjs --tarball <file>`.

### Weekly canary

`.github/workflows/canary.yml` runs every Monday (and on demand from the Actions tab). It installs the newest published zod, the newest NestJS packages, and all peers at their newest versions together, then runs typecheck, tests, build and the smoke test; the smoke consumers get exactly the versions under test (`--pin`, @nestjs/swagger included). As its last step, after a failure too, it checks every newest version against its `peerDependencies` range with semver (`||` ranges and `0.x` carets included) and fails when one is outside, for example when zod 5 or reflect-metadata 0.3 comes out. A scheduled failure opens one issue labelled `canary`, or comments on the open one. Nothing is published or pushed.

When the canary fails:

- **A change in zod internals:** fix `src/core/zod-internals.ts`. It is the only module allowed to read zod internals, with `src/core/standard-schema-internals.ts` for the Standard Schema part (ESLint enforces this), and `test/core/zod-internals.test.ts` names the broken assumption.
- **A new major of a peer:** decide whether to support it, widen the range, and add a changeset.
- **A bug in the peer itself:** report it upstream. Leave the issue open until a fixed version is released.

## Code

- `src/core` must stay framework-free and browser-safe: no `@nestjs/*`, `rxjs`, `reflect-metadata` or `node:*` imports (ESLint enforces it).
- Named exports only; no default exports in `src`.
- Every behaviour change comes with a test in `test/`.
- Keep validation synchronous and the error format stable (`field`, `code`, `params`). A new error code needs an English and a Bangla template in `src/core/messages/catalog.ts`.

The full rules are in [.claude/rules/code-style.md](.claude/rules/code-style.md).

## Changesets

Every pull request that changes the published package needs a changeset:

```sh
pnpm changeset
```

Pick the bump (while we are `0.x`: `minor` for breaking changes and new features, `patch` for fixes) and write one or two sentences for users of the package. Docs-only and CI-only changes need no changeset.

## Releases

`.github/workflows/release.yml` runs only after CI has passed for a push to `main`, and works on exactly the commit CI tested:

1. Merge pull requests with changesets into `main`. Once CI passes, the Release workflow opens (or updates) a **Version packages** pull request that bumps the version, writes `CHANGELOG.md` and deletes the changesets.
2. Review and merge that pull request. Once CI passes on the merge commit, the Release workflow installs the dependencies without their install scripts (`--ignore-scripts`: the job holds the publish and push permissions, and the build needs no script) and runs `pnpm run release` (build, then `changeset publish`): `pnpm publish` uploads to npm through trusted publishing (OIDC, no npm token) with provenance, and the workflow pushes the `vX.Y.Z` tag and creates the GitHub release.

If `main` moved on while CI was running, that Release run skips itself; the CI run of the newer commit starts the next one.

One-time setup by a maintainer:

- package.json `repository` (plus `homepage` and `bugs`) must point at the GitHub repository. The Release workflow fails early when it does not, because npm rejects provenance from another repository. It compares the normalised URL for equality (`git+https://….git`, `git@github.com:…`, `github:owner/repo` and case differences are fine; `owner/repo-legacy` is not).
- On npmjs.com, add this repository and the `release.yml` workflow as the package's trusted publisher.
- Optional, recommended: a repository secret `RELEASE_TOKEN`, a fine-grained personal access token with _Contents_ and _Pull requests_ read and write on this repository. Pull requests opened with the default `GITHUB_TOKEN` do not trigger CI, so without it the Version packages pull request shows no checks until someone pushes to it (closing and reopening it also starts CI). A GitHub App installation token cannot be stored as a secret, because it expires after an hour: to use a GitHub App, add a step to the release job that mints the token with `actions/create-github-app-token` (pinned by SHA, the app id and private key as secrets) and pass its output to `github-token` instead.

## Commits

Use [Conventional Commits](https://www.conventionalcommits.org): `feat: …`, `fix: …`, `docs: …`, `test: …`, `refactor: …`, `chore: …`, `ci: …`. Mark breaking changes with `!` (`feat!: …`). Keep the subject in the imperative and under about 72 characters.
