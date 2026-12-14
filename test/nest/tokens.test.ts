import { describe, expect, it } from 'vitest';
import { LOGGER_CONTEXT, NEST_ZOD_BINDER, NEST_ZOD_OPTIONS, RETURNS_METADATA } from '../../src/nest/tokens.js';

describe('tokens', () => {
  describe('accepts', () => {
    it.each<[string, symbol, string]>([
      ['NEST_ZOD_OPTIONS', NEST_ZOD_OPTIONS, 'nest-zod-kit.options'],
      ['NEST_ZOD_BINDER', NEST_ZOD_BINDER, 'nest-zod-kit.binder'],
      ['RETURNS_METADATA', RETURNS_METADATA, 'nest-zod-kit.returns'],
    ])('%s is the registered symbol %s, so two copies of the package share it', (_name, token, key) => {
      expect(token).toBe(Symbol.for(key));
    });

    it('the logger context names the package', () => {
      expect(LOGGER_CONTEXT).toBe('nest-zod-kit');
    });
  });

  describe('edge cases', () => {
    it('every token is different', () => {
      expect(new Set([NEST_ZOD_OPTIONS, NEST_ZOD_BINDER, RETURNS_METADATA]).size).toBe(3);
    });
  });
});
