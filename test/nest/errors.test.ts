import 'reflect-metadata';
import { HttpException, IntrinsicException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { describeArg, MissingReturnsError, MissingSchemaError, ReturnsMismatchError } from '../../src/nest/errors.js';
import { missingSchemaMessage } from './fixtures.js';

type ArgDescription = Parameters<typeof describeArg>[0];

const NO_TYPE = 'with no type information (compile with emitDecoratorMetadata)';

class Errors_Named {
  readonly kind = 'named';
}
const anonymous = (() =>
  class {
    readonly kind = 'anonymous';
  })();

describe('MissingSchemaError', () => {
  describe('accepts', () => {
    it('names the handler when it is known', () => {
      const error = new MissingSchemaError('@Body() (typed Object)', 'JobsController.create');
      expect(error).toBeInstanceOf(Error);
      expect(error.name).toBe('MissingSchemaError');
      expect(error.arg).toBe('@Body() (typed Object)');
      expect(error.handler).toBe('JobsController.create');
      expect(error.message).toBe(missingSchemaMessage('JobsController.create', '@Body() (typed Object)'));
    });

    it('says "a route handler" when the handler is unknown', () => {
      const error = new MissingSchemaError("@Query('page') (typed Number)");
      expect(error.handler).toBeUndefined();
      expect(error.message).toBe(missingSchemaMessage('a route handler', "@Query('page') (typed Number)"));
    });
  });
});

describe('ReturnsMismatchError', () => {
  describe('accepts', () => {
    it.each<[string, [string, string, string], string]>([
      [
        'one DTO',
        ['JobsController.get', 'JobResponse', 'company REQUIRED'],
        'nest-zod-kit: JobsController.get returned a value that does not match @Returns(JobResponse): company REQUIRED',
      ],
      [
        'an array of DTOs',
        ['JobsController.list', '[JobResponse]', '1.id TOO_LONG, 2 INVALID_TYPE'],
        'nest-zod-kit: JobsController.list returned a value that does not match @Returns([JobResponse]): 1.id TOO_LONG, 2 INVALID_TYPE',
      ],
      [
        'the root',
        ['UsersController.me', 'MeResponse', '(root) INVALID_TYPE'],
        'nest-zod-kit: UsersController.me returned a value that does not match @Returns(MeResponse): (root) INVALID_TYPE',
      ],
    ])('%s → %s', (_title, [handler, expected, issues], message) => {
      const error = new ReturnsMismatchError(handler, expected, issues);
      expect(error.name).toBe('ReturnsMismatchError');
      expect(error.message).toBe(message);
      expect([error.handler, error.expected, error.issues]).toEqual([handler, expected, issues]);
    });
  });

  describe('edge cases', () => {
    it('is an IntrinsicException (Nest does not log it again) but not an HttpException (Nest answers its default 500)', () => {
      const error = new ReturnsMismatchError('A.b', 'C', 'd REQUIRED');
      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(IntrinsicException);
      expect(error).not.toBeInstanceOf(HttpException);
    });
  });
});

describe('MissingReturnsError', () => {
  describe('accepts', () => {
    it.each([
      ['a content type', 'Content-Type text/csv'],
      ['a return type', 'return type StreamableFile'],
    ])('names the handler and %s', (_title, declared) => {
      const error = new MissingReturnsError('Reports.csv', declared);
      expect([error.name, error.handler, error.declared, error.message]).toStrictEqual([
        'MissingReturnsError',
        'Reports.csv',
        declared,
        `nest-zod-kit: Reports.csv has no @Returns and returned an object, but its route declares ${declared}: ` +
          "the object's fields are not checked and may leak. Add @Returns(Dto) or @Returns([Dto]) (it checks what " +
          'the handler returns, before any interceptor turns it into the response), or return only strings, ' +
          'binary data or a StreamableFile.',
      ]);
    });
  });

  describe('edge cases', () => {
    it('is an IntrinsicException, not an HttpException (Nest answers its default 500)', () => {
      const error = new MissingReturnsError('A.b', 'Content-Type text/plain');
      expect([error instanceof IntrinsicException, error instanceof HttpException]).toStrictEqual([true, false]);
    });
  });
});

describe('describeArg', () => {
  describe('accepts', () => {
    it.each<[string, ArgDescription, string]>([
      ['@Body()', { type: 'body', metatype: Errors_Named }, '@Body() (typed Errors_Named)'],
      ['@Query()', { type: 'query', metatype: Object }, '@Query() (typed Object)'],
      ['@Param()', { type: 'param', metatype: Object }, '@Param() (typed Object)'],
      ['custom', { type: 'custom', metatype: String }, '@custom() (typed String)'],
      ["@Query('page')", { type: 'query', data: 'page', metatype: Number }, "@Query('page') (typed Number)"],
      ["@Body('field')", { type: 'body', data: 'field', metatype: String }, "@Body('field') (typed String)"],
      ['with index', { type: 'body', metatype: Object, index: 2 }, '@Body() (index 2, typed Object)'],
      ['with index 0', { type: 'query', data: 'q', metatype: Array, index: 0 }, "@Query('q') (index 0, typed Array)"],
      [
        'a named decorator',
        { type: 'custom', decorator: 'Cookies', metatype: Errors_Named },
        '@Cookies() (typed Errors_Named)',
      ],
      [
        'a named decorator with data',
        { type: 'custom', decorator: 'SignedCookies', data: 'sid', metatype: String, index: 1 },
        "@SignedCookies('sid') (index 1, typed String)",
      ],
    ])('%s → %s', (_title, arg, expected) => {
      expect(describeArg(arg)).toBe(expected);
    });
  });

  describe('edge cases', () => {
    it.each<[string, ArgDescription, string]>([
      ['no metatype', { type: 'body' }, `@Body() (${NO_TYPE})`],
      [
        'metatype undefined with index',
        { type: 'body', metatype: undefined, index: 1 },
        `@Body() (index 1, ${NO_TYPE})`,
      ],
      ['metatype not a function', { type: 'query', metatype: 'Object' }, `@Query() (${NO_TYPE})`],
      ['anonymous class', { type: 'body', metatype: anonymous }, '@Body() (typed anonymous class)'],
      ['non-string data (object)', { type: 'body', data: { a: 1 }, metatype: Object }, '@Body() (typed Object)'],
      ['non-string data (number)', { type: 'param', data: 1, metatype: Object }, '@Param() (typed Object)'],
      ['empty string data', { type: 'query', data: '', metatype: String }, "@Query('') (typed String)"],
    ])('%s → %s', (_title, arg, expected) => {
      expect(describeArg(arg)).toBe(expected);
    });
  });
});
