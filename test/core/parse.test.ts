import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import {
  Check,
  Default,
  Dto,
  DtoValidationError,
  ErrorCode,
  Field,
  type IssueDetail,
  Nested,
  oneOf,
  Optional,
  parseDto,
  PartialDto,
  safeParseDto,
  Str,
  z,
} from '../../src/core/index.js';
import { thrown } from './helpers.js';

@Dto('Parse_Job')
@Check((job: Parse_Job) => job.company !== 'nope', { error: 'BLOCKED_COMPANY' })
class Parse_Job {
  @Str({ min: 2, max: 5 }, (s) => s.regex(/^[a-z]+$/)) company!: string;
  @Default('applied') @Str({ max: 10 }) status!: string;
  @Optional() @Str({ max: 5 }) note?: string | null;
}

@Dto('Parse_Override')
class Parse_Override {
  @Str({ max: 2, error: 'BAD_CODE' }) code!: string;
}

@Dto('Parse_Cat')
class Parse_Cat {
  @Field(z.literal('cat')) kind!: 'cat';
  @Str({ max: 3, error: 'BAD_CAT_NAME' }) name!: string;
}

@Dto('Parse_Dog')
class Parse_Dog {
  @Field(z.literal('dog')) kind!: 'dog';
  @Str({ max: 3, error: 'BAD_DOG_NAME' }) name!: string;
}

@Dto('Parse_Pet')
class Parse_Pet {
  @Field(oneOf('kind', [Parse_Cat, Parse_Dog])) pet!: Parse_Cat | Parse_Dog;
}

@Dto('Parse_Chain')
class Parse_Chain {
  @Optional() @Nested(() => Parse_Chain) next?: Parse_Chain | null;
}

/** What a transport that builds class instances (a protobuf class, a custom codec) may hand over. */
class Parse_Wire {
  constructor(readonly next?: Parse_Wire) {}
}

/** `levels` objects made by `make`, each holding the next one in `next`. */
function chain(levels: number, make: (next: unknown) => unknown): unknown {
  let value: unknown = make(undefined);
  for (let level = 1; level < levels; level += 1) value = make(value);
  return value;
}

/** A plain object whose `next` is a getter that builds a fresh object on every read, `levels` deep. */
function getterChain(levels: number): object {
  const value = {};
  Object.defineProperty(value, 'next', {
    enumerable: true,
    get: () => (levels > 1 ? getterChain(levels - 1) : undefined),
  });
  return value;
}

/** A connection that refers back to its peer (a normal back-reference). */
class Parse_Conn {
  peer?: Parse_Conn;
}

/** A linked list node. */
class Parse_Linked {
  constructor(readonly next?: Parse_Linked) {}
}

@Dto('Parse_Task')
class Parse_Task {
  @Str({ max: 5 }) name!: string;
  @Optional() @Field(z.instanceof(Parse_Conn)) conn?: Parse_Conn | null;
  @Optional() @Field(z.instanceof(Parse_Linked)) list?: Parse_Linked | null;
  @Optional() @Field(z.custom<EventEmitter>((value) => value instanceof EventEmitter)) events?: EventEmitter | null;
}

@Dto('Parse_Envelope')
class Parse_Envelope {
  @Nested(() => Parse_Task) task!: Parse_Task;
}

@Dto('Parse_Open')
class Parse_Open {
  @Optional() @Str({ max: 5 }) name?: string | null;
  @Optional() @Field(z.record(z.string(), z.unknown())) meta?: Record<string, unknown> | null;
  @Optional() @Field(z.any()) anything?: unknown;
  @Optional() @Field(z.looseObject({})) loose?: Record<string, unknown> | null;
  @Optional() @Field(z.object({}).catchall(z.unknown())) caught?: Record<string, unknown> | null;
  @Optional() @Field(z.json()) json?: unknown;
}

@Dto('Parse_OpenEnvelope')
class Parse_OpenEnvelope {
  @Nested(() => Parse_Open) body!: Parse_Open;
}

/** `levels` objects nested under `a`. */
function nestedObjects(levels: number): Record<string, unknown> {
  let value: Record<string, unknown> = {};
  for (let level = 1; level < levels; level += 1) value = { a: value };
  return value;
}

/** `levels` arrays nested in each other. */
function nestedArrays(levels: number): unknown[] {
  let value: unknown[] = [];
  for (let level = 1; level < levels; level += 1) value = [value];
  return value;
}

/** A mapped DTO used as is, without a subclass and its own `@Dto`. */
const Parse_PartialJob = PartialDto(Parse_Job);

describe('safeParseDto', () => {
  describe('accepts', () => {
    it('returns a plain object with defaults applied and blanks normalized', () => {
      const result = safeParseDto(Parse_Job, { company: ' acme ', note: '  ' });
      expect(result).toEqual({ success: true, data: { company: 'acme', status: 'applied', note: null } });
      if (!result.success) throw new Error('expected success');
      expect(Object.getPrototypeOf(result.data)).toBe(Object.prototype);
      expect(result.data).not.toBeInstanceOf(Parse_Job);
    });

    it('does not change its input', () => {
      const input = { company: ' acme ' };
      safeParseDto(Parse_Job, input);
      expect(input).toEqual({ company: ' acme ' });
    });
  });

  describe('rejects', () => {
    it.each<[string, Parameters<typeof safeParseDto>[2], IssueDetail[]]>([
      ["default 'first'", undefined, [{ field: 'company', code: ErrorCode.TOO_SHORT, params: { min: 2 } }]],
      ["explicit 'first'", { errors: 'first' }, [{ field: 'company', code: ErrorCode.TOO_SHORT, params: { min: 2 } }]],
      [
        "'all'",
        { errors: 'all' },
        [
          { field: 'company', code: ErrorCode.TOO_SHORT, params: { min: 2 } },
          { field: 'company', code: ErrorCode.INVALID_FORMAT },
        ],
      ],
      ['empty options', {}, [{ field: 'company', code: ErrorCode.TOO_SHORT, params: { min: 2 } }]],
    ])('errors mode %s', (_title, options, details) => {
      expect(safeParseDto(Parse_Job, { company: 'A' }, options)).toEqual({ success: false, details });
    });

    it("applies a field's own error code (the schema applies it while parsing)", () => {
      expect(safeParseDto(Parse_Override, { code: 'abc' })).toEqual({
        success: false,
        details: [{ field: 'code', code: 'BAD_CODE', params: { max: 2 } }],
      });
    });
  });
});

describe('safeParseDto: oneOf variants', () => {
  describe('rejects', () => {
    // It passes the input too, so the variant (and its field's own error) is known.
    it.each<[string, string]>([
      ['cat', 'BAD_CAT_NAME'],
      ['dog', 'BAD_DOG_NAME'],
    ])("a %s's name gets its variant's error", (kind, code) => {
      expect(safeParseDto(Parse_Pet, { pet: { kind, name: 'long' } })).toEqual({
        success: false,
        details: [{ field: 'pet.name', code, params: { max: 3 } }],
      });
    });
  });
});

describe('parseDto', () => {
  describe('accepts', () => {
    it('returns the parsed value', () => {
      const job: Parse_Job = parseDto(Parse_Job, { company: 'acme', status: 'offer' });
      expect(job).toEqual({ company: 'acme', status: 'offer' });
      expect(Object.getPrototypeOf(job)).toBe(Object.prototype);
    });

    it('works with a mapped DTO without @Dto', () => {
      expect(parseDto(Parse_PartialJob, {})).toEqual({});
    });
  });

  describe('rejects', () => {
    it('throws DtoValidationError with the @Dto name, the details and a message', () => {
      const error = thrown(() => parseDto(Parse_Job, { company: 'A', extra: 'secret' }), DtoValidationError);
      expect(error).toBeInstanceOf(Error);
      expect(error.name).toBe('DtoValidationError');
      expect(error.dto).toBe('Parse_Job');
      expect(error.details).toEqual([
        { field: 'company', code: ErrorCode.TOO_SHORT, params: { min: 2 } },
        { field: 'extra', code: ErrorCode.UNKNOWN_FIELD },
      ]);
      expect(error.message).toBe('Validation failed for Parse_Job: company TOO_SHORT, extra UNKNOWN_FIELD');
    });

    it('passes the errors mode through', () => {
      const error = thrown(() => parseDto(Parse_Job, { company: 'A' }, { errors: 'all' }), DtoValidationError);
      expect(error.details).toEqual([
        { field: 'company', code: ErrorCode.TOO_SHORT, params: { min: 2 } },
        { field: 'company', code: ErrorCode.INVALID_FORMAT },
      ]);
      expect(error.message).toBe('Validation failed for Parse_Job: company TOO_SHORT, company INVALID_FORMAT');
    });

    it.each<[string, unknown, string]>([
      ['a non-object body', 'text', 'Validation failed for Parse_Job: (root) INVALID_TYPE'],
      ['a null body', null, 'Validation failed for Parse_Job: (root) REQUIRED'],
      ['a root @Check', { company: 'nope' }, 'Validation failed for Parse_Job: (root) BLOCKED_COMPANY'],
    ])('root issues are named (root): %s', (_title, input, message) => {
      expect(thrown(() => parseDto(Parse_Job, input), DtoValidationError).message).toBe(message);
    });

    it('names a mapped DTO without @Dto by its generated class name', () => {
      const error = thrown(() => parseDto(Parse_PartialJob, { company: 1 }), DtoValidationError);
      expect(error.dto).toBe('PartialParse_Job');
      expect(error.message).toBe('Validation failed for PartialParse_Job: company INVALID_TYPE');
    });
  });

  describe('edge cases', () => {
    it('escapes unknown keys in the message, so it cannot forge log lines', () => {
      const error = thrown(() => parseDto(Parse_Job, { company: 'acme', 'x\nERROR forged': 1 }), DtoValidationError);
      expect(error.message).toBe('Validation failed for Parse_Job: x\\u000aERROR forged UNKNOWN_FIELD');
      expect(error.message).not.toContain('\n');
    });

    it('lists 10 details in the message, then how many more', () => {
      const extra = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`x${String(index)}`, 1]));
      const error = thrown(() => parseDto(Parse_Job, { company: 'acme', ...extra }), DtoValidationError);
      expect(error.details).toHaveLength(12);
      expect(error.message).toMatch(/: x0 UNKNOWN_FIELD, .*x9 UNKNOWN_FIELD … and 2 more$/);
    });

    it("throws a oneOf variant's own error", () => {
      expect(
        thrown(() => parseDto(Parse_Pet, { pet: { kind: 'dog', name: 'long' } }), DtoValidationError).message,
      ).toBe('Validation failed for Parse_Pet: pet.name BAD_DOG_NAME');
    });

    it('20 000 levels of plain objects: TOO_DEEP at the first level past the limit', () => {
      const tooDeep = { field: `${'next.'.repeat(31)}next`, code: 'TOO_DEEP', params: { max: 32 } };
      const make = (next: unknown): unknown => ({ next });
      expect(safeParseDto(Parse_Chain, chain(20_000, make))).toStrictEqual({ success: false, details: [tooDeep] });
      expect(thrown(() => parseDto(Parse_Chain, chain(20_000, make)), DtoValidationError).details).toStrictEqual([
        tooDeep,
      ]);
    });

    // The depth check before the parse does not walk class instances; zod reads them and overflows
    // the stack. The input is deep by its own data properties, so the overflow is one TOO_DEEP.
    it('20 000 levels of class instances: one TOO_DEEP at the root, never a throw', () => {
      const make = (): unknown => chain(20_000, (next) => new Parse_Wire(next as Parse_Wire | undefined));
      const tooDeep = { field: null, code: 'TOO_DEEP', params: { max: 32 } };
      expect(safeParseDto(Parse_Chain, make())).toStrictEqual({ success: false, details: [tooDeep] });
      const error = thrown(() => parseDto(Parse_Chain, make()), DtoValidationError);
      expect(error.details).toStrictEqual([tooDeep]);
      expect(error.message).toBe('Validation failed for Parse_Chain: (root) TOO_DEEP');
    });

    // Deep only through what is never read as data (a prototype): the overflow cannot be told from
    // a bug, so it is thrown (a 500), not answered as the client's mistake.
    it('20 000 levels of objects inheriting the key from their prototype: the stack overflow is thrown', () => {
      expect(() =>
        safeParseDto(
          Parse_Chain,
          chain(20_000, (next) => Object.create({ next })),
        ),
      ).toThrow(RangeError);
    });

    // A getter the walk does not call hides what is behind it: after an overflow, that counts as deep.
    it('20 000 levels of plain objects whose getter builds the next one on every read: one TOO_DEEP (security L3)', () => {
      expect(safeParseDto(Parse_Chain, getterChain(20_000))).toStrictEqual({
        success: false,
        details: [{ field: null, code: 'TOO_DEEP', params: { max: 32 } }],
      });
    });

    it('a @Check that recurses forever on shallow input throws, not TOO_DEEP', () => {
      const recurse = (n: number): number => recurse(n + 1) + 1;
      @Dto('Parse_Recursing')
      @Check(() => recurse(0) > 0, { error: 'NEVER' })
      class Parse_Recursing {
        @Str({ max: 5 }) name!: string;
      }
      expect(() => safeParseDto(Parse_Recursing, { name: 'a' })).toThrow(RangeError);
    });

    it('never echoes input values in the message or the details', () => {
      const secret = 'hunter2-SECRET';
      const error = thrown(() => parseDto(Parse_Job, { company: secret, note: secret }), DtoValidationError);
      expect(error.message).not.toContain(secret.slice(0, 7));
      expect(JSON.stringify(error.details)).not.toContain('hunter2');
    });
  });
});

describe('safeParseDto: class instances are leaves for the depth guard', () => {
  describe('accepts', () => {
    it.each<[string, () => Record<string, unknown>]>([
      [
        'a connection with a back-reference',
        () => {
          const first = new Parse_Conn();
          const second = new Parse_Conn();
          first.peer = second;
          second.peer = first;
          return { name: 'x', conn: first };
        },
      ],
      [
        'a 40-node linked list',
        () => ({ name: 'x', list: chain(40, (next) => new Parse_Linked(next as Parse_Linked)) }),
      ],
      [
        'an EventEmitter holding 200 000 small objects',
        () => {
          const events = new EventEmitter();
          Object.assign(events, { held: Array.from({ length: 200_000 }, () => ({ a: {} })) });
          return { name: 'x', events };
        },
      ],
    ])('%s, behind @Nested and at the root alike', (_title, make) => {
      const task = make();
      expect(safeParseDto(Parse_Envelope, { task })).toStrictEqual({ success: true, data: { task } });
      expect(safeParseDto(Parse_Task, task)).toStrictEqual({ success: true, data: task });
    });

    it('no getter is called on a class instance zod does not read', () => {
      let reads = 0;
      const conn = new Parse_Conn();
      Object.defineProperty(conn, 'lazy', {
        enumerable: true,
        get: () => {
          reads += 1;
          return {};
        },
      });
      expect(safeParseDto(Parse_Envelope, { task: { name: 'x', conn } }).success).toBe(true);
      expect(reads).toBe(0);
    });
  });

  describe('rejects', () => {
    it.each<[string, () => unknown]>([
      ['returns a deep value', () => nestedObjects(100)],
      [
        'throws',
        () => {
          throw new Error('boom');
        },
      ],
    ])('a getter on an unknown key that %s is never called: UNKNOWN_FIELD', (_title, get) => {
      let reads = 0;
      const task = Object.defineProperty({ name: 'x' }, 'extra', {
        enumerable: true,
        get: () => {
          reads += 1;
          return get();
        },
      });
      expect(safeParseDto(Parse_Envelope, { task })).toStrictEqual({
        success: false,
        details: [{ field: 'task.extra', code: 'UNKNOWN_FIELD' }],
      });
      expect(reads).toBe(0);
    });
  });
});

describe('safeParseDto: one depth limit over the whole input', () => {
  const path = (field: string, segment: string | number, count: number): string =>
    [field, ...Array.from({ length: count }, () => String(segment))].join('.');

  describe('accepts', () => {
    it.each<[string, Record<string, unknown>]>([
      ['32 levels of objects, the root included', { meta: nestedObjects(31) }],
      ['64 levels of objects and arrays below the root', { anything: nestedArrays(64) }],
      ['class instances (leaves)', { anything: chain(500, (next) => new Parse_Linked(next as Parse_Linked)) }],
      ['a value shared by two fields', { meta: nestedObjects(31), loose: nestedObjects(31) }],
      ['z.json() (no limit of its own)', { json: nestedObjects(31) }],
    ])('%s', (_title, input) => {
      expect(safeParseDto(Parse_Open, input).success).toBe(true);
    });

    it('a self-referencing DTO: 32 levels, the root included', () => {
      expect(
        safeParseDto(
          Parse_Chain,
          chain(32, (next) => (next === undefined ? {} : { next })),
        ).success,
      ).toBe(true);
    });

    it('a nested DTO counts from the root of the parse: one level less inside an envelope', () => {
      expect(safeParseDto(Parse_OpenEnvelope, { body: { meta: nestedObjects(30) } }).success).toBe(true);
    });
  });

  describe('rejects', () => {
    it.each<[string, Record<string, unknown>, string]>([
      ['a record of 200 levels', { meta: nestedObjects(200) }, path('meta', 'a', 31)],
      ['a record one level too deep', { meta: nestedObjects(32) }, path('meta', 'a', 31)],
      ['z.any() holding 6000 levels of arrays', { anything: nestedArrays(6000) }, path('anything', 0, 64)],
      ['a loose object', { loose: { a: nestedObjects(200) } }, path('loose', 'a', 31)],
      ['a catchall object', { caught: { a: nestedObjects(200) } }, path('caught', 'a', 31)],
      ['z.json()', { json: nestedObjects(200) }, path('json', 'a', 31)],
    ])('%s: TOO_DEEP', (_title, input, field) => {
      const detail = { field, code: 'TOO_DEEP', params: { max: 32 } };
      expect(safeParseDto(Parse_Open, input)).toStrictEqual({ success: false, details: [detail] });
      expect(thrown(() => parseDto(Parse_Open, input), DtoValidationError).details).toStrictEqual([detail]);
    });

    it('inside an envelope, the same input is one level deeper', () => {
      expect(safeParseDto(Parse_OpenEnvelope, { body: { meta: nestedObjects(31) } })).toStrictEqual({
        success: false,
        details: [{ field: path('body.meta', 'a', 30), code: 'TOO_DEEP', params: { max: 32 } }],
      });
    });

    it('a cycle (in-process input) is TOO_DEEP, never a throw', () => {
      const meta: Record<string, unknown> = {};
      meta.self = meta;
      expect(safeParseDto(Parse_Open, { meta })).toStrictEqual({
        success: false,
        details: [{ field: path('meta', 'self', 31), code: 'TOO_DEEP', params: { max: 32 } }],
      });
    });

    it('a self-referencing DTO: TOO_DEEP at the 33rd level', () => {
      expect(
        safeParseDto(
          Parse_Chain,
          chain(33, (next) => (next === undefined ? {} : { next })),
        ),
      ).toStrictEqual({
        success: false,
        details: [{ field: path('next', 'next', 31), code: 'TOO_DEEP', params: { max: 32 } }],
      });
    });
  });

  describe('edge cases', () => {
    it('checked before the parse: TOO_DEEP comes alone', () => {
      expect(safeParseDto(Parse_Open, { name: 'toolong', meta: nestedObjects(200) })).toStrictEqual({
        success: false,
        details: [{ field: path('meta', 'a', 31), code: 'TOO_DEEP', params: { max: 32 } }],
      });
    });
  });
});

describe('safeParseDto: the maxDepth option and @Dto maxDepth', () => {
  @Dto('Parse_Tree', { maxDepth: 3 })
  class Parse_Tree {
    @Optional() @Nested(() => Parse_Tree) child?: Parse_Tree | null;
  }

  const tree = (levels: number): unknown => chain(levels, (next) => (next === undefined ? {} : { child: next }));

  describe('accepts', () => {
    it('a per-call limit above the default', () => {
      expect(
        safeParseDto(
          Parse_Chain,
          chain(40, (next) => (next === undefined ? {} : { next })),
          { maxDepth: 40 },
        ).success,
      ).toBe(true);
    });

    it("the root DTO's own limit", () => {
      expect(safeParseDto(Parse_Tree, tree(3)).success).toBe(true);
    });
  });

  describe('rejects', () => {
    it('a per-call limit below the default', () => {
      expect(
        safeParseDto(
          Parse_Chain,
          chain(3, (next) => (next === undefined ? {} : { next })),
          { maxDepth: 2 },
        ),
      ).toStrictEqual({
        success: false,
        details: [{ field: 'next.next', code: 'TOO_DEEP', params: { max: 2 } }],
      });
    });

    it("the root DTO's own limit wins over the per-call one", () => {
      expect(safeParseDto(Parse_Tree, tree(4), { maxDepth: 100 })).toStrictEqual({
        success: false,
        details: [{ field: 'child.child.child', code: 'TOO_DEEP', params: { max: 3 } }],
      });
      expect(thrown(() => parseDto(Parse_Tree, tree(4)), DtoValidationError).details).toStrictEqual([
        { field: 'child.child.child', code: 'TOO_DEEP', params: { max: 3 } },
      ]);
    });

    it.each<[unknown]>([[0], [257], [1.5], ['5']])('maxDepth %j throws', (maxDepth) => {
      expect(() => safeParseDto(Parse_Chain, {}, { maxDepth: maxDepth as number })).toThrow(
        'nest-zod-kit: parse options: maxDepth must be a whole number from 1 to 256',
      );
    });
  });

  describe('edge cases', () => {
    it("a nested DTO's own limit does not apply: only the root's", () => {
      @Dto('Parse_TreeHolder')
      class Parse_TreeHolder {
        @Nested(() => Parse_Tree) tree!: Parse_Tree;
      }
      expect(safeParseDto(Parse_TreeHolder, { tree: tree(10) }).success).toBe(true);
    });

    it('a DTO with a protected constructor parses (types #4)', () => {
      @Dto('Parse_Protected')
      class Parse_Protected {
        @Str({ max: 5 }) name!: string;
        protected constructor() {
          // A factory builds it.
        }
      }
      expect(safeParseDto(Parse_Protected, { name: 'a' })).toStrictEqual({ success: true, data: { name: 'a' } });
      expect(parseDto(Parse_Protected, { name: 'a' })).toStrictEqual({ name: 'a' });
    });
  });
});
