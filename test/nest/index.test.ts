import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import * as nest from '../../src/nest/index.js';

describe('nest-zod-kit/nest', () => {
  describe('accepts', () => {
    it('exports exactly the public runtime API', () => {
      expect(Object.keys(nest).sort()).toStrictEqual([
        'DtoValidationFilter',
        'DtoValidationHttpException',
        'MissingReturnsError',
        'MissingSchemaError',
        'NEST_ZOD_BINDER',
        'NEST_ZOD_OPTIONS',
        'NestZodModule',
        'Returns',
        'ReturnsMismatchError',
        'ZodValidationPipe',
        'createOpenApiDocument',
        'fieldError',
        'validationFilter',
      ]);
    });
  });

  describe('rejects', () => {
    it.each([
      'ReturnsInterceptor',
      'buildErrorBody',
      'getReturns',
      'ResponseAllowlistInterceptor',
      'runInRequestScope',
      'sendOverWs',
    ])('%s is internal', (name) => {
      expect(Object.keys(nest)).not.toContain(name);
    });
  });
});
