// @ts-check
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import prettier from 'eslint-config-prettier';
import sonarjs from 'eslint-plugin-sonarjs';
import tseslint from 'typescript-eslint';

/** Libraries this package replaces; importing them would defeat its purpose. */
const replaced = [
  { name: 'class-validator', message: 'nest-zod-kit replaces class-validator. Use the decorators from src/core.' },
  {
    name: 'class-transformer',
    message: 'nest-zod-kit does not transform into class instances. Parse into plain objects.',
  },
  { name: 'joi', message: 'Validation is built on zod only.' },
];

/** src/core is framework-free and must run in the browser. */
const notInCore = [
  { group: ['@nestjs/*'], message: 'src/core is framework-free. Nest code belongs in src/nest.' },
  {
    group: ['rxjs', 'rxjs/*', 'reflect-metadata'],
    message: 'src/core is framework-free. Nest code belongs in src/nest.',
  },
  { group: ['node:*'], message: 'src/core must stay browser-safe: no Node.js built-ins.' },
  { group: ['**/nest/**', '**/testing/**'], message: 'src/core must not depend on src/nest or src/testing.' },
];

const internalsMessage =
  'zod internals are read in src/core/zod-internals.ts (and the Standard Schema part in src/core/standard-schema-internals.ts) only. Add a function there.';

/** Ways to reach into zod's internals (`no-restricted-syntax` selectors). */
const zodInternals = [
  ...['_zod', '_def', 'def', '~standard'].flatMap((key) => [
    { selector: `MemberExpression[computed=false][property.name='${key}']`, message: internalsMessage },
    { selector: `MemberExpression[computed=true][property.value='${key}']`, message: internalsMessage },
    { selector: `BinaryExpression[operator='in'][left.value='${key}']`, message: internalsMessage },
  ]),
  // A hand-made Standard Schema: build it with `standardSchema()`.
  { selector: "Property[key.value='~standard']", message: internalsMessage },
  // `instanceof z.ZodObject`, `instanceof ZodObject`, `instanceof z.core.$ZodType`; `instanceof z.ZodError` is public API.
  { selector: "BinaryExpression[operator='instanceof'][right.name=/^\\$?Zod(?!Error$)/]", message: internalsMessage },
  {
    selector: "BinaryExpression[operator='instanceof'][right.property.name=/^\\$?Zod(?!Error$)/]",
    message: internalsMessage,
  },
];

export default defineConfig(
  // examples/ and the smoke fixtures are consumer projects with their own tsconfig and dependencies
  // (installed by scripts/smoke.mjs from the packed tarball); they are not part of this tsconfig.
  globalIgnores(['dist/', 'coverage/', 'node_modules/', '.changeset/', 'examples/', 'scripts/smoke/fixtures/']),

  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      'no-restricted-imports': ['error', { paths: replaced }],
      // Skips files that have decorators, because with `emitDecoratorMetadata`
      // a type-only import would erase the `design:paramtypes` Nest DI needs.
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
    },
  },

  {
    // Size and complexity limits (docs: BACKEND_REDESIGN_PLAN.md 9.2 and 9.10).
    files: ['src/**/*.ts'],
    plugins: { sonarjs },
    rules: {
      'max-lines': ['error', { max: 300, skipBlankLines: true, skipComments: true }],
      'max-lines-per-function': ['error', { max: 50, skipBlankLines: true, skipComments: true }],
      'max-depth': ['error', 3],
      'max-params': ['error', 3],
      complexity: ['error', 10],
      'sonarjs/cognitive-complexity': ['error', 15],
      'no-nested-ternary': 'error',
      'no-else-return': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
    },
  },

  {
    files: ['src/**/*.ts'],
    rules: {
      // Named exports only: they survive re-exports and rename refactors, and work the same in ESM and CJS consumers.
      'no-restricted-exports': [
        'error',
        {
          restrictDefaultExports: {
            direct: true,
            named: true,
            defaultFrom: true,
            namedFrom: true,
            namespaceFrom: true,
          },
        },
      ],
    },
  },

  {
    files: ['src/core/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { paths: replaced, patterns: notInCore }],
    },
  },

  {
    // zod internals are read in two modules only (schema internals, and the Standard Schema part),
    // so a zod upgrade (or another engine) is patched there.
    // Tests may reach in: they pin behaviour, and the Standard Schema `~standard` is what some of them test.
    files: ['src/**/*.ts'],
    ignores: ['src/core/zod-internals.ts', 'src/core/standard-schema-internals.ts'],
    rules: { 'no-restricted-syntax': ['error', ...zodInternals] },
  },

  {
    // Response bodies from supertest are `any` by design; asserting on them is the point of the test.
    files: ['test/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
    },
  },

  {
    // Nest tests declare root modules and controllers as empty decorated classes (`@Module({…}) class AppModule {}`):
    // the decorator is the whole point of the class.
    files: ['test/nest/**/*.ts'],
    rules: {
      '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }],
    },
  },

  {
    // Plain JS config files are not part of tsconfig.json.
    files: ['**/*.js', '**/*.mjs', '**/*.cjs'],
    extends: [tseslint.configs.disableTypeChecked],
  },

  {
    // Node.js scripts (smoke test, CI helpers). The Node.js globals they use, listed by hand
    // rather than adding the `globals` package for a handful of names.
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        clearTimeout: 'readonly',
        console: 'readonly',
        fetch: 'readonly',
        process: 'readonly',
        setTimeout: 'readonly',
      },
    },
  },

  // Last: turns off rules that conflict with Prettier's formatting.
  prettier,
);
