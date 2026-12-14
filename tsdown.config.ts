import { defineConfig } from 'tsdown';

/**
 * Peer dependencies are never bundled: the app must share one zod instance
 * (and one Nest instance) with this package.
 */
const peers = [/^zod(?:\/|$)/, /^@nestjs\//, /^reflect-metadata$/, /^rxjs(?:\/|$)/];

export default defineConfig({
  // One build with all entries, so code they share (the DTO metadata store in
  // src/core) is one module. Separate builds would give `nest` its own copy of the
  // store and it would not see decorators applied through `core`.
  // Keys match package.json `exports`: dist/<key>.js and dist/<key>.d.ts.
  entry: {
    'core/index': 'src/core/index.ts',
    'nest/index': 'src/nest/index.ts',
    'testing/index': 'src/testing/index.ts',
  },
  // One output file per source file (dist/ mirrors src/), so a bundler can drop the modules
  // an app does not import (package.json `sideEffects: false`). Bundled into one file,
  // `nest-zod-kit/core` kept its decorated built-ins and zod even for `applyApiErrors` alone.
  // `nest` and `testing` import the same dist/core/*.js files, so there is still one store.
  // Oxc's decorator helpers land in dist/_virtual/.
  unbundle: true,
  report: { summary: true },
  format: 'esm',
  platform: 'node',
  target: 'node22',
  // `"type": "module"` makes `.js` ESM; keep `.js`/`.d.ts` to match `exports`.
  fixedExtension: false,
  dts: true,
  sourcemap: true,
  clean: true,
  // tsconfig.json has `experimentalDecorators` and `emitDecoratorMetadata`; Rolldown (Oxc)
  // reads both from it, so Nest's legacy decorators and the `design:paramtypes` metadata
  // Nest DI needs are emitted as tsc would. (Setting `inputOptions.transform.decorator`
  // as well only produces a CONFIGURATION_FIELD_CONFLICT warning.)
  tsconfig: 'tsconfig.json',
  deps: {
    neverBundle: peers,
    // Fail the build if anything from node_modules would be bundled.
    onlyBundle: [],
  },
});
