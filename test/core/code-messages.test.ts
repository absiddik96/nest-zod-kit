import { afterEach, describe, expect, it, vi } from 'vitest';
import { decoratorMessages, registerCodeMessage } from '../../src/core/code-messages.js';

describe('registerCodeMessage / decoratorMessages', () => {
  describe('accepts', () => {
    it.each<[string, string, string | Record<string, string>]>([
      ['a plain message', 'CODES_PLAIN', 'Plain'],
      ['messages per locale', 'CODES_LOCALES', { en: 'Wrong', bn: 'ভুল' }],
    ])('%s', (_label, code, message) => {
      registerCodeMessage(code, message);
      expect(decoratorMessages().get(code)).toEqual(message);
    });

    it('the same message twice, even as a new object', () => {
      registerCodeMessage('CODES_TWICE', { en: 'A' });
      expect(() => {
        registerCodeMessage('CODES_TWICE', { en: 'A' });
      }).not.toThrow();
    });
  });

  describe('rejects', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    it.each<[string, string | Record<string, string>, string | Record<string, string>]>([
      ['another text', 'A', 'B'],
      ['another locale map', { en: 'A' }, { en: 'A', bn: 'আ' }],
      ['a string then a map', 'A', { en: 'A' }],
    ])('%s for a known code, in production', (_label, first, second) => {
      vi.stubEnv('NODE_ENV', 'production');
      const code = `CODES_CONFLICT_${_label.replaceAll(' ', '_').toUpperCase()}`;
      registerCodeMessage(code, first);
      expect(() => {
        registerCodeMessage(code, second);
      }).toThrow(`nest-zod-kit: code '${code}' was given two different messages.`);
      expect(decoratorMessages().get(code)).toEqual(first);
    });

    it('outside production, a different message replaces the known one with a warning (hot reload)', () => {
      vi.stubEnv('NODE_ENV', 'development');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      registerCodeMessage('CODES_HOT', { en: 'a must not exceed b' });
      registerCodeMessage('CODES_HOT', { en: 'a must not exceed b' });
      expect(warn).not.toHaveBeenCalled();
      registerCodeMessage('CODES_HOT', { en: 'a must be at most b' });
      expect(decoratorMessages().get('CODES_HOT')).toEqual({ en: 'a must be at most b' });
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        "nest-zod-kit: code 'CODES_HOT' was given another message (hot reload?); the new one is used. In production two different messages for one code are an error.",
      );
    });
  });

  describe('edge cases', () => {
    it('a code nobody registered has no message', () => {
      expect(decoratorMessages().get('CODES_NEVER_REGISTERED')).toBeUndefined();
    });

    it('a code named like an Object.prototype key is stored as its own entry', () => {
      registerCodeMessage('constructor', 'Own');
      expect(decoratorMessages().get('constructor')).toBe('Own');
    });
  });
});
