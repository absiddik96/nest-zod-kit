import { describe, expect, it } from 'vitest';
import {
  attributeOf,
  GENERIC_LABEL,
  genericLabel,
  labelKeys,
  labelLocales,
  own,
} from '../../../src/core/messages/labels.js';

describe('labelKeys', () => {
  describe('accepts', () => {
    it.each<[string, string[]]>([
      ['email', ['email']],
      ['salary.max', ['salary.max', 'max']],
      ['tags.0', ['tags.0', 'tags']],
      ['addrs.0.city', ['addrs.0.city', 'city']],
      ['a.0.1', ['a.0.1', 'a']],
      ['meta["x"].title', ['meta["x"].title', 'title']],
    ])('%s → %j', (field, expected) => {
      expect(labelKeys(field)).toEqual(expected);
    });
  });

  describe('rejects: a last segment that is not a plain key has no label of its own', () => {
    it.each([
      'meta["a.title"]',
      '["b"]',
      'title["x"]',
      'meta["x"].0',
      'a\\u000atitle',
      'x.a\\u000atitle',
      'experience.…',
      'x.abc…',
    ])('%s', (field) => {
      expect(labelKeys(field)).toEqual([field]);
    });
  });

  describe('edge cases', () => {
    it.each<[string, string[]]>([
      ['0', ['0']],
      ['0.1', ['0.1']],
      ['.', ['.']],
      ['a.', ['a.']],
    ])('%j → %j', (field, expected) => {
      expect(labelKeys(field)).toEqual(expected);
    });
  });
});

describe('labelLocales', () => {
  describe('accepts', () => {
    it.each<[string, string[], string[]]>([
      ['bn', ['bn-BD', 'bn', 'en'], ['bn-BD', 'bn']],
      ['bn-BD', ['bn-BD', 'bn', 'en'], ['bn-BD', 'bn']],
      ['en', ['bn-BD', 'bn', 'en'], ['en']],
      ['bn', ['bn_BD', 'bn', 'en'], ['bn_BD', 'bn']],
      ['zh', ['zh-Hant-TW', 'zh-Hant', 'zh', 'en'], ['zh-Hant-TW', 'zh-Hant', 'zh']],
    ])('a template in %s for the chain %j → %j', (locale, chain, expected) => {
      expect(labelLocales(locale, chain)).toEqual(expected);
    });
  });

  describe('edge cases', () => {
    it('a language is not the prefix of a longer language code', () => {
      expect(labelLocales('b', ['bn', 'b'])).toEqual(['b']);
    });
  });
});

describe('attributeOf / genericLabel', () => {
  const attributes = { bn: { f: 'নাম', '*': 'ঘর' }, 'bn-BD': { f: 'নামটি' }, fr: { '*': 'Ce champ' } };

  describe('accepts', () => {
    it.each<[string | null, string[], string]>([
      ['f', ['bn-BD', 'bn'], 'নামটি'],
      ['f', ['bn'], 'নাম'],
      ['g', ['bn-BD', 'bn'], 'ঘর'],
      [null, ['bn'], 'ঘর'],
      ['f', ['en'], 'This field'],
      ['f', ['fr-CA', 'fr'], 'Ce champ'],
      ['x.f', ['bn'], 'নাম'],
    ])('%s in %j → %s', (field, locales, expected) => {
      expect(attributeOf(field, locales, attributes)).toBe(expected);
    });
  });

  describe('rejects', () => {
    it('a locale with neither a label nor a generic one has none', () => {
      expect(attributeOf('f', ['fr'], undefined)).toBeUndefined();
      expect(genericLabel(['fr', 'de'], {})).toBeUndefined();
    });
  });

  describe('edge cases', () => {
    it("the given '*' beats the built-in generic label of a later locale", () => {
      expect(genericLabel(['fr', 'en'], attributes)).toBe('Ce champ');
      expect(genericLabel(['de', 'en'], attributes)).toBe('This field');
      expect(GENERIC_LABEL).toBe('*');
    });

    it.each<[unknown, string]>([
      [{ a: 'x' }, 'x'],
      [{ a: 1 }, ''],
      [Object.create({ a: 'inherited' }), ''],
      ['a', ''],
      [null, ''],
    ])('own(%j, "a") reads own string values only', (record, expected) => {
      expect(own(record, 'a') ?? '').toBe(expected);
    });
  });
});
