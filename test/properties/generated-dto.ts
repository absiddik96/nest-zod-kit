/**
 * Builds DTO classes from generated field lists, the way decorators would on a written class.
 */
import fc from 'fast-check';
import { type AnyClass, Default, Dto, Nullable, Optional } from '../../src/core/index.js';
import { type AnyFieldDecorator, FIELD_SPECS, type FieldSpec, type Presence, PRESENCES } from './field-specs.js';

export interface GeneratedField {
  readonly spec: FieldSpec;
  readonly presence: Presence;
  /** Declare the field with its explicit response schema (`withResponse`), when it has one. */
  readonly explicitResponse: boolean;
}

/** One to four fields of any kind and presence. */
export function fieldsArb(specs: readonly FieldSpec[] = FIELD_SPECS): fc.Arbitrary<GeneratedField[]> {
  const field = fc.record({
    spec: fc.constantFrom(...specs),
    presence: fc.constantFrom(...PRESENCES),
    explicitResponse: fc.boolean(),
  });
  return fc.array(field, { minLength: 1, maxLength: 4 });
}

/** `f0: Str/optional, f1: raw codec/none (response)`, for failure messages. */
export function describeFields(fields: readonly GeneratedField[]): string {
  return fields
    .map((field, index) => {
      const response = field.explicitResponse && field.spec.withResponse ? ' (response)' : '';
      return `f${String(index)}: ${field.spec.label}/${field.presence}${response}`;
    })
    .join(', ');
}

const counters = new Map<string, number>();

/** An empty class named `name`, for decorators to fill. */
export function namedClass(name: string): AnyClass {
  // eslint-disable-next-line @typescript-eslint/no-extraneous-class -- the decorators applied to it are its whole content
  const cls = class {};
  Object.defineProperty(cls, 'name', { value: name });
  return cls;
}

/** A fresh `@Dto` class named `<prefix><n>` with the fields `f0`, `f1`, …; throws what the decorators throw. */
export function buildDto(prefix: string, fields: readonly GeneratedField[]): AnyClass {
  const count = counters.get(prefix) ?? 0;
  counters.set(prefix, count + 1);
  const name = `${prefix}${String(count)}`;
  const cls = namedClass(name);
  fields.forEach((field, index) => {
    applyField(cls, `f${String(index)}`, field);
  });
  Dto(name)(cls);
  return cls;
}

function applyField(cls: AnyClass, key: string, field: GeneratedField): void {
  const { spec, presence } = field;
  const decorator = field.explicitResponse && spec.withResponse ? spec.withResponse() : spec.decorator();
  const target = cls.prototype as object;
  (decorator as AnyFieldDecorator)(target, key);
  if (presence === 'optional') (Optional() as AnyFieldDecorator)(target, key);
  if (presence === 'nullable') (Nullable() as AnyFieldDecorator)(target, key);
  if (presence === 'default' && spec.defaultValue !== undefined) {
    (Default(spec.defaultValue) as AnyFieldDecorator)(target, key);
  }
}

/** True when the field declares a response schema of its own. */
export function hasExplicitResponse(field: GeneratedField): boolean {
  return field.explicitResponse && field.spec.withResponse !== undefined;
}

/** An input for the generated DTO: for each field, one of its values (`undefined` leaves the key out). */
export function inputArb(fields: readonly GeneratedField[]): fc.Arbitrary<Record<string, unknown>> {
  const entries = fields.map((field, index) =>
    fc.constantFrom(...field.spec.values).map((value) => [`f${String(index)}`, value] as const),
  );
  return fc.tuple(...entries).map((pairs) => {
    const input: Record<string, unknown> = {};
    for (const [key, value] of pairs) if (value !== undefined) input[key] = value;
    return input;
  });
}
