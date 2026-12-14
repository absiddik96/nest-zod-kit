import { describe, expect, it } from 'vitest';
import { type NestZodModuleOptions, resolveOptions, type ResolvedNestZodOptions } from '../../src/nest/options.js';
import { DEFAULT_OPTIONS } from './fixtures.js';

describe('resolveOptions', () => {
  describe('accepts', () => {
    it.each<[string, NestZodModuleOptions | undefined]>([
      ['no options', undefined],
      ['empty options', {}],
    ])('%s → defaults', (_title, options) => {
      expect(resolveOptions(options)).toEqual(DEFAULT_OPTIONS);
    });

    it.each<[string, NestZodModuleOptions, ResolvedNestZodOptions]>([
      ["errors: 'all'", { errors: 'all' }, { ...DEFAULT_OPTIONS, errors: 'all' }],
      ['status: 400', { status: 400 }, { ...DEFAULT_OPTIONS, status: 400 }],
      ['maxDepth: 1', { maxDepth: 1 }, { ...DEFAULT_OPTIONS, maxDepth: 1 }],
      ['maxDepth: 256', { maxDepth: 256 }, { ...DEFAULT_OPTIONS, maxDepth: 256 }],
      ['messages: {}', { messages: {} }, { ...DEFAULT_OPTIONS, messages: {} }],
      ['messages: false', { messages: false }, DEFAULT_OPTIONS],
      ["onMissingSchema: 'warn'", { onMissingSchema: 'warn' }, { ...DEFAULT_OPTIONS, onMissingSchema: 'warn' }],
      ["onMissingReturns: 'throw'", { onMissingReturns: 'throw' }, { ...DEFAULT_OPTIONS, onMissingReturns: 'throw' }],
      [
        "onMissingReturns: 'ignore'",
        { onMissingReturns: 'ignore' },
        { ...DEFAULT_OPTIONS, onMissingReturns: 'ignore' },
      ],
    ])('%s → overrides that default only', (_title, options, expected) => {
      expect(resolveOptions(options)).toEqual(expected);
    });
  });

  describe('rejects', () => {
    it.each<[string, unknown]>([
      ['0', 0],
      ['257', 257],
      ['-1', -1],
      ['1.5', 1.5],
      ['NaN', Number.NaN],
      ['Infinity', Number.POSITIVE_INFINITY],
      ["'32' (a string)", '32'],
      ['null', null],
    ])('maxDepth %s → throws, naming the option and the allowed range', (_title, maxDepth) => {
      expect(() => resolveOptions({ maxDepth } as NestZodModuleOptions)).toThrow(
        `nest-zod-kit: NestZodModule options: maxDepth must be a whole number from 1 to 256, got ${String(maxDepth)}.`,
      );
    });

    it.each<[string, unknown, string]>([
      [
        'defaultLocale: 5',
        { defaultLocale: 5 },
        "nest-zod-kit: messages.defaultLocale must be a locale string, such as 'en'.",
      ],
      [
        "defaultLocale: ''",
        { defaultLocale: '' },
        "nest-zod-kit: messages.defaultLocale must be a locale string, such as 'en'.",
      ],
      [
        "locales: 'en' (not a list)",
        { locales: 'en' },
        "nest-zod-kit: messages.locales must be a list of locale strings, such as ['en', 'bn'].",
      ],
    ])('messages %s → throws at setup (errors N2: never per request)', (_title, messages, message) => {
      expect(() => resolveOptions({ messages } as NestZodModuleOptions)).toThrow(message);
    });
  });

  describe('edge cases', () => {
    it('keeps exceptionFactory when given', () => {
      const exceptionFactory = () => new Error('x');
      const resolved = resolveOptions({ exceptionFactory });
      expect(resolved).toEqual({ ...DEFAULT_OPTIONS, exceptionFactory });
      expect(resolved.exceptionFactory).toBe(exceptionFactory);
    });

    it('has no exceptionFactory key when none is given', () => {
      expect(Object.keys(resolveOptions({}))).not.toContain('exceptionFactory');
    });

    it('status 0 is kept (only undefined falls back)', () => {
      expect(resolveOptions({ status: 0 }).status).toBe(0);
    });
  });
});
