import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { DateOnly, Default, Doc, Dto, Email, Int, Optional, Str, Url } from '../../../src/core/index.js';
import { fail, ok, prop } from '../helpers.js';

@Dto('Doc_Job')
class Doc_Job {
  @Doc({ description: 'Company name', example: 'Acme' })
  @Str({ max: 50 })
  company!: string;

  // Decorators run bottom-up: the upper @Doc is applied last and wins on a conflict.
  @Doc({ description: 'Monthly salary in paisa' })
  @Doc({ description: 'overridden', example: 5_000_000, deprecated: true })
  @Optional()
  @Int({ min: 0 })
  salaryPaisa?: number | null;

  // @Doc below the type decorator works the same.
  @Optional() @Str({ max: 10 }) @Doc({ description: 'After the type decorator' }) note?: string | null;

  @Doc({ deprecated: false }) @Doc({ deprecated: true }) @Optional() @Str({ max: 5 }) revived?: string | null;

  @Doc({ example: 'hr@acme.com' }) @Default('jobs@acme.com') @Email() email!: string;
  @Doc({ example: 'https://acme.com' }) @Optional() @Url() site?: string | null;
  @Doc({ example: '2025-01-31' }) @Optional() @DateOnly() closesOn?: string | null;
  @Doc({ example: null }) @Optional() @Str({ max: 5 }) nullExample?: string | null;
}

@Dto('Doc_Alone')
class Doc_Alone {
  @Doc({ description: 'x' }) name!: string;
}

@Dto('Doc_Child')
class Doc_Child extends Doc_Job {
  @Doc({ description: 'Employer' }) @Str({ max: 50 }) declare company: string;
}

/** Only `@Doc` on an inherited field: the type and presence are inherited, the docs merge. */
@Dto('Doc_Example')
class Doc_Example extends Doc_Job {
  @Doc({ example: 'Initech' }) declare company: string;
  @Doc({ description: 'Still optional' }) declare note?: string | null;
}

describe('@Doc', () => {
  describe('OpenAPI', () => {
    it.each<[keyof Doc_Job, object]>([
      ['company', { type: 'string', minLength: 1, maxLength: 50, description: 'Company name', example: 'Acme' }],
      [
        'note',
        { type: 'string', minLength: 1, maxLength: 10, nullable: true, description: 'After the type decorator' },
      ],
      ['revived', { type: 'string', minLength: 1, maxLength: 5, nullable: true }],
      ['nullExample', { type: 'string', minLength: 1, maxLength: 5, nullable: true, example: null }],
    ])('%s → %j', (key, schema) => {
      expect(prop(Doc_Job, 'Doc_Job', key)).toEqual(schema);
    });
    it('stacked @Doc merge; the upper one wins on a conflict', () => {
      expect(prop(Doc_Job, 'Doc_Job', 'salaryPaisa')).toMatchObject({
        type: 'integer',
        nullable: true,
        description: 'Monthly salary in paisa',
        example: 5_000_000,
        deprecated: true,
      });
    });
    it('keeps examples and defaults on format decorators (they are built without transforms)', () => {
      expect(prop(Doc_Job, 'Doc_Job', 'email')).toMatchObject({
        format: 'email',
        default: 'jobs@acme.com',
        example: 'hr@acme.com',
      });
      expect(prop(Doc_Job, 'Doc_Job', 'site')).toMatchObject({ format: 'uri', example: 'https://acme.com' });
      expect(prop(Doc_Job, 'Doc_Job', 'closesOn')).toMatchObject({ format: 'date', example: '2025-01-31' });
    });
  });

  describe('accepts', () => {
    it('does not change parsing', () => {
      expect(ok(Doc_Job, { company: ' Acme ' })).toEqual({ company: 'Acme', email: 'jobs@acme.com' });
      expect(ok(Doc_Job, { company: 'A', salaryPaisa: 0, note: 'n' })).toEqual({
        company: 'A',
        salaryPaisa: 0,
        note: 'n',
        email: 'jobs@acme.com',
      });
    });
  });

  describe('rejects', () => {
    it('does not change validation', () => {
      expect(fail(Doc_Job, { company: '', salaryPaisa: -1 })).toEqual([
        { field: 'company', code: 'REQUIRED' },
        { field: 'salaryPaisa', code: 'TOO_SMALL', params: { min: 0 } },
      ]);
    });
  });

  describe('edge cases', () => {
    it('a static property throws', () => {
      expect(() => {
        class Doc_Static {
          @Doc({ description: 'x' }) static note: string;
          other?: string;
        }
        return Doc_Static;
      }).toThrow(
        "nest-zod-kit: @Doc cannot decorate a static property ('Doc_Static.note'). Decorate an instance property.",
      );
    });

    it('needs a type decorator', () => {
      expect(() => ok(Doc_Alone, { name: 'x' })).toThrow(/has no type decorator/);
    });
    it('a subclass can document an inherited field again', () => {
      expect(prop(Doc_Child, 'Doc_Child', 'company')).toMatchObject({ description: 'Employer' });
      expect(prop(Doc_Job, 'Doc_Job', 'company')).toMatchObject({ description: 'Company name' });
    });

    it('a subclass @Doc alone keeps the inherited type, presence and docs, and adds its own', () => {
      expect(prop(Doc_Example, 'Doc_Example', 'company')).toEqual({
        type: 'string',
        minLength: 1,
        maxLength: 50,
        description: 'Company name',
        example: 'Initech',
      });
      expect(prop(Doc_Example, 'Doc_Example', 'note')).toMatchObject({ nullable: true, description: 'Still optional' });
      expect(ok(Doc_Example, { company: 'A' })).toEqual({ company: 'A', email: 'jobs@acme.com' });
    });
  });
});
