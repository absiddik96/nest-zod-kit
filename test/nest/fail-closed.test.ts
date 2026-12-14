import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { z } from '../../src/core/index.js';
import { missingSchemaErrorOf, missingSchemaMarker } from '../../src/nest/fail-closed.js';
import { MissingSchemaError } from '../../src/nest/index.js';
import type { StandardSchema } from '../../src/nest/validate.js';

type Converter = Record<'input' | 'output', (options: { target: string }) => unknown>;

const marker = missingSchemaMarker('@Body() (index 0, typed Object)', 'Jobs.create');

describe('missingSchemaMarker', () => {
  describe('accepts', () => {
    it('missingSchemaErrorOf → a MissingSchemaError naming the argument and the handler', () => {
      const error = missingSchemaErrorOf(marker);
      expect(error).toBeInstanceOf(MissingSchemaError);
      expect([error?.arg, error?.handler]).toStrictEqual(['@Body() (index 0, typed Object)', 'Jobs.create']);
    });

    it('missingSchemaErrorOf → a new error each time (its own stack)', () => {
      expect(missingSchemaErrorOf(marker)).not.toBe(missingSchemaErrorOf(marker));
    });

    it('is a Standard Schema of its own vendor, documented as any value', () => {
      const standard = marker['~standard'] as StandardSchema['~standard'] & { jsonSchema: Converter };
      expect([standard.version, standard.vendor]).toEqual([1, 'nest-zod-kit']);
      expect(standard.jsonSchema.input({ target: 'openapi-3.0' })).toEqual({});
      expect(standard.jsonSchema.output({ target: 'draft-2020-12' })).toEqual({});
    });
  });

  describe('rejects', () => {
    it('validating it (another Standard Schema pipe) → MissingSchemaError naming the handler and argument', () => {
      expect(() => marker['~standard'].validate({ any: 'thing' })).toThrow(
        new MissingSchemaError('@Body() (index 0, typed Object)', 'Jobs.create'),
      );
    });
  });
});

describe('missingSchemaErrorOf', () => {
  describe('rejects', () => {
    it.each<[string, unknown]>([
      ['a zod schema', z.string()],
      ['a look-alike Standard Schema', { '~standard': { version: 1, vendor: 'nest-zod-kit', validate: () => ({}) } }],
      ['undefined', undefined],
      ['null', null],
      ['a string', 'marker'],
    ])('%s → undefined', (_title, schema) => {
      expect(missingSchemaErrorOf(schema)).toBeUndefined();
    });
  });

  describe('edge cases', () => {
    it('two markers for the same argument are two markers, each recognized', () => {
      const again = missingSchemaMarker('@Body() (index 0, typed Object)', 'Jobs.create');
      expect([again === marker, missingSchemaErrorOf(again)?.handler]).toEqual([false, 'Jobs.create']);
    });

    it('a copy of a marker is not a marker', () => {
      expect(missingSchemaErrorOf({ ...marker })).toBeUndefined();
    });
  });
});
