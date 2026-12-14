import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ErrorCode, type IssueDetail } from '../../src/core/index.js';
import { capIssues, capUnknownFields, MAX_ISSUES, MAX_UNKNOWN_FIELDS } from '../../src/core/issue-caps.js';
import { propertyOptions } from '../properties/settings.js';

/** `count` details with `code` on fields `<prefix>0`, `<prefix>1`, … */
function details(count: number, code: string = ErrorCode.TOO_LONG, prefix = 'f'): IssueDetail[] {
  return Array.from({ length: count }, (_, index) => ({ field: `${prefix}${String(index)}`, code }));
}

const unknown = (count: number, prefix = 'k'): IssueDetail[] => details(count, ErrorCode.UNKNOWN_FIELD, prefix);

describe('capUnknownFields', () => {
  describe('accepts: up to MAX_UNKNOWN_FIELDS as they are', () => {
    it.each([0, 1, MAX_UNKNOWN_FIELDS])('%i unknown fields', (count) => {
      const input = [...details(2), ...unknown(count)];
      expect(capUnknownFields(input)).toStrictEqual(input);
    });

    it('returns a new array', () => {
      const input = unknown(1);
      expect(capUnknownFields(input)).not.toBe(input);
    });
  });

  describe('rejects: past MAX_UNKNOWN_FIELDS, one summary after the last one kept', () => {
    it('21 unknown fields', () => {
      expect(capUnknownFields(unknown(21))).toStrictEqual([
        ...unknown(20),
        { field: null, code: ErrorCode.TOO_MANY_UNKNOWN_FIELDS, params: { max: 20, count: 21 } },
      ]);
    });

    it('other details keep their place, before and after', () => {
      const input = [...details(1, ErrorCode.REQUIRED, 'a'), ...unknown(25), ...details(1, ErrorCode.TOO_LONG, 'z')];
      expect(capUnknownFields(input)).toStrictEqual([
        { field: 'a0', code: ErrorCode.REQUIRED },
        ...unknown(20),
        { field: null, code: ErrorCode.TOO_MANY_UNKNOWN_FIELDS, params: { max: 20, count: 25 } },
        { field: 'z0', code: ErrorCode.TOO_LONG },
      ]);
    });
  });

  describe('edge cases', () => {
    it('unknown fields spread between other details: the summary follows the 20th', () => {
      const input = [...unknown(10, 'a'), ...details(1), ...unknown(15, 'b')];
      expect(capUnknownFields(input)).toStrictEqual([
        ...unknown(10, 'a'),
        { field: 'f0', code: ErrorCode.TOO_LONG },
        ...unknown(10, 'b'),
        { field: null, code: ErrorCode.TOO_MANY_UNKNOWN_FIELDS, params: { max: 20, count: 25 } },
      ]);
    });
  });
});

describe('capIssues', () => {
  describe('accepts: up to MAX_ISSUES as they are', () => {
    it.each([0, 1, MAX_ISSUES])('%i details', (count) => {
      expect(capIssues(details(count))).toStrictEqual(details(count));
    });
  });

  describe('rejects: past MAX_ISSUES, one TOO_MANY_ISSUES at the end', () => {
    it.each([MAX_ISSUES + 1, 10_000])('%i details', (count) => {
      expect(capIssues(details(count))).toStrictEqual([
        ...details(MAX_ISSUES),
        { field: null, code: ErrorCode.TOO_MANY_ISSUES, params: { max: MAX_ISSUES, count } },
      ]);
    });
  });

  describe('edge cases', () => {
    it('the caps are 20 unknown fields and 100 details', () => {
      expect([MAX_UNKNOWN_FIELDS, MAX_ISSUES]).toStrictEqual([20, 100]);
    });

    it('after capUnknownFields, the unknown-field summary counts as one detail', () => {
      const capped = capIssues(capUnknownFields([...unknown(50), ...details(80)]));
      expect(capped).toHaveLength(MAX_ISSUES + 1);
      expect(capped.slice(19, 22)).toStrictEqual([
        { field: 'k19', code: ErrorCode.UNKNOWN_FIELD },
        { field: null, code: ErrorCode.TOO_MANY_UNKNOWN_FIELDS, params: { max: 20, count: 50 } },
        { field: 'f0', code: ErrorCode.TOO_LONG },
      ]);
      expect(capped.at(-1)).toStrictEqual({
        field: null,
        code: ErrorCode.TOO_MANY_ISSUES,
        params: { max: MAX_ISSUES, count: 101 },
      });
    });
  });
});

describe('capUnknownFields + capIssues: properties', () => {
  const detail = fc.record({
    field: fc.oneof(fc.constant(null), fc.string({ maxLength: 4 })),
    code: fc.constantFrom(ErrorCode.UNKNOWN_FIELD, ErrorCode.TOO_LONG, ErrorCode.REQUIRED, 'MY_CODE'),
  });
  const { numRuns, seed } = propertyOptions(200, 70);
  const isUnknown = (d: IssueDetail): boolean => d.code === ErrorCode.UNKNOWN_FIELD;

  it('UNKNOWN_FIELD details are capped and summed up; every other detail is kept in order', () => {
    fc.assert(
      fc.property(fc.array(detail, { maxLength: 400 }), (input) => {
        const unknownCount = input.filter(isUnknown).length;
        const capped = capUnknownFields(input);
        expect(capped.filter(isUnknown)).toEqual(input.filter(isUnknown).slice(0, MAX_UNKNOWN_FIELDS));
        expect(capped.filter((d) => !isUnknown(d) && d.code !== ErrorCode.TOO_MANY_UNKNOWN_FIELDS)).toEqual(
          input.filter((d) => !isUnknown(d)),
        );
        const summaries = capped.filter((d) => d.code === ErrorCode.TOO_MANY_UNKNOWN_FIELDS);
        const params = { max: MAX_UNKNOWN_FIELDS, count: unknownCount };
        expect(summaries).toEqual(
          unknownCount > MAX_UNKNOWN_FIELDS ? [{ field: null, code: ErrorCode.TOO_MANY_UNKNOWN_FIELDS, params }] : [],
        );
      }),
      { numRuns, seed },
    );
  });

  it('a body never holds more than MAX_ISSUES details plus one TOO_MANY_ISSUES that counts them all', () => {
    fc.assert(
      fc.property(fc.array(detail, { maxLength: 400 }), (input) => {
        const details = capUnknownFields(input);
        const capped = capIssues(details);
        if (details.length <= MAX_ISSUES) {
          expect(capped).toEqual(details);
          return;
        }
        const params = { max: MAX_ISSUES, count: details.length };
        expect(capped).toEqual([
          ...details.slice(0, MAX_ISSUES),
          { field: null, code: ErrorCode.TOO_MANY_ISSUES, params },
        ]);
      }),
      { numRuns, seed: seed + 1 },
    );
  });
});
