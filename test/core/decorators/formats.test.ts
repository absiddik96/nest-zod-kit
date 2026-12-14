import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  Dto,
  type DtoClass,
  Email,
  type FieldDecorator,
  Format,
  type HashAlgorithm,
  type HashEncoding,
  Optional,
  schemaOf,
  type StringFormat,
  translateDetails,
  Url,
  Uuid,
  type UuidVersion,
  z,
} from '../../../src/core/index.js';
import { fail, ok, prop, respond, respondFail, uniqueName, wrongTypes } from '../helpers.js';

const WRONG_TYPES = wrongTypes('a@b.co');

/** A DTO with one optional field `value` checked by `decorator`. */
function single(name: string, decorator: FieldDecorator<string>): DtoClass<{ value?: string | null }> {
  @Dto(name)
  class Single {
    @Optional() @decorator value?: string | null;
  }
  return Single;
}

describe('@Email', () => {
  @Dto('Fmt_Email')
  class Fmt_Email {
    @Email() email!: string;
    @Optional() @Email({ lowercase: false, max: 20 }) cased?: string | null;
    @Optional() @Email({}, (s) => s.endsWith('@acme.com')) work?: string | null;
    @Optional() @Email({ error: 'FMT_BAD_EMAIL', message: { en: 'Bad email' } }) custom?: string | null;
  }

  describe('accepts', () => {
    it.each([
      ['a@b.co', 'a@b.co'],
      [' A@B.com ', 'a@b.com'],
      ['A+Tag@Example.COM', 'a+tag@example.com'],
      ['first.last@sub.example.org', 'first.last@sub.example.org'],
      ["o'brien_x-y@example.com", "o'brien_x-y@example.com"],
      ['a@xn--mnchen-3ya.de', 'a@xn--mnchen-3ya.de'],
      [`${'a'.repeat(248)}@b.com`, `${'a'.repeat(248)}@b.com`],
    ])('%j → %j', (email, expected) => {
      expect(ok(Fmt_Email, { email })).toEqual({ email: expected });
    });

    it('lowercase: false keeps the case', () => {
      expect(ok(Fmt_Email, { email: 'a@b.co', cased: ' X@Y.Com ' })).toEqual({ email: 'a@b.co', cased: 'X@Y.Com' });
    });
  });

  describe('rejects', () => {
    it.each([
      ['nope'],
      ['a@b'],
      ['a@localhost'],
      ['a@b.c'],
      ['a b@c.com'],
      ['a@b..com'],
      ['.a@b.com'],
      ['a@-b.com'],
      ['"a"@b.com'],
      ['@b.com'],
      ['a@'],
      ['a@@b.com'],
      ['a@münchen.de'],
      ['ü@b.com'],
    ])('%j → INVALID_EMAIL', (email) => {
      expect(fail(Fmt_Email, { email })).toEqual([
        { field: 'email', code: 'INVALID_EMAIL', params: { format: 'email' } },
      ]);
    });

    it('255 characters → TOO_LONG (254 is the default max)', () => {
      expect(fail(Fmt_Email, { email: `${'a'.repeat(249)}@b.com` })).toEqual([
        { field: 'email', code: 'TOO_LONG', params: { max: 254 } },
      ]);
    });

    it('an over-long value that is not an email either → only TOO_LONG: the format never runs on it', () => {
      expect(fail(Fmt_Email, { email: `${'a'.repeat(300)} not an email` })).toEqual([
        { field: 'email', code: 'TOO_LONG', params: { max: 254 } },
      ]);
    });

    it('a custom max', () => {
      expect(fail(Fmt_Email, { email: 'a@b.co', cased: 'abcdefghijkl@example.com' })).toEqual([
        { field: 'cased', code: 'TOO_LONG', params: { max: 20 } },
      ]);
    });

    it.each(WRONG_TYPES)('a %s → INVALID_TYPE', (_, email) => {
      expect(fail(Fmt_Email, { email })).toEqual([
        { field: 'email', code: 'INVALID_TYPE', params: { expected: 'string' } },
      ]);
    });

    it.each([
      ['missing', {}],
      ['null', { email: null }],
      ['""', { email: '' }],
      ['whitespace', { email: ' ' }],
    ])('required and %s → REQUIRED', (_, input) => {
      expect(fail(Fmt_Email, input)).toEqual([{ field: 'email', code: 'REQUIRED' }]);
    });
  });

  describe('edge cases', () => {
    it.each([
      ['null', null],
      ['""', ''],
      ['whitespace', '  '],
    ])('@Optional and %s → null', (_, cased) => {
      expect(ok(Fmt_Email, { email: 'a@b.co', cased })).toEqual({ email: 'a@b.co', cased: null });
    });

    it('the extend callback sees the lowercased value', () => {
      expect(ok(Fmt_Email, { email: 'a@b.co', work: 'Me@Acme.com' }).work).toBe('me@acme.com');
      expect(fail(Fmt_Email, { email: 'a@b.co', work: 'me@other.com' })).toEqual([
        { field: 'work', code: 'INVALID_FORMAT', params: { format: 'ends_with' } },
      ]);
    });

    it('the field error and message', () => {
      const details = fail(Fmt_Email, { email: 'a@b.co', custom: 'x' });
      expect(details).toEqual([{ field: 'custom', code: 'FMT_BAD_EMAIL', params: { format: 'email' } }]);
      expect(translateDetails(details, 'en')[0]?.message).toBe('Bad email');
    });
  });

  describe('declaration errors', () => {
    it.each<[number, string]>([
      [-1, 'nest-zod-kit: @Email: max must be a whole number >= 1.'],
      [1.5, 'nest-zod-kit: @Email: max must be a whole number >= 1.'],
      [0, 'nest-zod-kit: @Email: max must be a whole number >= 1.'],
    ])('max %s throws when the decorator is created', (max, message) => {
      expect(() => Email({ max })).toThrow(message);
    });
  });

  describe('OpenAPI', () => {
    it('keeps format: email, minLength 1 and maxLength', () => {
      expect(prop(Fmt_Email, 'Fmt_Email', 'email')).toMatchObject({
        type: 'string',
        format: 'email',
        minLength: 1,
        maxLength: 254,
      });
      expect(prop(Fmt_Email, 'Fmt_Email', 'cased')).toMatchObject({
        type: 'string',
        format: 'email',
        minLength: 1,
        maxLength: 20,
        nullable: true,
      });
    });
  });
});

describe('@Email: a value with a length that is not a string', () => {
  @Dto('Fmt_EmailLength')
  class Fmt_EmailLength {
    @Email({ max: 20 }) email!: string;
    @Optional() @Email({}, (e) => e.min(3)) extended?: string | null;
  }

  it.each<[string, unknown]>([
    ['a length that is an object', { length: { toString: null } }],
    ['a numeric length', { length: 5 }],
  ])('%s → INVALID_TYPE, never a TypeError', (_label, value) => {
    expect(fail(Fmt_EmailLength, { email: value, extended: value })).toEqual([
      { field: 'email', code: 'INVALID_TYPE', params: { expected: 'string' } },
      { field: 'extended', code: 'INVALID_TYPE', params: { expected: 'string' } },
    ]);
  });
});

describe('@Url', () => {
  @Dto('Fmt_Url')
  class Fmt_Url {
    @Url() site!: string;
    @Optional() @Url({ protocols: ['https'], max: 30 }) secure?: string | null;
    @Optional() @Url({}, (s) => s.startsWith('https://acme.')) acme?: string | null;
    @Optional() @Url({ protocols: ['git+ssh'] }) repo?: string | null;
  }

  describe('accepts', () => {
    it.each([
      [' https://example.com/a?b=1 ', 'https://example.com/a?b=1'],
      ['http://localhost:3000', 'http://localhost:3000'],
      ['http://x', 'http://x'],
      ['http://[::1]:80', 'http://[::1]:80'],
      ['https://user:pw@a.co', 'https://user:pw@a.co'],
      ['HTTPS://A.CO', 'HTTPS://A.CO'],
    ])('%j → %j', (site, expected) => {
      expect(ok(Fmt_Url, { site })).toEqual({ site: expected });
    });

    it('a custom protocol with regex characters is matched literally', () => {
      expect(ok(Fmt_Url, { site: 'https://a.co', repo: 'git+ssh://host/repo' }).repo).toBe('git+ssh://host/repo');
      expect(ok(Fmt_Url, { site: 'https://a.co', repo: 'GIT+SSH://host/repo' }).repo).toBe('GIT+SSH://host/repo');
    });
  });

  describe('rejects', () => {
    it.each([
      ['javascript:alert(1)'],
      ['data:text/html,hi'],
      ['ftp://x.com'],
      ['mailto:a@b.co'],
      ['file:///etc/passwd'],
      ['example.com'],
      ['/relative/path'],
      ['//x.com'],
      ['https://'],
      ['http://'],
      ['not a url'],
      // WHATWG `URL` accepts these after reading them its own way; other parsers read them differently.
      ['http:example.com'],
      ['http:/x'],
      ['https:/evil.com/p'],
      // No host: `URL` reads `evil.com` as the host, RFC 3986 parsers as a path (decorators N7).
      ['https:///evil.com'],
      ['https://?q=1'],
      ['https://#x'],
      ['https:////evil.com'],
      ['https:\\\\evil.com'],
      ['https://a.co\\evil.com'],
      ['\u0000https://a.com'],
      ['https://a.com\u0000'],
      ['https://a.com/\u007F'],
      ['https://a.com/ b'],
      ['https://a.com/\tb'],
    ])('%j → INVALID_URL', (site) => {
      expect(fail(Fmt_Url, { site })).toEqual([{ field: 'site', code: 'INVALID_URL', params: { format: 'url' } }]);
    });

    it.each([
      ['secure', 'http://a.co'],
      ['repo', 'gitxssh://host/repo'],
      ['repo', 'https://a.co'],
      ['secure', 'https:a.co'],
      ['secure', 'https:/a.co'],
    ])('%s: %j is not an allowed protocol', (field, value) => {
      expect(fail(Fmt_Url, { site: 'https://a.co', [field]: value })).toEqual([
        { field, code: 'INVALID_URL', params: { format: 'url' } },
      ]);
    });

    it.each([
      ['site', `https://a.co/${'a'.repeat(2036)}`, 2048],
      ['site', `javascript:${'a'.repeat(3000)}`, 2048],
      ['secure', `https://${'a'.repeat(20)}.co`, 30],
      ['secure', `ftp://${'a'.repeat(30)}`, 30],
    ])('%s over its max → only TOO_LONG (the format never runs on it)', (field, value, max) => {
      expect(fail(Fmt_Url, { site: 'https://a.co', [field]: value })).toEqual([
        { field, code: 'TOO_LONG', params: { max } },
      ]);
    });

    it.each(WRONG_TYPES)('a %s → INVALID_TYPE', (_, site) => {
      expect(fail(Fmt_Url, { site })).toEqual([
        { field: 'site', code: 'INVALID_TYPE', params: { expected: 'string' } },
      ]);
    });

    it.each([
      ['missing', {}],
      ['null', { site: null }],
      ['""', { site: '' }],
    ])('required and %s → REQUIRED', (_, input) => {
      expect(fail(Fmt_Url, input)).toEqual([{ field: 'site', code: 'REQUIRED' }]);
    });
  });

  describe('edge cases', () => {
    it('max is inclusive', () => {
      const site = `https://a.co/${'a'.repeat(2035)}`;
      expect(site).toHaveLength(2048);
      expect(ok(Fmt_Url, { site }).site).toBe(site);
      expect(ok(Fmt_Url, { site: 'https://a.co', secure: `https://${'a'.repeat(19)}.co` }).secure).toHaveLength(30);
    });

    it('@Optional and blank → null', () => {
      expect(ok(Fmt_Url, { site: 'https://a.co', secure: '  ', repo: null })).toEqual({
        site: 'https://a.co',
        secure: null,
        repo: null,
      });
    });

    it('the extend callback', () => {
      expect(ok(Fmt_Url, { site: 'https://a.co', acme: 'https://acme.com' }).acme).toBe('https://acme.com');
      expect(fail(Fmt_Url, { site: 'https://a.co', acme: 'https://evil.com' })).toEqual([
        { field: 'acme', code: 'INVALID_FORMAT', params: { format: 'starts_with' } },
      ]);
    });

    it('an empty protocol list is a declaration error', () => {
      expect(() => Url({ protocols: [] })).toThrow('nest-zod-kit: @Url: protocols must not be empty.');
    });

    it('a file URL has no host: file:/// is accepted with the file protocol, a host-less https:/// is not (decorators N7)', () => {
      const dto = single('Fmt_UrlFile', Url({ protocols: ['file', 'https'] }));
      expect(ok(dto, { value: 'file:///etc/hosts' })).toEqual({ value: 'file:///etc/hosts' });
      expect(fail(dto, { value: 'https:///etc/hosts' })).toEqual([
        { field: 'value', code: 'INVALID_URL', params: { format: 'url' } },
      ]);
    });

    it('protocols are matched in any letter case', () => {
      const dto = single('Fmt_UrlUpper', Url({ protocols: ['HTTPS', 'Git+SSH'] }));
      expect(ok(dto, { value: 'https://a.co' })).toEqual({ value: 'https://a.co' });
      expect(ok(dto, { value: 'git+ssh://host/repo' })).toEqual({ value: 'git+ssh://host/repo' });
      expect(fail(dto, { value: 'http://a.co' })).toEqual([
        { field: 'value', code: 'INVALID_URL', params: { format: 'url' } },
      ]);
    });

    it.each(['https:', 'http://', 'a b', '1http', ''])('protocol %j is not a scheme: a declaration error', (name) => {
      expect(() => Url({ protocols: [name] })).toThrow(`nest-zod-kit: @Url: '${name}' is not a URL scheme`);
    });

    it('a max that is not a whole number >= 1 is a declaration error', () => {
      expect(() => Url({ max: -5 })).toThrow('nest-zod-kit: @Url: max must be a whole number >= 1.');
      expect(() => Url({ max: 0 })).toThrow('nest-zod-kit: @Url: max must be a whole number >= 1.');
    });

    it('max aborts: the extend callback never runs on an over-long value', () => {
      const rule = vi.fn(() => true);
      @Dto(uniqueName('Fmt_UrlRule'))
      class Fmt_UrlRule {
        @Url({ max: 12 }, (s) => s.refine(rule)) site!: string;
      }
      expect(fail(Fmt_UrlRule, { site: 'https://example.com' })).toEqual([
        { field: 'site', code: 'TOO_LONG', params: { max: 12 } },
      ]);
      expect(rule).not.toHaveBeenCalled();
    });
  });

  describe('OpenAPI', () => {
    it('shows format: uri, minLength 1 and maxLength', () => {
      expect(prop(Fmt_Url, 'Fmt_Url', 'site')).toEqual({
        type: 'string',
        format: 'uri',
        minLength: 1,
        maxLength: 2048,
      });
    });

    it('protocols add no pattern (the scheme check is code, not a regex)', () => {
      expect(prop(Fmt_Url, 'Fmt_Url', 'secure')).toEqual({
        type: 'string',
        format: 'uri',
        minLength: 1,
        maxLength: 30,
        nullable: true,
      });
    });
  });
});

describe('@Uuid', () => {
  const SAMPLES: Record<UuidVersion, string> = {
    v1: 'c232ab00-9414-11ec-b3c8-9f6bdeced846',
    v2: '000003e8-3a2b-21ed-b100-325096b39f47',
    v3: '5df41881-3aed-3515-88a7-2f4a814cf09e',
    v4: '919108f7-52d1-4320-9bac-f847db4148a8',
    v5: '2ed6657d-e927-568b-95e1-2665a8aea6a2',
    v6: '1ec9414c-232a-6b00-b3c8-9f6bdeced846',
    v7: '017f22e2-79b0-7cc3-98c4-dc0c0c07398f',
    v8: '320c3d4d-cc00-875b-8ec9-32d5f69181c0',
  };
  const versions = Object.keys(SAMPLES) as UuidVersion[];
  const byVersion = Object.fromEntries(versions.map((v) => [v, single(`Fmt_Uuid_${v}`, Uuid({ version: v }))]));
  const pairs = versions.flatMap((version) => versions.map((sample) => [version, sample] as const));

  @Dto('Fmt_Uuid')
  class Fmt_Uuid {
    @Uuid() id!: string;
    @Optional() @Uuid({}, (s) => s.transform((v) => v.toLowerCase())) lower?: string | null;
    @Optional() @Uuid({ error: 'FMT_BAD_ID' }) custom?: string | null;
  }

  describe('accepts', () => {
    it.each(versions)('any version: %s', (version) => {
      expect(ok(Fmt_Uuid, { id: SAMPLES[version] })).toEqual({ id: SAMPLES[version] });
    });

    it.each([
      ['nil', '00000000-0000-0000-0000-000000000000'],
      ['max', 'ffffffff-ffff-ffff-ffff-ffffffffffff'],
      ['uppercase', '919108F7-52D1-4320-9BAC-F847DB4148A8'],
      ['padded', ' 919108f7-52d1-4320-9bac-f847db4148a8 '],
    ])('%s: %j', (_, id) => {
      expect(ok(Fmt_Uuid, { id }).id).toBe(id.trim());
    });
  });

  describe('rejects', () => {
    it.each([
      ['not-a-uuid'],
      ['{919108f7-52d1-4320-9bac-f847db4148a8}'],
      ['919108f752d143209bacf847db4148a8'],
      ['919108f7-52d1-0320-9bac-f847db4148a8'],
      ['919108f7-52d1-4320-cbac-f847db4148a8'],
      ['919108f7-52d1-4320-9bac-f847db4148a'],
      ['919108g7-52d1-4320-9bac-f847db4148a8'],
      ['FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF'],
    ])('%j → INVALID_FORMAT', (id) => {
      expect(fail(Fmt_Uuid, { id })).toEqual([{ field: 'id', code: 'INVALID_FORMAT', params: { format: 'uuid' } }]);
    });

    it.each(WRONG_TYPES)('a %s → INVALID_TYPE', (_, id) => {
      expect(fail(Fmt_Uuid, { id })).toEqual([{ field: 'id', code: 'INVALID_TYPE', params: { expected: 'string' } }]);
    });

    it.each([
      ['missing', {}],
      ['null', { id: null }],
      ['whitespace', { id: ' ' }],
    ])('required and %s → REQUIRED', (_, input) => {
      expect(fail(Fmt_Uuid, input)).toEqual([{ field: 'id', code: 'REQUIRED' }]);
    });
  });

  describe('edge cases', () => {
    it.each(pairs)('version %s and a %s sample', (version, sample) => {
      const dto = byVersion[version] as DtoClass<{ value?: string | null }>;
      const value = SAMPLES[sample];
      if (version === sample) expect(ok(dto, { value })).toEqual({ value });
      else
        expect(fail(dto, { value })).toEqual([{ field: 'value', code: 'INVALID_FORMAT', params: { format: 'uuid' } }]);
    });

    it.each(['v9', 'v0', 'V4', 'uuid'])('version %j is a declaration error', (version) => {
      expect(() => Uuid({ version: version as UuidVersion })).toThrow(
        'nest-zod-kit: @Uuid: version must be one of v1, v2, v3, v4, v5, v6, v7, v8.',
      );
    });

    it('the extend callback can transform', () => {
      expect(ok(Fmt_Uuid, { id: SAMPLES.v4, lower: SAMPLES.v4.toUpperCase() })).toEqual({
        id: SAMPLES.v4,
        lower: SAMPLES.v4,
      });
    });

    it('the field error and @Optional blank', () => {
      expect(fail(Fmt_Uuid, { id: SAMPLES.v4, custom: 'x' })).toEqual([
        { field: 'custom', code: 'FMT_BAD_ID', params: { format: 'uuid' } },
      ]);
      expect(ok(Fmt_Uuid, { id: SAMPLES.v4, custom: '' })).toEqual({ id: SAMPLES.v4, custom: null });
    });
  });

  describe('OpenAPI', () => {
    it('shows format: uuid and minLength 1', () => {
      expect(prop(Fmt_Uuid, 'Fmt_Uuid', 'id')).toMatchObject({ type: 'string', format: 'uuid', minLength: 1 });
    });
  });
});

describe('@Format', () => {
  const SAMPLES: Record<string, readonly [valid: string, invalid: string]> = {
    ipv4: ['192.168.0.1', '999.1.1.1'],
    ipv6: ['2001:db8::1', '2001:db8::g'],
    cidrv4: ['10.0.0.0/8', '10.0.0.0/33'],
    cidrv6: ['2001:db8::/32', '2001:db8::/129'],
    mac: ['00:1a:2b:3c:4d:5e', '00:1a:2b:3c:4d'],
    hostname: ['api.example.com', 'a b'],
    base64: ['aGk=', 'aGk'],
    base64url: ['aGk', 'a+b/'],
    hex: ['beef', 'xyz'],
    jwt: ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln', 'a.b'],
    e164: ['+8801711111111', '017'],
    emoji: ['😀', 'a'],
    guid: ['3f2504e0-4f89-41d3-9a0c-0305e82c3301', 'not-a-guid'],
    ulid: ['01ARZ3NDEKTSV4RRFFQ69G5FAV', 'x'],
    nanoid: ['V1StGXR8_Z5jdHi6B-myT', 'short'],
    cuid: ['cjld2cjxh0000qzrmn831i7rn', 'xjld2cjxh0000qzrmn831i7rn'],
    cuid2: ['tz4a98xxat96iws9zmbrgj3a', 'NOT-cuid2'],
    xid: ['9m4e2mr0ui3e8a215n4g', 'x'],
    ksuid: ['0ujtsYcgvSTl8PAuAdqWYSMnLOv', 'x'],
  };
  const algorithms: HashAlgorithm[] = ['md5', 'sha1', 'sha256', 'sha384', 'sha512'];
  const encodings: HashEncoding[] = ['hex', 'base64', 'base64url'];
  for (const algorithm of algorithms) {
    for (const encoding of encodings) {
      const digest = createHash(algorithm).update('nest-zod-kit').digest(encoding);
      SAMPLES[`${algorithm}_${encoding}`] = [digest, digest.slice(1)];
    }
  }
  const names = Object.keys(SAMPLES) as StringFormat[];
  const dtos = Object.fromEntries(names.map((name) => [name, single(`Fmt_Format_${name}`, Format(name))]));
  const dtoOf = (name: string) => dtos[name] as DtoClass<{ value?: string | null }>;
  const sample = (name: string) => SAMPLES[name] ?? ['', ''];

  @Dto('Fmt_Format')
  class Fmt_Format {
    @Optional() @Format('e164', { error: 'FMT_INVALID_PHONE' }) phone?: string | null;
    @Optional() @Format('hex', { max: 4 }) hex?: string | null;
    @Optional() @Format('ipv4', {}, (s) => s.startsWith('10.')) internal?: string | null;
  }

  describe('accepts', () => {
    it.each(names)('%s: a valid value, trimmed', (name) => {
      const [valid] = sample(name);
      expect(ok(dtoOf(name), { value: ` ${valid} ` })).toEqual({ value: valid });
    });
  });

  describe('rejects', () => {
    it.each(names)('%s: an invalid value → INVALID_FORMAT with the format name', (name) => {
      const [, invalid] = sample(name);
      expect(fail(dtoOf(name), { value: invalid })).toEqual([
        { field: 'value', code: 'INVALID_FORMAT', params: { format: name } },
      ]);
    });

    it.each(WRONG_TYPES)('a %s → INVALID_TYPE', (_, value) => {
      expect(fail(dtoOf('ipv4'), { value })).toEqual([
        { field: 'value', code: 'INVALID_TYPE', params: { expected: 'string' } },
      ]);
    });

    it('over the default max of 2048 → TOO_LONG, without INVALID_FORMAT', () => {
      expect(fail(dtoOf('hex'), { value: 'a'.repeat(2049) })).toEqual([
        { field: 'value', code: 'TOO_LONG', params: { max: 2048 } },
      ]);
      expect(ok(dtoOf('hex'), { value: 'a'.repeat(2048) }).value).toHaveLength(2048);
    });

    it('a custom max', () => {
      expect(fail(Fmt_Format, { hex: 'abcdef' })).toEqual([{ field: 'hex', code: 'TOO_LONG', params: { max: 4 } }]);
      expect(ok(Fmt_Format, { hex: 'abcd' })).toEqual({ hex: 'abcd' });
    });

    it('an over-long value that is not in the format either → only TOO_LONG', () => {
      expect(fail(Fmt_Format, { hex: 'xyzxyz' })).toEqual([{ field: 'hex', code: 'TOO_LONG', params: { max: 4 } }]);
    });

    it('a max that is not a whole number >= 1 is a declaration error', () => {
      expect(() => Format('hex', { max: 0.5 })).toThrow('nest-zod-kit: @Format: max must be a whole number >= 1.');
      expect(() => Format('hex', { max: 0 })).toThrow('nest-zod-kit: @Format: max must be a whole number >= 1.');
    });

    it('an unknown format name is a declaration error', () => {
      // @ts-expect-error not a known format
      expect(() => Format('ipv5')).toThrow("nest-zod-kit: @Format: unknown format 'ipv5'.");
      // @ts-expect-error not a known hash
      expect(() => Format('sha3_hex')).toThrow(/unknown format 'sha3_hex'/);
      // @ts-expect-error an inherited key is not a format
      expect(() => Format('constructor')).toThrow(/unknown format 'constructor'/);
    });
  });

  describe('edge cases', () => {
    it('the field error replaces INVALID_FORMAT', () => {
      expect(fail(Fmt_Format, { phone: '017' })).toEqual([
        { field: 'phone', code: 'FMT_INVALID_PHONE', params: { format: 'e164' } },
      ]);
    });

    it('the extend callback', () => {
      expect(ok(Fmt_Format, { internal: '10.1.2.3' })).toEqual({ internal: '10.1.2.3' });
      expect(fail(Fmt_Format, { internal: '192.168.0.1' })).toEqual([
        { field: 'internal', code: 'INVALID_FORMAT', params: { format: 'starts_with' } },
      ]);
    });

    it.each([
      ['null', null],
      ['""', ''],
      ['whitespace', ' '],
    ])('@Optional and %s → null', (_, value) => {
      expect(ok(dtoOf('jwt'), { value })).toEqual({ value: null });
    });
  });

  describe('OpenAPI', () => {
    // JSON Schema has no `guid` format; zod writes it as `uuid`.
    const openApiFormat = (name: string) => (name === 'guid' ? 'uuid' : name);

    it.each(names)('%s: shows the format, minLength 1 and maxLength', (name) => {
      expect(prop(dtoOf(name), `Fmt_Format_${name}`, 'value')).toMatchObject({
        type: 'string',
        format: openApiFormat(name),
        minLength: 1,
        maxLength: 2048,
        nullable: true,
      });
    });

    it('a hash format also shows its pattern', () => {
      expect(prop(dtoOf('sha256_hex'), 'Fmt_Format_sha256_hex', 'value')).toMatchObject({
        format: 'sha256_hex',
        pattern: '^[0-9a-fA-F]{64}$',
      });
    });
  });
});

describe('string formats in a response', () => {
  @Dto('Fmt_Response')
  class Fmt_Response {
    @Email() email!: string;
    @Url({ protocols: ['https'], max: 10 }) site!: string;
    @Uuid({ version: 'v7' }) id!: string;
    @Format('ipv4') ip!: string;
  }
  const sent = { email: ' Not An Email ', site: 'javascript:alert(1)', id: 'not-a-uuid', ip: 'x' };

  describe('accepts', () => {
    it('checks the type only: no trim, lowercase, length or format', () => {
      expect(respond(Fmt_Response, sent)).toEqual(sent);
    });

    it('strips unknown keys', () => {
      expect(respond(Fmt_Response, { ...sent, secret: 1 })).toEqual(sent);
    });
  });

  describe('rejects', () => {
    it.each(['email', 'site', 'id', 'ip'])('%s that is not a string → INVALID_TYPE', (key) => {
      expect(respondFail(Fmt_Response, { ...sent, [key]: 5 })).toEqual([
        { field: key, code: 'INVALID_TYPE', params: { expected: 'string' } },
      ]);
    });
  });
});

/** Applies `decorator` to a fresh DTO's `value` and builds its response schema. */
function responseOf(decorator: unknown): () => unknown {
  class Fmt_Untyped {
    value!: unknown;
  }
  (decorator as (target: object, key: string) => void)(Fmt_Untyped.prototype, 'value');
  Dto(uniqueName('Fmt_Untyped'))(Fmt_Untyped);
  return () => schemaOf(Fmt_Untyped, 'response');
}

describe('string formats in a response: an extend callback that changes the type', () => {
  @Dto('Fmt_ResponseTyped')
  class Fmt_ResponseTyped {
    @Email({ response: z.array(z.string()) }, (s) => s.transform((v) => v.split('@')).pipe(z.array(z.string())))
    parts!: string[];
    @Url({ response: z.union([z.string(), z.literal(false)]) }, (s) => s.or(z.literal(false))) site!: string | false;
    @Uuid({ response: z.union([z.string(), z.literal(0)]) }, (s) => s.or(z.literal(0))) id!: string | 0;
    @Format('ipv4', { response: z.array(z.string()) }, (s) => s.array()) ip!: string[];
  }

  describe('accepts', () => {
    it('with { response }: what the response schema says, as written', () => {
      const sent = { parts: ['a', 'b.c'], site: false, id: 0, ip: ['x'] };
      expect(respond(Fmt_ResponseTyped, sent)).toStrictEqual(sent);
    });

    it('the request gives the property type', () => {
      expect(ok(Fmt_ResponseTyped, { parts: 'a@b.co', site: false, id: 0, ip: ['1.2.3.4'] })).toStrictEqual({
        parts: ['a', 'b.co'],
        site: false,
        id: 0,
        ip: ['1.2.3.4'],
      });
    });
  });

  describe('rejects', () => {
    it('with { response }: what the response schema rejects', () => {
      expect(respondFail(Fmt_ResponseTyped, { parts: 'a@b.c', site: false, id: 0, ip: 'x' })).toStrictEqual([
        { field: 'parts', code: 'INVALID_TYPE', params: { expected: 'array' } },
        { field: 'ip', code: 'INVALID_TYPE', params: { expected: 'array' } },
      ]);
    });

    it.each<[string, unknown]>([
      ['@Email .transform()', Email({}, (s) => s.transform((v) => v.length))],
      ['@Url .transform()', Url({}, (s) => s.transform((v) => new URL(v)))],
      ['@Uuid .or()', Uuid({}, (s) => s.or(z.literal(0)))],
      ['@Format .nullable()', Format('ipv4', {}, (s) => s.nullable())],
    ])('%s without { response }: the response schema throws', (_label, decorator) => {
      expect(responseOf(decorator)).toThrow(
        "nest-zod-kit: 'Fmt_Untyped.value': its extend callback changes the value's type",
      );
    });
  });
});
