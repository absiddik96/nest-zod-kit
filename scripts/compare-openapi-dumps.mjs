#!/usr/bin/env node
/**
 * Compares two OpenAPI dumps written by scripts/openapi-dump.setup.mjs:
 *
 *   node scripts/compare-openapi-dumps.mjs <expected.ndjson> <actual.ndjson>
 *
 * Every document of the first dump must be in the second, identical (or fail with the same
 * message). Documents only in the second dump are ignored, so the second run may cover more tests.
 * Prints the first differing JSON path of each document that differs; exits 1 on any difference.
 */
import { readFileSync } from 'node:fs';

const [expectedFile, actualFile] = process.argv.slice(2);
if (!expectedFile || !actualFile) {
  console.error('usage: compare-openapi-dumps.mjs <expected.ndjson> <actual.ndjson>');
  process.exit(2);
}

function load(file) {
  const entries = new Map();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const entry = JSON.parse(line);
    if (entries.has(entry.key)) throw new Error(`${file}: two documents with the key ${entry.key}`);
    entries.set(entry.key, entry);
  }
  return entries;
}

/** The first path where the two values differ, with both values; undefined when equal. */
function firstDifference(left, right, at = '') {
  if (JSON.stringify(left) === JSON.stringify(right)) return undefined;
  const objects = left && right && typeof left === 'object' && typeof right === 'object';
  if (objects && Array.isArray(left) === Array.isArray(right)) {
    for (const key of [...new Set([...Object.keys(left), ...Object.keys(right)])].sort()) {
      const found = firstDifference(left[key], right[key], `${at}/${key}`);
      if (found) return found;
    }
  }
  return { at: at || '/', left, right };
}

const show = (value) => (value === undefined ? '(missing)' : JSON.stringify(value).slice(0, 300));

const expected = load(expectedFile);
const actual = load(actualFile);
let identical = 0;
const problems = [];
for (const [key, entry] of expected) {
  const other = actual.get(key);
  if (!other) {
    problems.push(`${key}\n  missing in ${actualFile}`);
    continue;
  }
  const difference = firstDifference({ doc: entry.doc, error: entry.error }, { doc: other.doc, error: other.error });
  if (difference) {
    problems.push(
      `${key}\n  at ${difference.at}\n  expected: ${show(difference.left)}\n  actual:   ${show(difference.right)}`,
    );
  } else {
    identical += 1;
  }
}
console.log(`${String(identical)} of ${String(expected.size)} documents identical`);
for (const problem of problems) console.log(`\n${problem}`);
if (expected.size === 0) {
  console.log(`${expectedFile} has no documents: is OPENAPI_DUMP wired into vitest.config.ts?`);
  process.exitCode = 1;
}
if (problems.length > 0) process.exitCode = 1;
