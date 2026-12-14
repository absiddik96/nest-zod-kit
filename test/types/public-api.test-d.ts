import { describe, expectTypeOf, it } from 'vitest';
import type * as core from '../../src/core/index.js';
import {
  type AnyClass,
  type ClassTarget,
  type DtoClass,
  type DtoOptions,
  type DtoValidationError,
  type FieldOptions,
  ErrorCode,
  type IssueDetail,
  oneOf,
  type ParseOptions,
  type SchemaCarrier,
  type ValidationErrorBody,
} from '../../src/core/index.js';

describe('public types of nest-zod-kit/core', () => {
  it('ErrorCode is both the codes object and the union of its values', () => {
    expectTypeOf<ErrorCode>().toEqualTypeOf<(typeof ErrorCode)[keyof typeof ErrorCode]>();
    expectTypeOf(ErrorCode.TOO_MANY_ISSUES).toEqualTypeOf<'TOO_MANY_ISSUES'>();
    expectTypeOf<'REQUIRED'>().toExtend<ErrorCode>();
    expectTypeOf<'SALARY_RANGE'>().not.toExtend<ErrorCode>();
  });

  it('AnyClass takes any class, abstract or not; DtoClass is one', () => {
    expectTypeOf<abstract new () => object>().toExtend<AnyClass>();
    expectTypeOf<new (a: number, b: string) => { a: number }>().toExtend<AnyClass>();
    expectTypeOf<DtoClass>().toExtend<AnyClass>();
    expectTypeOf<() => void>().not.toExtend<AnyClass>();
  });

  it('ClassTarget is exported: any class, also one with a protected constructor', () => {
    class Guarded {
      protected constructor(readonly a: number) {}
    }
    expectTypeOf(Guarded).toExtend<ClassTarget<Guarded>>();
    expectTypeOf<core.ClassTarget<Guarded>>().toEqualTypeOf<ClassTarget<Guarded>>();
  });

  it('ValidationErrorBody is the VALIDATION_FAILED body', () => {
    expectTypeOf<ValidationErrorBody['error']['code']>().toEqualTypeOf<'VALIDATION_FAILED'>();
    expectTypeOf<ValidationErrorBody['error']['details']>().toEqualTypeOf<readonly IssueDetail[]>();
    expectTypeOf<ValidationErrorBody['error']['message']>().toEqualTypeOf<string | undefined>();
  });

  it('oneOf returns a SchemaCarrier, nameable from the entry', () => {
    class A {
      type!: 'a';
    }
    expectTypeOf(oneOf('type', [A])).toEqualTypeOf<SchemaCarrier<A>>();
  });

  it('DtoValidationError carries its details and DTO name', () => {
    expectTypeOf<DtoValidationError['details']>().toEqualTypeOf<readonly IssueDetail[]>();
    expectTypeOf<DtoValidationError['dto']>().toEqualTypeOf<string | undefined>();
  });

  it('the options of @Dto, of a field and of a parse are exported', () => {
    expectTypeOf<DtoOptions['maxDepth']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<DtoOptions>().toHaveProperty('description');
    expectTypeOf<FieldOptions['response']>().toEqualTypeOf<core.z.ZodType | undefined>();
    expectTypeOf<FieldOptions>().toHaveProperty('error');
    expectTypeOf<ParseOptions['maxDepth']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<ParseOptions>().toHaveProperty('errors');
  });

  it('internal pieces are not exported', () => {
    expectTypeOf<typeof core>().not.toHaveProperty('SCHEMA');
    expectTypeOf<typeof core>().not.toHaveProperty('isDtoValidationError');
    expectTypeOf<typeof core>().not.toHaveProperty('capIssues');
    expectTypeOf<typeof core>().not.toHaveProperty('fieldPath');
    expectTypeOf<typeof core>().not.toHaveProperty('parseWithDepth');
    expectTypeOf<typeof core>().not.toHaveProperty('DEFAULT_MAX_DEPTH');
    expectTypeOf<typeof core>().not.toHaveProperty('adaptRawSchema');
  });
});
