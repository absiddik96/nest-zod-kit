import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const tsc = createRequire(import.meta.url).resolve('typescript/lib/tsc.js');
const project = fileURLToPath(new URL('loose-nulls/tsconfig.loose.json', import.meta.url));

/**
 * The errors `tsc` reports in test/types/loose-nulls with `strictNullChecks: false`. Errors in
 * the package's own sources are left out: a project reads the published `.d.ts` files, not them.
 */
function looseErrors(): string[] {
  const result = spawnSync(process.execPath, [tsc, '--noEmit', '--pretty', 'false', '-p', project], {
    encoding: 'utf8',
  });
  return result.stdout.split('\n').filter((line) => line.includes('loose-nulls/') && line.includes('error TS'));
}

describe('types without strictNullChecks (AUDIT5-types #2)', () => {
  it('the presence decorators compile, and a wrong @Default is still an error', { timeout: 120_000 }, () => {
    expect(looseErrors()).toEqual([]);
  });
});
