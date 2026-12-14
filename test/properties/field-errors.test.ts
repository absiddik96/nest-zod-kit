/**
 * A field's own `error` and a DTO's `@Check` at the same path (AUDIT5-docs M1, design M7).
 *
 * Contract: a field's `error` replaces the codes of its own rules, whatever code a `@Check` on the
 * DTO uses at that path (a built-in one too); a `@Check` runs after the fields are valid and reports
 * its own code.
 */
import fc from 'fast-check';
import { describe, it } from 'vitest';
import {
  type AnyClass,
  ArrayOf,
  Check,
  DateOnly,
  Dto,
  ErrorCode,
  Int,
  Nested,
  safeParseDto,
  Str,
} from '../../src/core/index.js';
import type { AnyFieldDecorator } from './field-specs.js';
import { namedClass } from './generated-dto.js';
import { propertyOptions } from './settings.js';

const OWN = 'PROP_OWN_CODE';

@Dto('PropErrInner')
class PropErrInner {
  @Str({ max: 3, error: OWN }) v!: string;
}

interface FieldKind {
  readonly label: string;
  readonly decorator: () => unknown;
  /** Where the field's issue and the check report, from the root. */
  readonly path: readonly (string | number)[];
  readonly valid: unknown;
  /** Inputs the field's own rules refuse (each with a different built-in code). */
  readonly invalid: readonly unknown[];
}

const KINDS: readonly FieldKind[] = [
  { label: 'Str', decorator: () => Str({ max: 3, error: OWN }), path: ['value'], valid: 'ab', invalid: ['abcd', 5] },
  {
    label: 'Int',
    decorator: () => Int({ min: 5, max: 9, error: OWN }),
    path: ['value'],
    valid: 6,
    invalid: [1, 10, 5.5, 'x'],
  },
  {
    label: 'DateOnly',
    decorator: () => DateOnly({ min: '2020-01-01', error: OWN }),
    path: ['value'],
    valid: '2021-01-01',
    invalid: ['2019-01-01', '2021-02-30'],
  },
  {
    label: 'ArrayOf item',
    decorator: () => ArrayOf(Str({ max: 2, error: OWN }), { max: 5 }),
    path: ['value', 0],
    valid: ['ab'],
    invalid: [['abc'], [7]],
  },
  {
    label: 'Nested field',
    decorator: () => Nested(() => PropErrInner),
    path: ['value', 'v'],
    valid: { v: 'ab' },
    invalid: [{ v: 'abcd' }, { v: 1 }],
  },
];

/** Built-in codes (a check may report any of them) and one of the project's own. */
const CHECK_CODES = [
  ...Object.values(ErrorCode).filter((code) => code !== ErrorCode.VALIDATION_FAILED),
  'PROP_CHECK_CODE',
];

let count = 0;

function buildDto(kind: FieldKind, code: string, passes: boolean): AnyClass {
  const name = `PropErr${String(count++)}`;
  const cls = namedClass(name);
  (kind.decorator() as AnyFieldDecorator)(cls.prototype as object, 'value');
  const check = Check(() => passes, { error: code, path: kind.path as never }) as (target: AnyClass) => void;
  check(cls);
  Dto(name)(cls);
  return cls;
}

/** `[field, code]` of each detail, or `'accepted'`. */
function outcome(cls: AnyClass, input: unknown): string[][] | 'accepted' {
  const result = safeParseDto(cls, { value: input }, { errors: 'all' });
  return result.success ? 'accepted' : result.details.map((detail) => [String(detail.field), detail.code]);
}

/** An invalid field reports its own error and the check does not run; a valid one leaves it to the check. */
function expectedOutcome(options: {
  field: string;
  code: string;
  passes: boolean;
  invalid: boolean;
}): string[][] | 'accepted' {
  if (options.invalid) return [[options.field, OWN]];
  return options.passes ? 'accepted' : [[options.field, options.code]];
}

describe('a field error and a @Check at the same path', () => {
  it("reports the field's own error when the field is invalid, and the check's code otherwise", () => {
    const cases = fc.record({
      kind: fc.constantFrom(...KINDS),
      code: fc.constantFrom(...CHECK_CODES),
      passes: fc.boolean(),
      invalidIndex: fc.option(fc.nat(), { nil: undefined }),
    });
    fc.assert(
      fc.property(cases, ({ kind, code, passes, invalidIndex }) => {
        const cls = buildDto(kind, code, passes);
        const field = kind.path.join('.');
        const input = invalidIndex === undefined ? kind.valid : kind.invalid[invalidIndex % kind.invalid.length];
        const expected = expectedOutcome({ field, code, passes, invalid: invalidIndex !== undefined });
        const actual = outcome(cls, input);
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          throw new Error(
            `${kind.label} ${JSON.stringify(input)}, check ${code} (passes: ${String(passes)}): expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
          );
        }
      }),
      propertyOptions(200, 20),
    );
  });
});
