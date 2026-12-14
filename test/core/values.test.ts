import { describe, expect, it } from 'vitest';
import { blankToNull, blankToUndefined, isBlank, isObject, isRecord, trimString } from '../../src/core/values.js';

const date = new Date(0);
const list: unknown[] = [];
const object = {};

/** Values no helper treats as blank. */
const notBlank: [string, unknown][] = [
  ['"a"', 'a'],
  ['" a "', ' a '],
  ['0', 0],
  ['NaN', Number.NaN],
  ['false', false],
  ['0n', 0n],
  ['[]', list],
  ['{}', object],
  ['a Date', date],
  ['"০" (Bangla zero)', '০'],
  ['a letter between zero-width spaces', '​a​'],
  ['an emoji joined by a zero-width joiner', '👩‍💻'],
  ['a combining mark alone', '́'],
  ['a soft hyphen', '­'],
];

/** Strings `String.prototype.trim` empties. */
const whitespaceStrings: [string, string][] = [
  ['""', ''],
  ['" "', ' '],
  ['"\\t\\n\\r"', '\t\n\r'],
  ['NBSP', ' '],
  ['ideographic space', '　'],
  ['line separator', ' '],
  ['BOM', '﻿'],
];

/** Invisible characters `trim` keeps, but a user cannot see either. */
const invisibleStrings: [string, string][] = [
  ['zero-width space', '​'],
  ['zero-width non-joiner', '‌'],
  ['zero-width joiner', '‍'],
  ['word joiner', '⁠'],
  ['a mix with spaces', ' ​\t⁠ ﻿‌‍ '],
];

const blankStrings = [...whitespaceStrings, ...invisibleStrings];

describe('isBlank', () => {
  describe('accepts (blank)', () => {
    it.each<[string, unknown]>([['undefined', undefined], ['null', null], ...blankStrings])(
      '%s → true',
      (_label, value) => {
        expect(isBlank(value)).toBe(true);
      },
    );
  });

  describe('rejects (not blank)', () => {
    it.each(notBlank)('%s → false', (_label, value) => {
      expect(isBlank(value)).toBe(false);
    });
  });

  describe('edge cases', () => {
    it('a very long blank string', () => {
      expect(isBlank(' ​'.repeat(100_000))).toBe(true);
    });

    it('a very long string with one visible character at the end', () => {
      expect(isBlank(`${' '.repeat(100_000)}x`)).toBe(false);
    });
  });
});

describe('blankToNull', () => {
  describe('accepts (turns into null)', () => {
    it.each(blankStrings)('%s → null', (_label, value) => {
      expect(blankToNull(value)).toBeNull();
    });
  });

  describe('rejects (leaves unchanged)', () => {
    it.each<[string, unknown]>([['undefined', undefined], ['null', null], ...notBlank])(
      '%s → unchanged',
      (_label, value) => {
        expect(blankToNull(value)).toBe(value);
      },
    );
  });
});

describe('blankToUndefined', () => {
  describe('accepts (turns into undefined)', () => {
    it.each<[string, unknown]>([['null', null], ...blankStrings])('%s → undefined', (_label, value) => {
      expect(blankToUndefined(value)).toBeUndefined();
    });
  });

  describe('rejects (leaves unchanged)', () => {
    it.each<[string, unknown]>([['undefined', undefined], ...notBlank])('%s → unchanged', (_label, value) => {
      expect(blankToUndefined(value)).toBe(value);
    });
  });
});

describe('trimString', () => {
  describe('accepts', () => {
    it.each<[string, string, string]>([
      ['spaces', '  a b  ', 'a b'],
      ['tabs and newlines', '\t a \n', 'a'],
      ['blank', '   ', ''],
      ['Bangla', ' বাংলা ', 'বাংলা'],
      ['emoji', ' 👍🏽 ', '👍🏽'],
      ['already trimmed', 'a', 'a'],
    ])('%s → trimmed', (_label, value, expected) => {
      expect(trimString(value)).toBe(expected);
    });
  });

  describe('rejects (leaves unchanged)', () => {
    it.each<[string, unknown]>([
      ['undefined', undefined],
      ['null', null],
      ['a number', 1],
      ['an array of strings', [' a ']],
      ['an object', object],
    ])('%s → unchanged', (_label, value) => {
      expect(trimString(value)).toBe(value);
    });
  });

  describe('edge cases', () => {
    it('a very long string', () => {
      expect(trimString(` ${'x'.repeat(100_000)} `)).toHaveLength(100_000);
    });

    it('zero-width characters are not trimmed (only whitespace is)', () => {
      expect(trimString('​a​')).toBe('​a​');
    });
  });
});

describe('isRecord', () => {
  describe('accepts', () => {
    it.each<[string, unknown]>([
      ['{}', {}],
      ['an object with fields', { a: 1 }],
      ['an object without a prototype', Object.create(null) as object],
      ['a class instance', date],
    ])('%s → true', (_label, value) => {
      expect(isRecord(value)).toBe(true);
    });
  });

  describe('rejects', () => {
    it.each<[string, unknown]>([
      ['undefined', undefined],
      ['null', null],
      ['an array', list],
      ['a string', 'a'],
      ['a number', 1],
      ['a function', () => undefined],
    ])('%s → false', (_label, value) => {
      expect(isRecord(value)).toBe(false);
    });
  });

  describe('edge cases', () => {
    it('an object with a __proto__ key', () => {
      expect(isRecord(JSON.parse('{"__proto__":{"a":1}}'))).toBe(true);
    });
  });
});

describe('isObject', () => {
  describe('accepts', () => {
    it.each<[string, unknown]>([
      ['{}', {}],
      ['an array', list],
      ['an object without a prototype', Object.create(null) as object],
      ['a class instance', date],
    ])('%s → true', (_label, value) => {
      expect(isObject(value)).toBe(true);
    });
  });

  describe('rejects', () => {
    it.each<[string, unknown]>([
      ['undefined', undefined],
      ['null', null],
      ['a string', 'a'],
      ['a number', 1],
      ['a boolean', true],
      ['a symbol', Symbol('s')],
      ['a function', () => undefined],
    ])('%s → false', (_label, value) => {
      expect(isObject(value)).toBe(false);
    });
  });

  describe('edge cases', () => {
    it('a boxed string is an object', () => {
      expect(isObject(Object('a'))).toBe(true);
    });
  });
});
