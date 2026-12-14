/**
 * Request → response round trip, over generated DTOs (BRIEF5 decision 5).
 *
 * For every DTO built from the field kinds in field-specs.ts:
 * - the request schema builds;
 * - the response schema builds unless a field needs an explicit `{ response }` (raw zod that changes
 *   the value, a bigint, an extend callback that changes the type); then building it throws, and the
 *   message tells to give `{ response }`;
 * - for every input the request accepts, the response schema accepts the request's output (I1),
 *   sends the same JSON (I2), is idempotent (I3), and what it sends is JSON (I4: no bigint, no cycle).
 *   I2 and I3 hold for the package's own response schemas; an explicit `{ response }` is the
 *   project's and may convert (bigint → string), so only I1 and I4 apply to it.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type AnyClass, safeParseDto, schemaOf, type z } from '../../src/core/index.js';
import {
  buildDto,
  describeFields,
  fieldsArb,
  type GeneratedField,
  hasExplicitResponse,
  inputArb,
} from './generated-dto.js';
import { propertyOptions } from './settings.js';

/** JSON text of a value (in an array, so `undefined` has one too), with bigints written as `<n>n` so they can be compared. */
function jsonText(value: unknown): string {
  return JSON.stringify([value], (_key, item: unknown) => (typeof item === 'bigint' ? `${item.toString()}n` : item));
}

type ResponseBuild = { schema: z.ZodType } | { error: Error };

function buildResponse(cls: AnyClass): ResponseBuild {
  try {
    const schema: z.ZodType = schemaOf(cls, 'response');
    return { schema };
  } catch (error) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }
}

/** What the contract says about building the response schema of a DTO with these fields. */
function expectedBuild(fields: readonly GeneratedField[]): 'builds' | 'throws' {
  return fields.some((field) => field.spec.response === 'needs-response' && !hasExplicitResponse(field))
    ? 'throws'
    : 'builds';
}

/** Problems with the outcome of building the response schema, or `[]`. */
function buildProblems(fields: readonly GeneratedField[], build: ResponseBuild): string[] {
  const expected = expectedBuild(fields);
  if ('schema' in build)
    return expected === 'throws' ? ['the response schema built, but a field needs { response }'] : [];
  if (expected === 'builds') return [`the response schema threw for plain fields: ${build.error.message}`];
  if (!/\bresponse\b/.test(build.error.message)) {
    return [`the build error does not say to give { response }: ${build.error.message}`];
  }
  return [];
}

/** Problems of the response schema with one request output, or `[]`. */
function roundTripProblems(response: z.ZodType, output: unknown, exact: boolean): string[] {
  const sent = response.safeParse(output);
  if (!sent.success) return [`I1: the response rejects the request output: ${jsonText(sent.error.issues)}`];
  const problems: string[] = [];
  try {
    JSON.stringify(sent.data);
  } catch (error) {
    problems.push(`I4: the response output is not JSON: ${String(error)}`);
  }
  if (!exact) return problems;
  if (jsonText(sent.data) !== jsonText(output)) {
    problems.push(`I2: the response changed the data: ${jsonText(output)} → ${jsonText(sent.data)}`);
  }
  const again = response.safeParse(sent.data);
  if (!again.success || jsonText(again.data) !== jsonText(sent.data)) {
    problems.push(`I3: the response is not idempotent: ${jsonText(sent.data)}`);
  }
  return problems;
}

function checkDto(fields: readonly GeneratedField[], inputs: readonly Record<string, unknown>[]): void {
  const cls = buildDto('PropRt', fields);
  schemaOf(cls);
  const build = buildResponse(cls);
  const problems = buildProblems(fields, build);
  if ('schema' in build) {
    const exact = !fields.some(hasExplicitResponse);
    for (const input of inputs) {
      const request = safeParseDto(cls, input);
      if (!request.success) continue;
      problems.push(
        ...roundTripProblems(build.schema, request.data, exact).map(
          (problem) => `${problem} (input ${jsonText(input)})`,
        ),
      );
    }
  }
  if (problems.length > 0) throw new Error(`${describeFields(fields)}:\n${problems.join('\n')}`);
}

describe('request → response round trip', () => {
  it('holds for generated DTOs', () => {
    const dtoWithInputs = fieldsArb().chain((fields) =>
      fc.tuple(fc.constant(fields), fc.array(inputArb(fields), { minLength: 1, maxLength: 4 })),
    );
    fc.assert(
      fc.property(dtoWithInputs, ([fields, inputs]) => {
        checkDto(fields, inputs);
      }),
      propertyOptions(150, 1),
    );
  });

  it('accepts at least one input of every field kind (the generator is not vacuous)', () => {
    const accepted = new Set<string>();
    fc.assert(
      fc.property(fieldsArb(), (fields) => {
        const cls = buildDto('PropRtCover', fields);
        fc.sample(inputArb(fields), { numRuns: 3, seed: 1 }).forEach((input) => {
          if (safeParseDto(cls, input).success) fields.forEach((field) => accepted.add(field.spec.label));
        });
      }),
      propertyOptions(150, 2),
    );
    expect(accepted.size).toBeGreaterThan(20);
  });
});
