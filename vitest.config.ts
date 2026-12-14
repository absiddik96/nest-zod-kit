import swc from 'unplugin-swc';
import { configDefaults, defineConfig } from 'vitest/config';

/**
 * Every test run uses the same time zone, whatever the machine or CI runner says, so date tests
 * give the same result everywhere. A zone with a non-zero offset (UTC+6, no DST) also catches code
 * that reads local time where it should read UTC. `TEST_TZ` picks another zone: CI runs the suite
 * once more in `Pacific/Pago_Pago` (UTC−11, no DST), on the other side of UTC, where a local date
 * is often a different day from the UTC date.
 */
const TEST_TIME_ZONE = process.env.TEST_TZ ?? 'Asia/Dhaka';

// An unknown zone would silently run the suite in UTC; this throws a RangeError instead.
new Intl.DateTimeFormat('en', { timeZone: TEST_TIME_ZONE });

// Set here, before any worker starts: forked workers inherit it, and thread workers share this
// process's zone. `test.env` alone is not enough: in a thread worker it changes process.env.TZ but
// not the zone `Date` uses.
process.env.TZ = TEST_TIME_ZONE;

/** Fixture consumers and release scripts have their own toolchains; they are not part of the suite. */
const notTests = ['examples/**', 'scripts/**'];

/**
 * `OPENAPI_DUMP=<file>` records every OpenAPI document the suite builds (CI's min-peers job compares
 * the documents at the latest and the lowest peers; see scripts/openapi-dump.setup.mjs).
 */
const setupFiles = process.env.OPENAPI_DUMP ? ['scripts/openapi-dump.setup.mjs'] : [];

export default defineConfig({
  plugins: [
    swc.vite({
      jsc: {
        parser: { syntax: 'typescript', decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
        target: 'es2023',
      },
    }),
  ],
  test: {
    include: ['test/**/*.test.ts'],
    exclude: [...configDefaults.exclude, ...notTests],
    env: { TZ: TEST_TIME_ZONE },
    setupFiles,
    typecheck: { enabled: true, include: ['test/**/*.test-d.ts'] },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: notTests,
      thresholds: { lines: 100, functions: 100, statements: 100, branches: 95, perFile: true },
    },
  },
});
