# Code style for nest-zod-kit

Every agent and contributor follows this. CI enforces what it can (`pnpm lint`, `pnpm format:check`, `pnpm type-coverage`, `pnpm test:coverage`).

## Structure

- `src/core`: framework-free, browser-safe (no `@nestjs/*`, `rxjs`, `reflect-metadata`, `node:*`). `src/nest`: Nest integration. `src/testing`: test helpers.
- One concern per file. A file over ~200 lines is a smell; 300 is the hard limit.
- No barrel files except the three public entries (`src/core/index.ts`, `src/nest/index.ts`, `src/testing/index.ts`).
- Shared helpers live in one place: value helpers in `src/core/values.ts`, the class type `AnyClass`/`DtoClass` in `src/core/metadata.ts`. Never re-declare them.
- File names say what is inside (`flat-schema.ts`, not `bound.ts`).

## Functions

- One job each, at most 50 lines (aim for 25), complexity ≤ 10, cognitive complexity ≤ 15, nesting ≤ 3, at most 3 parameters (pass an options object beyond that).
- Guard clauses and early returns; no nested ternaries; no `else` after `return`.
- Replace long `switch`/`if` chains that map values with a lookup table of small handlers.
- No non-null assertions (`!`); narrow instead.

## Types

- `strictTypeChecked`. No `any` in src (type-coverage 100%, not `--strict`: bridging zod's generics needs a few `as` casts; keep them to typed casts, never `as any`). `import type` for type-only imports, except in files with decorators that need `design:paramtypes`.
- Public signatures stay stable; internal helpers may change freely.

## Naming and comments

- Descriptive names, no abbreviations (`field`, not `f`, except tiny lambdas).
- JSDoc on every export with a short `@example` where it helps. Comments say _why_, not _what_.

## Tests

- `test/` mirrors `src/` (one test file per source module, same name): `src/core/decorators/number.ts` → `test/core/decorators/number.test.ts`.
- Each file: `describe(<unit>)` → `describe('accepts')`, `describe('rejects')`, `describe('edge cases')` (and `describe('OpenAPI')` / `describe('types')` where relevant).
- Table-driven: `it.each([...])` with a readable title (`'%s → %s'`), one behaviour per test.
- Assert exact results (`toEqual` on the whole `details` array), not just `success: false`.
- Corner cases to always consider: missing key, `undefined`, `null`, `""`, whitespace, wrong type (number/boolean/array/object for a string, and vice versa), boundary values (min, min−1, max, max+1), unicode (Bangla, emoji, combining marks), very long input, prototype keys (`__proto__`, `constructor`), nested and array paths, repeated decorators, inheritance.
- Shared DTOs/fixtures in `test/<area>/fixtures.ts`; `@Dto` names are unique across the suite (prefix with the file).
- Coverage: 100% lines/functions/statements and ≥ 95% branches per file; an unreachable branch is removed, not ignored.
