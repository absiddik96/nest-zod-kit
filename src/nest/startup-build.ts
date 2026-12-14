import { z } from 'zod';
import { buildField } from '../core/field-schema.js';
import { collectMeta, type DtoClass, type SchemaMode } from '../core/metadata.js';
import { schemaOf } from '../core/schema.js';
import { documentedJsonSchema } from '../core/standard-schema-internals.js';

/** The prefix of the package's own errors; the startup error has it once, not again before its cause. */
const PREFIX = 'nest-zod-kit: ';

const built: Readonly<Record<SchemaMode, WeakSet<DtoClass>>> = { request: new WeakSet(), response: new WeakSet() };

/**
 * Builds the schema of a DTO a route uses, in full, while the app starts: nested DTOs, arrays
 * of them and `oneOf` members are lazy in the schema, so a mistake in one of them (a field the
 * response mode does not allow, a `@Nested` of a class without `@Dto`, …) would otherwise
 * surface only on the first request that reaches it. Walking the schema as JSON Schema
 * resolves every lazy part. Each DTO is built once per mode.
 *
 * @throws Error naming the DTO, the mode, the route and (when the cause does not) the field, with the cause
 */
export function buildAtStartup(dto: DtoClass, mode: SchemaMode, usedBy: string): void {
  if (built[mode].has(dto)) return;
  const io = mode === 'request' ? 'input' : 'output';
  try {
    z.toJSONSchema(schemaOf(dto, mode), { io, unrepresentable: 'any' });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const reason = message.startsWith(PREFIX) ? message.slice(PREFIX.length) : message;
    const field = failingField(dto, { mode, io, target: 'draft-2020-12' });
    const where = field === undefined || reason.includes(`'${field}'`) ? '' : ` (field '${field}')`;
    throw new Error(
      `${PREFIX}the ${mode} schema of ${dto.name} (used by ${usedBy}) cannot be built: ${reason}${where}`,
      {
        cause: error,
      },
    );
  }
  built[mode].add(dto);
}

/** How `failingField` converts each field. */
interface FieldConversion {
  readonly mode: SchemaMode;
  readonly io: 'input' | 'output';
  readonly target: string;
}

/**
 * The first field of a DTO whose schema cannot be built or documented on its own, as `Dto.field`,
 * to point at it when the whole DTO fails. `undefined` when every field passes on its own.
 */
export function failingField(dto: DtoClass, conversion: FieldConversion): string | undefined {
  const { mode, io, target } = conversion;
  for (const field of collectMeta(dto).fields.values()) {
    try {
      documentedJsonSchema(buildField(dto, field, mode), io, { target });
    } catch {
      return `${dto.name}.${field.key}`;
    }
  }
  return undefined;
}
