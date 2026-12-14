import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { echo, fieldPath, MAX_ECHO_LENGTH, MAX_FIELD_LENGTH } from '../../src/core/field-path.js';
import { propertyOptions } from '../properties/settings.js';

/** `numRuns` and `seed` only: the shared helper's full `Parameters<never>` does not fit a typed property. */
function runs(defaultRuns: number, offset: number): { numRuns?: number; seed?: number } {
  const { numRuns, seed } = propertyOptions(defaultRuns, offset);
  return { numRuns, seed };
}

describe('echo', () => {
  describe('accepts: text kept as it is', () => {
    it.each(['', 'company', 'a.0.b', 'নাম', '😀', 'é', 'x'.repeat(100)])('%j', (text) => {
      expect(echo(text)).toBe(text);
    });
  });

  describe('rejects: unsafe characters escaped', () => {
    it.each<[string, string, string]>([
      ['NUL', '\u0000', '\\u0000'],
      ['a newline', 'a\nb', 'a\\u000ab'],
      ['a carriage return', '\r', '\\u000d'],
      ['ESC', '\u001b[31m', '\\u001b[31m'],
      ['DEL', '\u007f', '\\u007f'],
      ['a C1 control', '\u0085', '\\u0085'],
      ['a line separator', ' ', '\\u2028'],
      ['a paragraph separator', ' ', '\\u2029'],
      ['a right-to-left override', '‮', '\\u202e'],
      ['a first strong isolate', '⁨', '\\u2068'],
      ['a left-to-right mark (LRM)', 'a\u200eb', 'a\\u200eb'],
      ['a right-to-left mark (RLM)', '\u200f', '\\u200f'],
      ['an Arabic letter mark (ALM)', '\u061c', '\\u061c'],
      ['a lone high surrogate', 'a\ud83db', 'a\\ud83db'],
      ['a lone low surrogate', '\ude00', '\\ude00'],
      ['a low surrogate before a high one (not a pair)', '\ude00\ud83d', '\\ude00\\ud83d'],
    ])('%s', (_title, text, escaped) => {
      expect(echo(text)).toBe(escaped);
    });
  });

  describe('edge cases: at most 100 characters', () => {
    it.each<[string, string, string]>([
      ['101 characters', 'x'.repeat(101), `${'x'.repeat(99)}…`],
      ['a million characters', 'y'.repeat(1_000_000), `${'y'.repeat(99)}…`],
      // A cut never splits an escape it wrote: 16 whole escapes (96 characters), then `…`.
      ['escapes that grow past 100', '\n'.repeat(50), `${'\\u000a'.repeat(16)}…`],
      ['an escape that would end at 101', `${'x'.repeat(97)}\nyyyyy`, `${'x'.repeat(97)}…`],
      ['an escape that ends at exactly 100', `${'x'.repeat(94)}\n`, `${'x'.repeat(94)}\\u000a`],
      // A cut never splits a surrogate pair: the emoji would end at 100, with no room for `…`.
      ['an emoji across the cut', `${'x'.repeat(98)}😀y`, `${'x'.repeat(98)}…`],
      ['an emoji that ends at exactly 100', `${'x'.repeat(98)}😀`, `${'x'.repeat(98)}😀`],
      ['emoji only', '😀'.repeat(60), `${'😀'.repeat(49)}…`],
    ])('%s', (_title, text, result) => {
      expect(echo(text)).toBe(result);
      expect(echo(text).length).toBeLessThanOrEqual(100);
      // No lone surrogate (in `u` mode the class matches only unpaired ones).
      expect(echo(text)).not.toMatch(/[\ud800-\udfff]/u);
    });
  });

  describe('edge cases: a cut never splits a user-perceived character', () => {
    const family = '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}'; // 8 units
    const flag = '\u{1f1e7}\u{1f1e9}'; // 4 units
    const keycap = '1\ufe0f\u20e3'; // 3 units
    const thumbsUp = '\u{1f44d}\u{1f3fd}'; // 4 units
    it.each<[string, string, string]>([
      ['a ZWJ family across the cut', `${'x'.repeat(95)}${family}`, `${'x'.repeat(95)}…`],
      ['a flag across the cut', `${'x'.repeat(97)}${flag}`, `${'x'.repeat(97)}…`],
      ['a keycap across the cut', `${'x'.repeat(98)}${keycap}`, `${'x'.repeat(98)}…`],
      ['a skin-tone emoji across the cut', `${'x'.repeat(97)}${thumbsUp}`, `${'x'.repeat(97)}…`],
      ['a letter with combining marks across the cut', `${'x'.repeat(97)}e\u0301\u0301\u0301`, `${'x'.repeat(97)}…`],
      ['a ZWJ family that ends at exactly 100', `${'x'.repeat(92)}${family}`, `${'x'.repeat(92)}${family}`],
      ['one character longer than the limit', `e${'\u0301'.repeat(1000)}`, '…'],
    ])('%s', (_title, text, result) => {
      expect(echo(text)).toBe(result);
    });

    it('without Intl.Segmenter (older browsers), cuts by code point and still never splits a surrogate pair', async () => {
      vi.resetModules();
      vi.stubGlobal('Intl', Object.assign(Object.create(Intl) as object, { Segmenter: undefined }));
      try {
        const fallback = await import('../../src/core/field-path.js');
        expect(fallback.echo(`${'x'.repeat(98)}\u{1f600}y`)).toBe(`${'x'.repeat(98)}…`);
        expect(fallback.echo(`${'x'.repeat(97)}${flag}`)).toBe(`${'x'.repeat(97)}\u{1f1e7}…`);
      } finally {
        vi.unstubAllGlobals();
        vi.resetModules();
      }
    });
  });
});

describe('fieldPath', () => {
  describe('accepts: segments joined with dots', () => {
    it.each<[string, PropertyKey[], string]>([
      ['one key', ['company'], 'company'],
      ['keys and indexes', ['experience', 2, 'bullets', 0], 'experience.2.bullets.0'],
      ['Bangla and emoji kept', ['নাম', '😀'], 'নাম.😀'],
      ['a key of exactly the limit', ['x'.repeat(MAX_ECHO_LENGTH)], 'x'.repeat(MAX_ECHO_LENGTH)],
    ])('%s', (_title, segments, field) => {
      expect(fieldPath(segments)).toBe(field);
    });
  });

  describe('rejects: client-sent segments escaped and cut, each on its own', () => {
    it.each<[string, PropertyKey[], string]>([
      ['a newline in a key', ['tags', 'a\nb'], 'tags.a\\u000ab'],
      ['a bidi override in a key', ['‮evil', 0], '\\u202eevil.0'],
      ['two long keys', ['x'.repeat(101), 'y'.repeat(200)], `${'x'.repeat(99)}….${'y'.repeat(99)}…`],
      ['a symbol', [Symbol('s\n')], 'Symbol(s\\u000a)'],
    ])('%s', (_title, segments, field) => {
      expect(fieldPath(segments)).toBe(field);
    });
  });

  describe('edge cases', () => {
    it('the root (no segments) is null', () => {
      expect(fieldPath([])).toBeNull();
    });

    it.each<[string, PropertyKey[], string]>([
      ['a numeric-looking string key', ['0'], '0'],
      ['a negative and a fractional number', [-1, 1.5], '-1.1.5'],
      ['a prototype key', ['__proto__', 'constructor'], '__proto__.constructor'],
    ])('%s', (_title, segments, field) => {
      expect(fieldPath(segments)).toBe(field);
    });
  });

  describe('edge cases: keys the path syntax uses are written in brackets', () => {
    it.each<[string, PropertyKey[], string]>([
      ['an empty key', [''], '[""]'],
      ['an empty key under a field', ['a', ''], 'a[""]'],
      ['an empty key before a field', ['', 'b'], '[""].b'],
      ['a dotted key', ['b.c'], '["b.c"]'],
      ['a dotted record key (not the same as b → c)', ['meta', 'b.c', 0], 'meta["b.c"].0'],
      ['brackets', ['a[0]'], '["a[0]"]'],
      ['a closing bracket', ['a]'], '["a]"]'],
      ['quotes, escaped', ['say "hi"'], '["say \\"hi\\""]'],
      ['a backslash, escaped', ['a\\u000a'], '["a\\\\u000a"]'],
      ['an ellipsis, escaped (a bare one marks a cut)', ['wait…'], '["wait\\u2026"]'],
      ['a control character in a bracketed key', ['a.b\n'], '["a.b\\u000a"]'],
      ['two bracketed keys in a row', ['', ''], '[""][""]'],
      ['a symbol with a dot', [Symbol('a.b')], '["Symbol(a.b)"]'],
      ['a long bracketed key, cut inside the quotes', ['.'.repeat(150)], `["${'.'.repeat(99)}…"]`],
      ['a long key of quotes, cut between escapes', ['"'.repeat(60)], `["${'\\"'.repeat(49)}…"]`],
    ])('%s', (_title, segments, field) => {
      expect(fieldPath(segments)).toBe(field);
    });

    it('a dotted key and a nested path give different fields', () => {
      expect(fieldPath(['b.c'])).not.toBe(fieldPath(['b', 'c']));
    });
  });

  describe('edge cases: the whole field is at most 300 characters', () => {
    const long = (char: string): string => char.repeat(MAX_ECHO_LENGTH);
    it.each<[string, PropertyKey[], string]>([
      [
        'exactly 300 characters, kept',
        [long('a'), long('b'), 'c'.repeat(98)],
        `${long('a')}.${long('b')}.${'c'.repeat(98)}`,
      ],
      [
        '301 characters: the last segment is dropped',
        [long('a'), long('b'), 'c'.repeat(99)],
        `${long('a')}.${long('b')}.…`,
      ],
      [
        'a segment that would leave no room for the ellipsis is dropped too',
        [long('a'), long('b'), 'c'.repeat(97), 'd'],
        `${long('a')}.${long('b')}.…`,
      ],
      [
        'one cut segment and the rest',
        [long('a').repeat(2), long('b'), long('c'), 'd'],
        `${'a'.repeat(99)}….${long('b')}.…`,
      ],
      [
        'a bracketed segment takes no dot: 299 characters, kept',
        [long('a'), long('b'), '.'.repeat(94)],
        `${long('a')}.${long('b')}["${'.'.repeat(94)}"]`,
      ],
      [
        'a bracketed segment that passes 300 is dropped',
        [long('a'), long('b'), '.'.repeat(96)],
        `${long('a')}.${long('b')}.…`,
      ],
      ['512 index segments (2 x maxDepth 256)', Array.from({ length: 512 }, () => 0), `${'0.'.repeat(148)}0.…`],
      [
        'long keys at every level',
        Array.from({ length: 512 }, () => 'k'.repeat(1000)),
        `${'k'.repeat(99)}….${'k'.repeat(99)}….…`,
      ],
    ])('%s', (_title, segments, field) => {
      const result = fieldPath(segments);
      expect(result).toBe(field);
      expect(result?.length).toBeLessThanOrEqual(MAX_FIELD_LENGTH);
    });

    it('the cap is 300', () => {
      expect(MAX_FIELD_LENGTH).toBe(300);
    });
  });
});

/** Any UTF-16 unit, lone surrogates and controls included: what a client may send as a key. */
const anyUnit = fc.integer({ min: 0, max: 0xffff }).map((code) => String.fromCharCode(code));
const clientText = fc.oneof(
  fc.string({ unit: 'grapheme', maxLength: 150 }),
  fc.string({ unit: anyUnit, maxLength: 150 }),
  fc.string({ unit: fc.constantFrom('.', '[', ']', '"', '\\', '…', '\n', '‍', '\u{1f468}', 'a'), maxLength: 120 }),
);

const UNSAFE_RAW =
  // eslint-disable-next-line no-control-regex -- the characters echo must never leave raw
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]|[\ud800-\udfff]/u;
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** The reference: the whole text split into user-perceived characters, each escaped like `echo`. */
function escapedGraphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), ({ segment }) =>
    Array.from(segment, (character) =>
      UNSAFE_RAW.test(character) ? `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}` : character,
    ).join(''),
  );
}

/** Reads a field back into its segments (indexes as their digits), following the syntax `fieldPath` documents. */
function parseField(field: string): string[] {
  const segments: string[] = [];
  let at = 0;
  while (at < field.length) {
    if (segments.length > 0 && field[at] === '.') at += 1;
    if (field[at] === '[') {
      const match = /^\["((?:[^"\\]|\\.)*)"\]/su.exec(field.slice(at));
      if (!match) throw new Error(`bad bracket at ${String(at)} in ${field}`);
      segments.push(JSON.parse(`"${match[1] ?? ''}"`) as string);
      at += match[0].length;
    } else {
      const plain = /^[^.[]*/u.exec(field.slice(at))?.[0] ?? '';
      segments.push(plain.replace(/\\u([0-9a-f]{4})/g, (_all, hex: string) => String.fromCharCode(parseInt(hex, 16))));
      at += plain.length;
    }
  }
  return segments;
}

describe('cost (VERIFY6-security L2)', () => {
  it('short keys with nothing to escape are never segmented; the rest still are', () => {
    const segment = vi.spyOn(Intl.Segmenter.prototype, 'segment');
    try {
      expect(fieldPath(['a', 1, 'k12345', 'b.c', '', 'নাম', '😀', 'x'.repeat(100)])).toBe(
        `a.1.k12345["b.c"][""].নাম.😀.${'x'.repeat(100)}`,
      );
      expect(echo('company')).toBe('company');
      expect(segment).not.toHaveBeenCalled();
      expect(echo('a\nb')).toBe('a\\u000ab');
      expect(fieldPath(['a"b'])).toBe('["a\\"b"]');
      expect(echo('x'.repeat(101))).toBe(`${'x'.repeat(99)}…`);
      expect(segment).toHaveBeenCalledTimes(3);
    } finally {
      segment.mockRestore();
    }
  });
});

describe('properties', () => {
  it('echo: at most 100 characters, nothing unsafe left raw, and a cut keeps whole escaped characters from the start', () => {
    fc.assert(
      fc.property(clientText, (text) => {
        const shown = echo(text);
        expect(shown.length).toBeLessThanOrEqual(MAX_ECHO_LENGTH);
        expect(shown).not.toMatch(UNSAFE_RAW);
        const pieces = escapedGraphemes(text);
        const whole = pieces.join('');
        if (whole.length <= MAX_ECHO_LENGTH) {
          expect(shown).toBe(whole);
          return;
        }
        let kept = '';
        for (const piece of pieces) {
          if (kept.length + piece.length > MAX_ECHO_LENGTH - 1) break;
          kept += piece;
        }
        expect(shown).toBe(`${kept}…`);
      }),
      runs(300, 101),
    );
  });

  it('fieldPath: an uncut field reads back to its segments, so two paths never share a field', () => {
    const segment = fc.oneof(
      fc.nat({ max: 999 }),
      fc.string({ unit: anyUnit, maxLength: 12 }),
      fc.string({ unit: fc.constantFrom('.', '[', ']', '"', '\\', '…', 'a', '0'), maxLength: 6 }),
    );
    fc.assert(
      fc.property(fc.array(segment, { minLength: 1, maxLength: 3 }), (segments) => {
        const field = fieldPath(segments);
        expect(field).not.toBeNull();
        // Short segments are never cut, so a bare or escaped-out `…` never appears.
        expect(field).not.toContain('…');
        expect(field).not.toMatch(UNSAFE_RAW);
        expect(parseField(field ?? '')).toEqual(segments.map(String));
      }),
      runs(300, 102),
    );
  });

  it('fieldPath: any path fits in 300 characters', () => {
    const segment = fc.oneof(fc.nat(), clientText);
    fc.assert(
      fc.property(fc.array(segment, { minLength: 1, maxLength: 40 }), (segments) => {
        expect(fieldPath(segments)?.length).toBeLessThanOrEqual(MAX_FIELD_LENGTH);
      }),
      runs(200, 103),
    );
  });
});
