import { isObject } from '../core/values.js';
import { standardSchema } from '../core/standard-schema-internals.js';
import { MissingSchemaError } from './errors.js';
import type { StandardSchema } from './validate.js';

/** Each marker, with the argument and the handler its error names. */
const markers = new WeakMap<object, { readonly arg: string; readonly handler: string }>();

/**
 * What the binder writes as the `schema` of an HTTP body/query/param argument that has neither a
 * `@Dto` type nor a `schema`: `ZodValidationPipe` answers it with `MissingSchemaError` (500).
 * Arguments the binder never saw (a microservice `@Payload()`, a gateway `@MessageBody()`) have
 * no marker, so the pipe lets them through. Any other pipe that validates the marker as a
 * Standard Schema gets the same error; OpenAPI documents it as any value.
 */
export function missingSchemaMarker(arg: string, handler: string): StandardSchema {
  const marker: StandardSchema = standardSchema({
    validate: () => {
      throw new MissingSchemaError(arg, handler);
    },
    jsonSchema: { input: () => ({}), output: () => ({}) },
  });
  markers.set(marker, { arg, handler });
  return marker;
}

/**
 * The `MissingSchemaError` of a schema from `missingSchemaMarker` (it names the argument and the
 * handler, as the binder found them); `undefined` for any other schema.
 */
export function missingSchemaErrorOf(schema: unknown): MissingSchemaError | undefined {
  const marked = isObject(schema) ? markers.get(schema) : undefined;
  return marked && new MissingSchemaError(marked.arg, marked.handler);
}
