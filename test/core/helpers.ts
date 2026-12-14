import { type ClassTarget, type IssueDetail, safeParseDto, schemaOf, toIssueDetails, z } from '../../src/core/index.js';

/** The parsed value; fails the test with the details when the input is rejected. */
export function ok<T>(dto: ClassTarget<T>, input: unknown): T {
  const result = safeParseDto(dto, input);
  if (!result.success) throw new Error(`expected success, got ${JSON.stringify(result.details)}`);
  return result.data;
}

/** The `details` of a rejected input (every issue unless `errors` is `'first'`); fails the test when the input is accepted. */
export function fail(dto: ClassTarget, input: unknown, errors: 'first' | 'all' = 'all'): readonly IssueDetail[] {
  const result = safeParseDto(dto, input, { errors });
  if (result.success) throw new Error(`expected failure, got ${JSON.stringify(result.data)}`);
  return result.details;
}

/** What the response schema (`@Returns`) of a DTO makes of `input`; fails the test when it is rejected. */
export function respond<T>(dto: ClassTarget<T>, input: unknown): T {
  const result = schemaOf(dto, 'response').safeParse(input, { reportInput: true });
  if (!result.success) throw new Error(`expected success, got ${JSON.stringify(result.error.issues)}`);
  return result.data;
}

/** The details (all issues) of a response the response schema rejects. */
export function respondFail(dto: ClassTarget, input: unknown): readonly IssueDetail[] {
  const result = schemaOf(dto, 'response').safeParse(input, { reportInput: true });
  if (result.success) throw new Error(`expected failure, got ${JSON.stringify(result.data)}`);
  return toIssueDetails(result.error.issues, { errors: 'all' });
}

/**
 * Values of the wrong type for a string field, named for test titles. `sample` is a valid
 * value, so the array and object cases show that wrapping a good value does not help.
 */
export function wrongTypes(sample: string): [string, unknown][] {
  return [
    ['number', 5],
    ['zero', 0],
    ['boolean true', true],
    ['boolean false', false],
    ['array', [sample]],
    ['object', { value: sample }],
    ['Date', new Date('2024-01-01T00:00:00Z')],
  ];
}

export type JsonSchema = Record<string, unknown> & {
  properties?: Record<string, Record<string, unknown>>;
  required?: string[];
};

/** The whole OpenAPI 3.0 input JSON Schema document of a DTO. */
export function jsonDocument(dto: ClassTarget): { $ref?: string; definitions: Record<string, JsonSchema> } {
  return z.toJSONSchema(schemaOf(dto), { io: 'input', target: 'openapi-3.0' }) as unknown as {
    $ref?: string;
    definitions: Record<string, JsonSchema>;
  };
}

/** The OpenAPI 3.0 input JSON Schema of a DTO (its own definition). */
export function jsonSchema(dto: ClassTarget, name: string): JsonSchema {
  const definition = jsonDocument(dto).definitions[name];
  if (!definition) throw new Error(`no definition ${name}`);
  return definition;
}

/** The JSON Schema of one property of a DTO. */
export function prop(dto: ClassTarget, name: string, key: string): Record<string, unknown> {
  const property = jsonSchema(dto, name).properties?.[key];
  if (!property) throw new Error(`no property ${key}`);
  return property;
}

let counter = 0;

/** A fresh `@Dto` name, for tests that declare many throwaway classes. */
export function uniqueName(prefix: string): string {
  counter += 1;
  return `${prefix}_${String(counter)}`;
}

/** The error `run` throws (synchronously); with `type`, any other error is rethrown. Fails the test when nothing is thrown. */
export function thrown(run: () => unknown): unknown;
export function thrown<E>(run: () => unknown, type: abstract new (...args: never[]) => E): E;
export function thrown<E>(run: () => unknown, type?: abstract new (...args: never[]) => E): unknown {
  try {
    run();
  } catch (error) {
    if (type && !(error instanceof type)) throw error;
    return error;
  }
  throw new Error('expected a throw');
}
