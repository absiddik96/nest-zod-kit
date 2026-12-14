/**
 * Shared settings of the property suites in test/properties.
 *
 * Each property runs a small number of cases by default, so `vitest run` stays fast. CI runs the
 * folder once more with a larger `PBT_RUNS` (the number of cases of every property); `PBT_SEED`
 * replays a failure (fast-check prints the seed and the shrunk counterexample).
 *
 *   PBT_RUNS=2000 pnpm exec vitest run test/properties
 *   PBT_SEED=123 pnpm exec vitest run test/properties/round-trip.test.ts
 */
const DEFAULT_SEED = 20_261_212;

/** `numRuns` and `seed` for one property: `PBT_RUNS` overrides `defaultRuns`; `offset` varies the seed per property. */
export function propertyOptions(defaultRuns: number, offset: number): { numRuns: number; seed: number } {
  const runs = Number(process.env.PBT_RUNS ?? defaultRuns);
  const seed = Number(process.env.PBT_SEED ?? DEFAULT_SEED) + offset;
  if (!Number.isInteger(runs) || runs < 1)
    throw new Error(`PBT_RUNS must be a positive whole number, got ${String(runs)}`);
  if (!Number.isInteger(seed)) throw new Error(`PBT_SEED must be a whole number, got ${String(seed)}`);
  return { numRuns: runs, seed };
}

/** Time limit of a property test that builds Nest apps or sends requests: generous, because `PBT_RUNS` scales it. */
export const SLOW_PROPERTY_TIMEOUT_MS = 600_000;
