import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import {
  ArrayOf,
  Dto,
  ObjectId,
  Optional,
  QueryArray,
  schemaOf,
  translateDetails,
  z,
} from '../../../src/core/index.js';
import { fail, ok, prop, respond, respondFail, uniqueName, wrongTypes } from '../helpers.js';

const ID = '65a1f0c2e4b0a1b2c3d4e5f6';
const INVALID = { code: 'INVALID_FORMAT', params: { format: 'objectId' } };

/** What a bson / mongoose `ObjectId` looks like to the response schema. */
class FakeObjectId {
  constructor(private readonly hex: string) {}
  toHexString(): string {
    return this.hex;
  }
}

describe('@ObjectId', () => {
  @Dto('Oid_Basic')
  class Oid_Basic {
    @ObjectId() id!: string;
    @Optional() @ObjectId({ error: 'OID_BAD_COMPANY', message: { en: 'Unknown company' } }) company?: string | null;
    @Optional() @ArrayOf(ObjectId(), { max: 3 }) tags?: string[] | null;
    @Optional() @QueryArray(ObjectId(), { max: 3 }) ids?: string[] | null;
    @Optional() @ObjectId({}, (s) => s.refine((v) => v !== '0'.repeat(24), 'OID_NIL')) notNil?: string | null;
  }

  describe('accepts', () => {
    it.each([
      [ID, ID],
      [` ${ID} `, ID],
      [ID.toUpperCase(), ID],
      ['000000000000000000000000', '000000000000000000000000'],
      ['FFFFFFFFFFFFFFFFFFFFFFFF', 'ffffffffffffffffffffffff'],
    ])('%j → %j (trimmed, lowercased)', (id, expected) => {
      expect(ok(Oid_Basic, { id })).toEqual({ id: expected });
    });

    it('as an @ArrayOf item and a @QueryArray item', () => {
      expect(ok(Oid_Basic, { id: ID, tags: [ID.toUpperCase()], ids: `${ID}, ${ID.toUpperCase()}` })).toEqual({
        id: ID,
        tags: [ID],
        ids: [ID, ID],
      });
    });
  });

  describe('rejects', () => {
    it.each([
      ['23 digits', ID.slice(1)],
      ['25 digits', `${ID}0`],
      ['a non-hex letter', `${ID.slice(1)}g`],
      ['a 0x prefix', `0x${ID.slice(2)}`],
      ['inner whitespace', `${ID.slice(0, 12)} ${ID.slice(13)}`],
      ['a very long value', 'a'.repeat(10_000)],
    ])('%s → INVALID_FORMAT', (_, id) => {
      expect(fail(Oid_Basic, { id })).toEqual([{ field: 'id', ...INVALID }]);
    });

    it.each(wrongTypes(ID))('a %s → INVALID_TYPE', (_, id) => {
      expect(fail(Oid_Basic, { id })).toEqual([{ field: 'id', code: 'INVALID_TYPE', params: { expected: 'string' } }]);
    });

    it.each([
      ['missing', {}],
      ['null', { id: null }],
      ['""', { id: '' }],
      ['whitespace', { id: '  ' }],
    ])('required and %s → REQUIRED', (_, input) => {
      expect(fail(Oid_Basic, input)).toEqual([{ field: 'id', code: 'REQUIRED' }]);
    });

    it('item errors carry their index', () => {
      expect(fail(Oid_Basic, { id: ID, tags: [ID, 'x'], ids: `${ID},nope` })).toEqual([
        { field: 'tags.1', ...INVALID },
        { field: 'ids.1', ...INVALID },
      ]);
    });
  });

  describe('edge cases', () => {
    it('the field error and its message', () => {
      const details = fail(Oid_Basic, { id: ID, company: 'x' });
      expect(details).toEqual([{ field: 'company', code: 'OID_BAD_COMPANY', params: { format: 'objectId' } }]);
      expect(translateDetails(details, 'en')[0]?.message).toBe('Unknown company');
    });

    it('the extend callback sees the lowercased value', () => {
      expect(fail(Oid_Basic, { id: ID, notNil: '0'.repeat(24) })).toEqual([{ field: 'notNil', code: 'OID_NIL' }]);
      expect(ok(Oid_Basic, { id: ID, notNil: ID.toUpperCase() })).toEqual({ id: ID, notNil: ID });
    });

    it.each([null, '', ' '])('@Optional and %j → null', (company) => {
      expect(ok(Oid_Basic, { id: ID, company })).toEqual({ id: ID, company: null });
    });
  });

  describe('response', () => {
    @Dto('Oid_Response')
    class Oid_Response {
      @ObjectId() id!: string;
      @Optional() @ArrayOf(ObjectId(), { max: 2 }) refs?: string[] | null;
    }

    it.each<[unknown, string]>([
      [ID, ID],
      [new FakeObjectId(ID), ID],
      [ID.toUpperCase(), ID.toUpperCase()],
      ['not an id', 'not an id'],
    ])('%j → %j (a string as it is, an ObjectId as its hex string)', (id, expected) => {
      expect(respond(Oid_Response, { id })).toEqual({ id: expected });
    });

    it('converts ObjectIds in an array', () => {
      expect(respond(Oid_Response, { id: ID, refs: [new FakeObjectId(ID), ID] })).toEqual({ id: ID, refs: [ID, ID] });
    });

    it.each<[string, unknown]>([
      ['a number', 5],
      ['a plain object', { id: ID }],
      ['toHexString that returns no string', { toHexString: () => 5 }],
      ['toHexString that is not a function', { toHexString: ID }],
    ])('%s → INVALID_TYPE', (_, id) => {
      expect(respondFail(Oid_Response, { id })).toEqual([
        { field: 'id', code: 'INVALID_TYPE', params: { expected: 'string' } },
      ]);
    });
  });

  describe('OpenAPI', () => {
    const INPUT_PATTERN = '^\\s*[0-9a-fA-F]{24}\\s*$';

    /** The output-side JSON Schema of one property (what a request schema gives after parsing). */
    function outputProp(key: string): unknown {
      const document = z.toJSONSchema(schemaOf(Oid_Basic), { io: 'output', target: 'openapi-3.0' }) as unknown as {
        definitions: Record<string, { properties: Record<string, unknown> }>;
      };
      return document.definitions.Oid_Basic?.properties[key];
    }

    it('the input side allows what the request accepts: surrounding whitespace and upper case', () => {
      expect(prop(Oid_Basic, 'Oid_Basic', 'id')).toStrictEqual({
        type: 'string',
        format: 'objectId',
        pattern: INPUT_PATTERN,
      });
    });

    it('the input pattern matches exactly what the request accepts', () => {
      const pattern = new RegExp(String(prop(Oid_Basic, 'Oid_Basic', 'id').pattern));
      for (const id of [ID, ` ${ID} `, ID.toUpperCase(), `\t${ID}\n`]) {
        expect(pattern.test(id)).toBe(true);
        expect(ok(Oid_Basic, { id }).id).toBe(ID);
      }
      for (const id of [ID.slice(1), `${ID}0`, `${ID.slice(1)}g`]) {
        expect(pattern.test(id)).toBe(false);
        expect(fail(Oid_Basic, { id })).toStrictEqual([{ field: 'id', ...INVALID }]);
      }
    });

    it('the output side is the normalized form: 24 lowercase hex digits', () => {
      expect(outputProp('id')).toStrictEqual({ type: 'string', format: 'objectId', pattern: '^[0-9a-f]{24}$' });
    });

    it('as an array item', () => {
      expect(prop(Oid_Basic, 'Oid_Basic', 'tags')).toStrictEqual({
        type: 'array',
        maxItems: 3,
        items: { type: 'string', format: 'objectId', pattern: INPUT_PATTERN },
        nullable: true,
      });
    });
  });
});

describe('@ObjectId in a response: an extend callback that changes the type', () => {
  @Dto('ObjectId_ResponseTyped')
  class ObjectId_ResponseTyped {
    @ObjectId({ response: z.object({ $oid: z.string() }) }, (s) =>
      s.transform((v) => ({ $oid: v })).pipe(z.object({ $oid: z.string() })),
    )
    ref!: { $oid: string };
    @ObjectId({}, (s) => s.refine((v) => !v.startsWith('0'))) id!: string;
    @ObjectId({ response: z.union([z.string(), z.literal(0)]) }, (s) => s.or(z.literal(0))) either!: string | 0;
  }

  describe('accepts', () => {
    it('with { response }: as written; a callback that keeps the type still writes an ObjectId as hex', () => {
      expect(
        respond(ObjectId_ResponseTyped, { ref: { $oid: 'x', extra: 1 }, id: new FakeObjectId(ID), either: 0 }),
      ).toStrictEqual({ ref: { $oid: 'x' }, id: ID, either: 0 });
    });
  });

  describe('rejects', () => {
    it('with { response }: what the response schema rejects', () => {
      expect(respondFail(ObjectId_ResponseTyped, { ref: ID, id: ID, either: true })).toStrictEqual([
        { field: 'ref', code: 'INVALID_TYPE', params: { expected: 'object' } },
        { field: 'either', code: 'INVALID_TYPE', params: { expected: 'union' } },
      ]);
    });

    it.each<[string, unknown]>([
      ['.transform()', ObjectId({}, (s) => s.transform((v) => v.length))],
      ['.or()', ObjectId({}, (s) => s.or(z.literal(0)))],
      ['.nullable()', ObjectId({}, (s) => s.nullable())],
    ])('%s without { response }: the response schema throws', (_label, decorator) => {
      class ObjectId_Untyped {
        value!: unknown;
      }
      (decorator as (target: object, key: string) => void)(ObjectId_Untyped.prototype, 'value');
      Dto(uniqueName('ObjectId_Untyped'))(ObjectId_Untyped);
      expect(() => schemaOf(ObjectId_Untyped, 'response')).toThrow(
        "nest-zod-kit: 'ObjectId_Untyped.value': its extend callback changes the value's type",
      );
    });
  });
});

describe('@ObjectId: the extend callback gets the parsed string', () => {
  @Dto('ObjectId_Callback')
  class ObjectId_Callback {
    @ObjectId({}, (s) => s.refine((v) => v === v.toLowerCase() && v === v.trim(), 'NOT_PARSED')) id!: string;
    @ObjectId({ response: z.string().nullable() }, (s) => s.nullable()) widened!: string | null;
  }

  it('accepts: the callback sees the trimmed, lowercased value', () => {
    expect(ok(ObjectId_Callback, { id: ` ${ID.toUpperCase()} `, widened: ID })).toEqual({ id: ID, widened: ID });
  });

  it('rejects: a callback cannot widen what a request accepts (null is still REQUIRED)', () => {
    expect(fail(ObjectId_Callback, { id: ID, widened: null })).toEqual([{ field: 'widened', code: 'REQUIRED' }]);
  });
});
