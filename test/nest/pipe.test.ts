import 'reflect-metadata';
import { type ArgumentMetadata, BadRequestException, Body, Controller, type Paramtype, Post } from '@nestjs/common';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import * as zm from 'zod/mini';
import { ArrayOf, Dto, dtoName, Field, Nested, Optional, schemaOf, Str, z } from '../../src/core/index.js';
import { missingSchemaMarker } from '../../src/nest/fail-closed.js';
import { flatSchemaOf } from '../../src/nest/flat-schema.js';
import {
  DtoValidationHttpException,
  MissingSchemaError,
  type NestZodModuleOptions,
  Returns,
  ZodValidationPipe,
} from '../../src/nest/index.js';
import { resolveOptions } from '../../src/nest/options.js';
import { awaitsFactory } from '../../src/nest/exception-factory.js';
import { modulePipe } from '../../src/nest/pipe.js';
import { runInRequestScope } from '../../src/nest/request-scope.js';
import { explicitStatusOf } from '../../src/nest/validation-exception.js';
import type { StandardSchema } from '../../src/nest/validate.js';
import { thrown, uniqueName } from '../core/helpers.js';
import { appModule, exceptionShape, http, missingSchemaMessage, NotADto, startApp } from './fixtures.js';

@Dto('Pipe_Create')
class Pipe_Create {
  @Str({ min: 1, max: 5, error: 'PIPE_NAME' }) name!: string;
  @ArrayOf(Str({ max: 3 }), { max: 2 }) tags!: string[];
  @Optional() @Str({ max: 10 }) note?: string | null;
}

/** A class without `@Dto`, extending a DTO: not trusted either. */
class Pipe_NotDto extends Pipe_Create {}

@Dto('Pipe_Deep')
class Pipe_Deep {
  @Field(z.unknown()) a!: unknown;
}

/** fast-check runs per property: modest by default, more with `PBT_RUNS`. */
const RUNS = Number(process.env.PBT_RUNS ?? 100);

@Dto('Pipe_Other')
class Pipe_Other {
  @Str({ max: 3 }) other!: string;
}

/** The argument and handler the binder names in the marker of `marked()`. */
const MARKED_ARG = '@Body() (index 0, typed Object)';
const MARKED_HANDLER = 'Pipe_Controller.create';

function pipeWith(options: NestZodModuleOptions = {}): ZodValidationPipe {
  return new ZodValidationPipe(resolveOptions(options));
}

/** Runs `run` as a request that `NestZodModule` handles, in an app with `options`. */
function scoped<T>(run: () => T, options: NestZodModuleOptions = {}): T {
  return runInRequestScope({ options: resolveOptions(options) }, run);
}

function metadata(type: Paramtype, extra: Omit<ArgumentMetadata, 'type'> = {}): ArgumentMetadata {
  return { type, ...extra };
}

/** A non-zod Standard Schema: a string of digits, turned into a number. */
function digits(async: boolean): StandardSchema {
  const check = (value: unknown) =>
    typeof value === 'string' && /^\d+$/.test(value)
      ? { value: Number(value) }
      : { issues: [{ message: 'NOT_DIGITS', path: [] }] };
  return {
    '~standard': {
      version: 1,
      vendor: 'pipe-test',
      validate: (value: unknown) => (async ? Promise.resolve(check(value)) : check(value)),
    },
  };
}

/** The exception the pipe throws for `details` (status 422 unless given). */
const invalid = (details: unknown[], dto?: string, status = 422) => ({
  name: 'DtoValidationHttpException',
  dto,
  details,
  status,
  response: { error: { code: 'VALIDATION_FAILED', details } },
});

/** The marker the binder writes for an HTTP argument without a schema. */
const marked = (type: Paramtype, extra: Omit<ArgumentMetadata, 'type' | 'schema'> = {}) =>
  metadata(type, {
    ...extra,
    schema: missingSchemaMarker(MARKED_ARG, MARKED_HANDLER),
  });

/** A custom param decorator's argument (`createParamDecorator(…)({ schema })`, `@RawBody({ schema })`). */
const custom = (extra: Omit<ArgumentMetadata, 'type'> = {}) => metadata('custom', extra);

const valid = { name: ' Ada ', tags: ['a'] };
const parsed = { name: 'Ada', tags: ['a'] };

describe('ZodValidationPipe', () => {
  describe('accepts', () => {
    it.each(['body', 'query', 'param'] as const)('%s typed with a @Dto → the parsed value', (type) => {
      expect(pipeWith().transform(valid, metadata(type, { metatype: Pipe_Create }))).toEqual(parsed);
    });

    it.each([
      ['@Body()', 'body', undefined],
      ["@Body('field')", 'body', 'field'],
      ['@Query()', 'query', undefined],
      ["@Query('x')", 'query', 'x'],
      ['@Param()', 'param', undefined],
      ["@Param('id')", 'param', 'id'],
    ] as const)('%s with a zod { schema } → the parsed value', (_title, type, data) => {
      const schema = z.strictObject({ n: z.coerce.number() });
      expect(pipeWith().transform({ n: '7' }, metadata(type, { data, schema, metatype: Object }))).toEqual({ n: 7 });
    });

    it.each([
      ['createParamDecorator(…)({ schema })', custom({ schema: z.strictObject({ n: z.coerce.number() }) })],
      [
        '@RawBody({ schema }) typed Buffer',
        custom({ schema: z.strictObject({ n: z.coerce.number() }), metatype: Buffer }),
      ],
      [
        'a custom decorator typed with a DTO, given another { schema }',
        custom({ schema: z.strictObject({ n: z.coerce.number() }), metatype: Pipe_Create }),
      ],
    ])('a custom argument with %s → validated, the parsed value', (_title, meta) => {
      expect(pipeWith().transform({ n: '7' }, meta)).toEqual({ n: 7 });
    });

    it('a custom argument given its DTO schema → parsed as the DTO', () => {
      expect(pipeWith().transform(valid, custom({ schema: schemaOf(Pipe_Create), metatype: Pipe_Create }))).toEqual(
        parsed,
      );
    });

    it('a sync Standard Schema → the value, synchronously', () => {
      expect(
        pipeWith().transform('42', metadata('query', { data: 'n', schema: digits(false), metatype: Number })),
      ).toBe(42);
    });

    it('an async Standard Schema → a promise of the value', async () => {
      const result = pipeWith().transform('42', metadata('body', { schema: digits(true) }));
      expect(result).toBeInstanceOf(Promise);
      await expect(result).resolves.toBe(42);
    });

    it('a zod/mini schema → the parsed value', () => {
      const schema = zm.object({ a: zm.string() });
      expect(pipeWith().transform({ a: 'x' }, metadata('body', { schema }))).toEqual({ a: 'x' });
    });

    it.each([
      ['custom with no type', metadata('custom'), { raw: true }],
      ['custom typed Object', metadata('custom', { metatype: Object }), { raw: true }],
      [
        'custom typed with a DTO and no schema (not validated)',
        metadata('custom', { metatype: Pipe_Create }),
        { name: 1 },
      ],
      ["@Param('id') typed String", metadata('param', { data: 'id', metatype: String }), 'abc'],
      ["@Param('id') with no type", metadata('param', { data: 'id' }), '1'],
    ])('%s → the value untouched', (_title, meta, value) => {
      expect(pipeWith().transform(value, meta)).toBe(value);
    });

    // A microservice `@Payload()` and a gateway `@MessageBody()` reach the pipe as 'body'
    // (`RpcParamtype.PAYLOAD` is 3, like `RouteParamtypes.BODY`); the binder never sees them.
    it.each([
      ['@Payload() data: unknown', metadata('body', { metatype: Object }), { any: 'thing' }],
      ["@Payload('id') id: string", metadata('body', { data: 'id', metatype: String }), 'x'],
      ['@MessageBody() with no type', metadata('body'), [1, 2]],
      ['an unmarked whole @Query()', metadata('query', { metatype: Object }), { q: '1' }],
    ])('an argument the binder never saw, %s → the value untouched', (_title, meta, value) => {
      expect(pipeWith().transform(value, meta)).toBe(value);
    });

    it('a @Payload() typed with a DTO → still validated', () => {
      expect(pipeWith().transform(valid, metadata('body', { metatype: Pipe_Create }))).toEqual(parsed);
      expect(
        exceptionShape(thrown(() => pipeWith().transform({}, metadata('body', { metatype: Pipe_Create })))),
      ).toEqual(
        invalid(
          [
            { field: 'name', code: 'REQUIRED' },
            { field: 'tags', code: 'REQUIRED' },
          ],
          'Pipe_Create',
        ),
      );
    });
  });

  describe('rejects', () => {
    it('invalid input → DtoValidationHttpException with details, the DTO name and status 422', () => {
      const error = thrown(() =>
        pipeWith().transform({ name: '', tags: ['toolong'], extra: 1 }, metadata('body', { metatype: Pipe_Create })),
      );
      expect(error).toBeInstanceOf(DtoValidationHttpException);
      expect(exceptionShape(error)).toEqual(
        invalid(
          [
            { field: 'name', code: 'REQUIRED' },
            { field: 'tags.0', code: 'TOO_LONG', params: { max: 3 } },
            { field: 'extra', code: 'UNKNOWN_FIELD' },
          ],
          'Pipe_Create',
        ),
      );
    });

    it('options.status is the status of the exception', () => {
      const error = thrown(() =>
        pipeWith({ status: 400 }).transform({ name: '', tags: [] }, metadata('body', { metatype: Pipe_Create })),
      );
      expect(exceptionShape(error)).toEqual(invalid([{ field: 'name', code: 'REQUIRED' }], 'Pipe_Create', 400));
    });

    it('a field-level code from the DTO is reported', () => {
      expect(
        (
          thrown(() =>
            pipeWith().transform({ name: 'toolong', tags: [] }, metadata('body', { metatype: Pipe_Create })),
          ) as DtoValidationHttpException
        ).details,
      ).toEqual([{ field: 'name', code: 'PIPE_NAME', params: { max: 5 } }]);
    });

    it.each([
      ['createParamDecorator(…)({ schema })', custom({ schema: z.strictObject({ n: z.int() }) })],
      ['@RawBody({ schema })', custom({ schema: z.strictObject({ n: z.int() }), metatype: Buffer })],
    ])('a custom argument with %s and an invalid value → rejected', (_title, meta) => {
      expect(exceptionShape(thrown(() => pipeWith().transform({ n: 'x' }, meta)))).toEqual(
        invalid([{ field: 'n', code: 'INVALID_TYPE', params: { expected: 'number' } }]),
      );
    });

    it('a custom argument with z.never() → rejected, whatever the value', () => {
      expect(exceptionShape(thrown(() => pipeWith().transform('x', custom({ schema: z.never() }))))).toEqual(
        invalid([{ field: null, code: 'INVALID_TYPE', params: { expected: 'never' } }]),
      );
    });

    it.each([
      ['@Body()', marked('body', { metatype: Object })],
      ["@Body('field')", marked('body', { data: 'field', metatype: String })],
      ['@Query()', marked('query', { metatype: Object })],
      ["@Query('x')", marked('query', { data: 'x', metatype: Number })],
      ['@Param()', marked('param', { metatype: Object })],
      ['an array', marked('body', { metatype: Array })],
      ['a class without @Dto', marked('body', { metatype: NotADto })],
      ['a subclass of a DTO without @Dto', marked('body', { metatype: Pipe_NotDto })],
      ['no type (emitDecoratorMetadata off)', marked('body')],
    ])(
      '%s marked by the binder (HTTP, no schema) → MissingSchemaError naming the argument and handler',
      (_title, meta) => {
        const error = thrown(() => pipeWith().transform({ any: 'thing' }, meta));
        expect(error).toBeInstanceOf(MissingSchemaError);
        expect([(error as MissingSchemaError).message, (error as MissingSchemaError).handler]).toStrictEqual([
          missingSchemaMessage(MARKED_HANDLER, MARKED_ARG),
          MARKED_HANDLER,
        ]);
      },
    );

    it('fails closed whatever onMissingSchema says', () => {
      expect(() => pipeWith({ onMissingSchema: 'warn' }).transform({}, marked('body', { metatype: Object }))).toThrow(
        MissingSchemaError,
      );
    });

    it('a zod { schema } failure → DtoValidationHttpException without a DTO name', () => {
      const error = thrown(() =>
        pipeWith().transform(
          { n: 'x' },
          metadata('body', { schema: z.strictObject({ n: z.int() }), metatype: Object }),
        ),
      );
      expect(exceptionShape(error)).toEqual(
        invalid([{ field: 'n', code: 'INVALID_TYPE', params: { expected: 'number' } }]),
      );
    });

    it('a sync Standard Schema failure throws synchronously', () => {
      const error = thrown(() => pipeWith().transform('x', metadata('query', { data: 'n', schema: digits(false) })));
      expect((error as DtoValidationHttpException).details).toEqual([{ field: null, code: 'NOT_DIGITS' }]);
    });

    it('an async Standard Schema failure → a rejected promise', async () => {
      const result = pipeWith().transform('x', metadata('body', { schema: digits(true) }));
      expect(result).toBeInstanceOf(Promise);
      const error: unknown = await (result as Promise<unknown>).catch((caught: unknown) => caught);
      expect(exceptionShape(error)).toEqual(invalid([{ field: null, code: 'NOT_DIGITS' }]));
    });

    it("errors: 'first' (default) → one issue per field; 'all' → every issue", () => {
      const schema = z.strictObject({ code: z.string().min(5).regex(/^\d+$/) });
      const first = thrown(() => pipeWith().transform({ code: 'ab' }, metadata('body', { schema })));
      const all = thrown(() => pipeWith({ errors: 'all' }).transform({ code: 'ab' }, metadata('body', { schema })));
      expect((first as DtoValidationHttpException).details).toEqual([
        { field: 'code', code: 'TOO_SHORT', params: { min: 5 } },
      ]);
      expect((all as DtoValidationHttpException).details).toEqual([
        { field: 'code', code: 'TOO_SHORT', params: { min: 5 } },
        { field: 'code', code: 'INVALID_FORMAT' },
      ]);
    });

    it("errors: 'all' applies to DTOs too", () => {
      const error = thrown(() =>
        pipeWith({ errors: 'all' }).transform({ name: '', tags: 'x' }, metadata('body', { metatype: Pipe_Create })),
      );
      expect((error as DtoValidationHttpException).details).toEqual([
        { field: 'name', code: 'REQUIRED' },
        { field: 'tags', code: 'INVALID_TYPE', params: { expected: 'array' } },
      ]);
    });

    it('the pipe never calls exceptionFactory: its exception awaits the module’s interceptor', () => {
      const exceptionFactory = vi.fn(() => new BadRequestException('factory'));
      const pipe = modulePipe(resolveOptions({ exceptionFactory }));
      const error = scoped(() => thrown(() => pipe.transform({}, metadata('body', { metatype: Pipe_Create }))), {
        exceptionFactory,
      });
      expect([error instanceof DtoValidationHttpException, awaitsFactory(error), exceptionFactory.mock.calls]).toEqual([
        true,
        true,
        [],
      ]);
    });

    it('exceptionFactory is not called for a missing schema', () => {
      const exceptionFactory = vi.fn(() => new Error('no'));
      expect(() => pipeWith({ exceptionFactory }).transform({}, marked('body'))).toThrow(MissingSchemaError);
      expect(exceptionFactory).not.toHaveBeenCalled();
    });

    it.each<[string, NestZodModuleOptions, unknown]>([
      ['a DTO, maxDepth 2', { maxDepth: 2 }, metadata('body', { metatype: Pipe_Deep })],
      ['a { schema }, maxDepth 2', { maxDepth: 2 }, custom({ schema: z.strictObject({ a: z.unknown() }) })],
    ])('%s: input nested deeper → TOO_DEEP (the module option reaches every parse)', (_title, options, meta) => {
      const error = thrown(() => pipeWith(options).transform({ a: { b: { c: 1 } } }, meta as ArgumentMetadata));
      expect((error as DtoValidationHttpException).details).toEqual([
        { field: 'a.b', code: 'TOO_DEEP', params: { max: 2 } },
      ]);
    });

    it('{ schema: schemaOf(A) } on an argument typed as another DTO B → parsed as A: its maxDepth and its name (regression RECHECK7-A F6)', () => {
      @Dto(uniqueName('Pipe_R7Tree'), { maxDepth: 2 })
      class Pipe_R7Tree {
        @Str({ max: 3 }) n!: string;
        @Optional() @Nested(() => Pipe_R7Tree) c?: Pipe_R7Tree | null;
      }
      const meta = metadata('body', { metatype: Pipe_Other, schema: schemaOf(Pipe_R7Tree) });
      const error = thrown(() => pipeWith().transform({ n: 'a', c: { n: 'b', c: { n: 'c' } } }, meta));
      expect(error).toMatchObject({ dto: dtoName(Pipe_R7Tree), details: [{ code: 'TOO_DEEP', params: { max: 2 } }] });
      expect(pipeWith().transform({ n: ' a ', c: { n: 'b' } }, meta)).toEqual({ n: 'a', c: { n: 'b' } });
    });

    it('the same input within maxDepth → accepted', () => {
      expect(
        pipeWith({ maxDepth: 3 }).transform({ a: { b: { c: 1 } } }, metadata('body', { metatype: Pipe_Deep })),
      ).toEqual({ a: { b: { c: 1 } } });
    });
  });

  describe('edge cases', () => {
    it.each<[string, unknown, unknown[]]>([
      ['null', null, [{ field: null, code: 'REQUIRED' }]],
      ['undefined (no body)', undefined, [{ field: null, code: 'REQUIRED' }]],
      ['empty string', '', [{ field: null, code: 'INVALID_TYPE', params: { expected: 'object' } }]],
      ['an array', [valid], [{ field: null, code: 'INVALID_TYPE', params: { expected: 'object' } }]],
      ['a number', 1, [{ field: null, code: 'INVALID_TYPE', params: { expected: 'object' } }]],
      ['a string', 'text', [{ field: null, code: 'INVALID_TYPE', params: { expected: 'object' } }]],
      [
        'an empty object',
        {},
        [
          { field: 'name', code: 'REQUIRED' },
          { field: 'tags', code: 'REQUIRED' },
        ],
      ],
    ])('a DTO body that is %s → rejected', (_title, value, details) => {
      const error = thrown(() => pipeWith().transform(value, metadata('body', { metatype: Pipe_Create })));
      expect((error as DtoValidationHttpException).details).toEqual(details);
    });

    it.each([
      [
        'an own __proto__ key',
        JSON.parse('{"name":"Ada","tags":[],"__proto__":{"admin":true}}') as unknown,
        '__proto__',
      ],
      ['a constructor key', { name: 'Ada', tags: [], constructor: { prototype: {} } }, 'constructor'],
    ])('%s → UNKNOWN_FIELD, and nothing is polluted', (_title, value, key) => {
      const error = thrown(() => pipeWith().transform(value, metadata('body', { metatype: Pipe_Create })));
      expect((error as DtoValidationHttpException).details).toEqual([{ field: key, code: 'UNKNOWN_FIELD' }]);
      expect(({} as Record<string, unknown>).admin).toBeUndefined();
    });

    it('an unknown key with control characters → escaped in the exception message', () => {
      const error = thrown(() =>
        pipeWith().transform(
          { name: 'Ada', tags: [], 'x\nINFO forged': 1 },
          metadata('body', { metatype: Pipe_Create }),
        ),
      ) as DtoValidationHttpException;
      expect(error.message).toBe('Validation failed for Pipe_Create: x\\u000aINFO forged UNKNOWN_FIELD');
    });

    it.each([
      [
        'an array over its max',
        { name: 'Ada', tags: Array.from({ length: 10_000 }, () => 'a') },
        'tags',
        'TOO_MANY',
        { max: 2 },
      ],
      [
        'a string over its max',
        { name: 'Ada', tags: [], note: 'x'.repeat(1_000_000) },
        'note',
        'TOO_LONG',
        { max: 10 },
      ],
    ])('a huge payload: %s → %s', (_title, value, field, code, params) => {
      const error = thrown(() => pipeWith().transform(value, metadata('body', { metatype: Pipe_Create })));
      expect((error as DtoValidationHttpException).details).toEqual([{ field, code, params }]);
    });

    it.each([
      ['schemaOf(Dto)', () => schemaOf(Pipe_Create)],
      ['flatSchemaOf(Dto)', () => flatSchemaOf(Pipe_Create)],
    ])('the schema the binder wrote (%s) is parsed as the DTO: DTO name and DTO-level codes', (_title, schema) => {
      const error = thrown(() =>
        pipeWith().transform(
          { name: 'toolong', tags: [] },
          metadata('query', { metatype: Pipe_Create, schema: schema() }),
        ),
      );
      expect(exceptionShape(error)).toEqual(
        invalid([{ field: 'name', code: 'PIPE_NAME', params: { max: 5 } }], 'Pipe_Create'),
      );
    });

    it('a different schema with a DTO type → validated by the schema, error named after the DTO', () => {
      const schema = z.strictObject({ other: z.string() });
      expect(pipeWith().transform({ other: 'x' }, metadata('body', { metatype: Pipe_Create, schema }))).toEqual({
        other: 'x',
      });
      const error = thrown(() => pipeWith().transform({}, metadata('body', { metatype: Pipe_Create, schema })));
      expect(exceptionShape(error)).toEqual(invalid([{ field: 'other', code: 'REQUIRED' }], 'Pipe_Create'));
    });

    it.each<[string, Omit<ArgumentMetadata, 'type'>, string]>([
      [
        'typed with the DTO → the code of the schema (the DTO’s field codes belong to the DTO’s schema)',
        { metatype: Pipe_Create },
        'TOO_LONG',
      ],
      ['typed Object → the code of the schema', { metatype: Object }, 'TOO_LONG'],
    ])('an explicit zod schema, %s', (_title, extra, code) => {
      const schema = z.strictObject({ name: z.string().max(5), tags: z.array(z.string()) });
      const error = thrown(() =>
        pipeWith().transform({ name: 'toolong', tags: [] }, metadata('body', { ...extra, schema })),
      );
      expect((error as DtoValidationHttpException).details).toEqual([{ field: 'name', code, params: { max: 5 } }]);
    });

    it.each<[string, Paramtype]>([
      ['@Body({ schema })', 'body'],
      ['@Query({ schema })', 'query'],
      ['a custom param with { schema }', 'custom'],
    ])('%s: a z.object rejects unknown keys instead of stripping them', (_title, type) => {
      const schema = z.object({ n: z.int() });
      const error = thrown(() => pipeWith().transform({ n: 1, extra: 1 }, metadata(type, { schema })));
      expect(exceptionShape(error)).toEqual(invalid([{ field: 'extra', code: 'UNKNOWN_FIELD' }]));
    });

    it('a flat schema of another DTO is not "own": validated by that schema', () => {
      expect(
        pipeWith().transform(
          { other: 'x' },
          metadata('query', { metatype: Pipe_Create, schema: flatSchemaOf(Pipe_Other) }),
        ),
      ).toEqual({
        other: 'x',
      });
    });

    it("@Param('id') typed with a DTO is validated as the DTO", () => {
      expect(() => pipeWith().transform('1', metadata('param', { data: 'id', metatype: Pipe_Create }))).toThrow(
        DtoValidationHttpException,
      );
    });

    it('the value passed on is a new plain object, not the input', () => {
      const input = { name: 'Ada', tags: [] };
      const result = pipeWith().transform(input, metadata('body', { metatype: Pipe_Create }));
      expect(result).not.toBe(input);
      expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    });
  });
});

describe('ZodValidationPipe: in a request that NestZodModule handles', () => {
  const query = metadata('query', { data: 'q', schema: z.string().transform((text) => `${text}!`) });

  describe('accepts', () => {
    it('the module’s pipe validates and transforms', () => {
      const module = modulePipe(resolveOptions());
      expect(scoped(() => module.transform('a', query))).toBe('a!');
    });

    it.each<[string, unknown, ArgumentMetadata]>([
      ['a transformed primitive', 'a!', query],
      ['an invalid DTO body', { name: '' }, metadata('body', { metatype: Pipe_Create })],
      ['a missing-schema marker', { any: 1 }, marked('body')],
    ])('any other ZodValidationPipe passes %s through untouched', (_title, value, meta) => {
      expect(scoped(() => pipeWith().transform(value, meta))).toBe(value);
    });
  });

  describe('rejects', () => {
    it('the module’s pipe: invalid input → the app’s status, not an explicit one (the factory may still apply)', () => {
      const module = modulePipe(resolveOptions({ status: 400 }));
      const error = scoped(() => thrown(() => module.transform(3, query)), {
        status: 400,
      }) as DtoValidationHttpException;
      expect([error.getStatus(), explicitStatusOf(error)]).toEqual([400, undefined]);
    });

    it('{ schema: schemaOf(Dto) } on an argument typed unknown → parsed as the DTO: its codes and its maxDepth (regression O6 §3.1: 204)', async () => {
      @Dto(uniqueName('Pipe_V6Tree'), { maxDepth: 2 })
      class Pipe_V6Tree {
        @Str({ max: 3, error: 'BAD_NAME' }) name!: string;
        @Optional() @Nested(() => Pipe_V6Tree) c?: Pipe_V6Tree | null;
      }
      @Controller('own-dto-schema-unknown')
      class Pipe_OwnTreeUnknown {
        @Post() @Returns(null) create(@Body({ schema: schemaOf(Pipe_V6Tree) }) _body: unknown) {
          return undefined;
        }
      }
      const app = await startApp(appModule({}, [Pipe_OwnTreeUnknown]));
      try {
        const deep = { name: 'a', c: { name: 'b', c: { name: 'c' } } };
        const tooDeep = await http(app).post('/own-dto-schema-unknown').send(deep).expect(422);
        expect(tooDeep.body.error.details).toEqual([expect.objectContaining({ code: 'TOO_DEEP', params: { max: 2 } })]);
        const named = await http(app).post('/own-dto-schema-unknown').send({ name: 'toolong' }).expect(422);
        expect(named.body.error.details).toEqual([expect.objectContaining({ field: 'name', code: 'BAD_NAME' })]);
        await http(app)
          .post('/own-dto-schema-unknown')
          .send({ name: 'a', c: { name: 'b' } })
          .expect(204);
      } finally {
        await app.close();
      }
    });
  });

  describe('edge cases', () => {
    it('outside a request (a hybrid microservice without inheritAppConfig) every ZodValidationPipe validates', () => {
      const pipes = [pipeWith(), pipeWith()];
      expect(() => pipes[1]?.transform(pipes[0]?.transform('a', query), query)).not.toThrow();
      expect(pipes.reduce<unknown>((value, pipe) => pipe.transform(value, query), 'a')).toBe('a!!');
    });

    it('outside a request, the pipe’s own status, given explicitly', () => {
      const error = thrown(() => pipeWith({ status: 409 }).transform(3, query)) as DtoValidationHttpException;
      expect([error.getStatus(), explicitStatusOf(error)]).toEqual([409, 409]);
    });

    it('property: whatever the order and number of other pipes, the value is transformed exactly once', () => {
      fc.assert(
        fc.property(fc.nat({ max: 4 }), fc.nat({ max: 4 }), fc.string(), (before, after, text) => {
          const pipes = [
            ...Array.from({ length: before }, () => pipeWith()),
            modulePipe(resolveOptions()),
            ...Array.from({ length: after }, () => pipeWith()),
          ];
          const result = scoped(() => pipes.reduce<unknown>((value, pipe) => pipe.transform(value, query), text));
          expect(result).toBe(`${text}!`);
        }),
        { numRuns: RUNS },
      );
    });
  });
});
