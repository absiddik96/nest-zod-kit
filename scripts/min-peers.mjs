#!/usr/bin/env node
/**
 * Pins every peer dependency (and the Nest packages the tests need next to them) to the LOWEST
 * version package.json `peerDependencies` allows, in `devDependencies`, so CI can run the suite
 * against the oldest supported peers:
 *
 *   node scripts/min-peers.mjs && pnpm install --no-frozen-lockfile && pnpm test
 *
 * It rewrites package.json in place: run it in CI or in a scratch copy, never commit the result.
 * The floors come from `peerDependencies`, so they stay in sync when a range changes.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const MANIFEST = path.resolve(import.meta.dirname, '..', 'package.json');

/** Dev-only Nest packages the suite uses; they must match the @nestjs/core floor. */
const FOLLOW_NEST_CORE = ['@nestjs/platform-express', '@nestjs/testing'];

function compareVersions(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** `^0.1.12 || ^0.2.0` → `0.1.12`. Only `^x.y.z`, `>=x.y.z` and exact `x.y.z` are supported. */
function lowestVersion(name, range) {
  const floors = range.split('||').map((part) => {
    const match = /^\s*(?:\^|>=)?\s*(\d+\.\d+\.\d+)\s*$/.exec(part);
    if (!match?.[1]) throw new Error(`${name}: cannot find the lowest version of "${range}"`);
    return match[1];
  });
  return floors.sort(compareVersions)[0];
}

const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
const pins = Object.fromEntries(
  Object.entries(manifest.peerDependencies ?? {}).map(([name, range]) => [name, lowestVersion(name, range)]),
);
const nestCore = pins['@nestjs/core'];
if (nestCore) for (const name of FOLLOW_NEST_CORE) pins[name] = nestCore;

for (const [name, version] of Object.entries(pins)) {
  if (!(name in manifest.devDependencies)) throw new Error(`${name} is a peer but not a devDependency`);
  manifest.devDependencies[name] = version;
}
writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(
  Object.entries(pins)
    .map(([name, version]) => `${name}@${version}`)
    .join('\n'),
);
