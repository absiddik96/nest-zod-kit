import type { z } from 'zod';
import { buildField } from '../field-schema.js';
import { type ClassTarget, collectMeta, type FieldMeta, type SchemaMode } from '../metadata.js';
import { FieldSchemaError } from '../raw-schema.js';
import { literalValues, schemaKind } from '../zod-internals.js';

/** What makes a field unfit to tell `oneOf` variants apart, by presence decorator. */
const PRESENCE_PROBLEMS: readonly [keyof FieldMeta, string][] = [
  ['optional', '@Optional'],
  ['nullable', '@Nullable'],
  ['default', '@Default'],
  ['requiredIf', '@RequiredIf'],
];

/** Discriminator types zod can tell variants apart by. */
const DISCRIMINATOR_TYPES = new Set(['literal', 'enum']);

/**
 * Throws a clear error when `key` cannot tell the variants of `oneOf(key, …)` apart: every
 * variant needs it as a required `@Literal` or `@Enum`, and no two variants may accept the same
 * value (zod's own errors name no DTO, and come at the first parse). Only the `key` field of each
 * variant is built, so a variant that holds the union itself (a tree) is checked without building
 * its whole schema.
 */
export function assertDiscriminator(key: string, variants: readonly ClassTarget[], mode: SchemaMode): void {
  const owners = new Map<unknown, ClassTarget>();
  for (const cls of variants) {
    for (const value of literalValues(discriminatorSchema(cls, key, mode))) {
      const owner = owners.get(value);
      if (owner !== undefined) {
        throw new FieldSchemaError(
          `oneOf('${key}', …): '${owner.name}.${key}' and '${cls.name}.${key}' both accept ${quote(value)}, so the variants cannot be told apart.`,
        );
      }
      owners.set(value, cls);
    }
  }
}

/** The schema of a variant's `key` field, which must be a required literal or enum. */
function discriminatorSchema(cls: ClassTarget, key: string, mode: SchemaMode): z.ZodType {
  const field = collectMeta(cls).fields.get(key);
  let problem: string;
  if (!field) problem = `${cls.name} has no field '${key}'`;
  else {
    const presence = PRESENCE_PROBLEMS.find(([name]) => field[name] !== undefined);
    if (presence) problem = `it is ${presence[1]}`;
    else if (!field.build) problem = 'it has no type decorator';
    else {
      const schema = buildField(cls, field, mode);
      if (DISCRIMINATOR_TYPES.has(schemaKind(schema))) return schema;
      problem = `it is @${String(field.buildBy)}`;
    }
  }
  throw new FieldSchemaError(
    `oneOf('${key}', …): '${cls.name}.${key}' must be a required @Literal or @Enum to tell the variants apart (${problem}).`,
  );
}

function quote(value: unknown): string {
  return typeof value === 'string' ? `'${value}'` : String(value);
}
