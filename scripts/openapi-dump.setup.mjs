/**
 * Vitest setup file, loaded only when `OPENAPI_DUMP=<file>` is set (vitest.config.ts): appends every
 * OpenAPI document the suite builds to that file, one JSON line each: `{ key, doc }` or
 * `{ key, error }`. Two kinds are recorded:
 * - `raw: …`: what `SwaggerModule.createDocument` returns (also when `createOpenApiDocument` calls it);
 * - `final: …`: what `createOpenApiDocument` returns, the document an app publishes.
 *
 * The rest of the key is the test file, the test name and the call's ordinal within the test (per
 * kind), so parallel workers and test order do not matter.
 *
 * CI's min-peers job dumps the documents at the latest peers and at the lowest peers and compares
 * them with scripts/compare-openapi-dumps.mjs: a swagger or zod release that changes the documents
 * without failing an assertion shows up there.
 */
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { SwaggerModule } from '@nestjs/swagger';
import { expect, vi } from 'vitest';

const OUT = process.env.OPENAPI_DUMP;
const ROOT = path.resolve(import.meta.dirname, '..');
const calls = new Map();

function keyOf(kind) {
  const { testPath, currentTestName } = expect.getState();
  const test = `${kind}: ${path.relative(ROOT, testPath ?? '?')} > ${currentTestName ?? '(outside a test)'}`;
  const ordinal = (calls.get(test) ?? 0) + 1;
  calls.set(test, ordinal);
  return `${test} #${String(ordinal)}`;
}

/** `build(...args)`, with its document (or its error) appended to the dump under a `kind` key. */
function recorded(kind, build) {
  return (...args) => {
    const key = keyOf(kind);
    try {
      const doc = build(...args);
      appendFileSync(OUT, `${JSON.stringify({ key, doc })}\n`);
      return doc;
    } catch (error) {
      appendFileSync(
        OUT,
        `${JSON.stringify({ key, error: error instanceof Error ? error.message : String(error) })}\n`,
      );
      throw error;
    }
  };
}

if (OUT) {
  SwaggerModule.createDocument = recorded('raw', SwaggerModule.createDocument.bind(SwaggerModule));
}

// An ES module's export cannot be reassigned: the module that defines createOpenApiDocument is
// mocked with a recording wrapper (vi.mock in a setup file applies to every test file).
vi.mock('../src/nest/openapi-document.ts', async (importOriginal) => {
  const original = await importOriginal();
  if (!process.env.OPENAPI_DUMP) return original;
  return { ...original, createOpenApiDocument: recorded('final', original.createOpenApiDocument) };
});
