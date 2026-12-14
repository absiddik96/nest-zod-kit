import type { z } from 'zod';
import { adaptRawSchema } from '../core/raw-schema.js';
import { withJsonSchema } from '../core/standard-schema-internals.js';
import { convertersOf, type DocSource, registerDocSource } from './openapi-schema.js';

const argCopies = new WeakMap<z.ZodType, z.ZodType>();
const argOriginals = new WeakMap<object, z.ZodType>();

/**
 * A copy of an argument's own zod schema (`@Body({ schema })`) that validates like it and is
 * documented as the request checks it: adapted (strict objects, `UNKNOWN_FIELD`), not as written.
 */
export function documentedArgSchema(schema: z.ZodType, origin: string): z.ZodType {
  let copy = argCopies.get(schema);
  if (!copy) {
    let adapted: z.ZodType | undefined;
    const source: DocSource = { schema: () => (adapted ??= adaptRawSchema(schema, 'request')), origin };
    copy = registerDocSource(withJsonSchema(schema, convertersOf(source)), source);
    argCopies.set(schema, copy);
    argOriginals.set(copy, schema);
  }
  return copy;
}

/** The user's schema a copy from `documentedArgSchema` stands for (anything else as it is). */
export function originalArgSchema<T>(schema: T): T | z.ZodType {
  if (schema === null || typeof schema !== 'object') return schema;
  return argOriginals.get(schema) ?? schema;
}
