import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { assertDiscriminator } from '../../../src/core/decorators/one-of.js';
import { Doc, Dto, Enum, Field, Literal, Optional, Str, z } from '../../../src/core/index.js';
import type { DtoClass, SchemaMode } from '../../../src/core/metadata.js';
import { FieldSchemaError } from '../../../src/core/raw-schema.js';

@Dto('OneOf_Text')
class OneOf_Text {
  @Literal('text') type!: 'text';
}

@Dto('OneOf_Media')
class OneOf_Media {
  @Enum(['image', 'video']) type!: 'image' | 'video';
}

@Dto('OneOf_Optional')
class OneOf_Optional {
  @Optional() @Literal('opt') type?: 'opt' | null;
}

/** A field with only `@Doc`: no type decorator recorded. */
class OneOf_Untyped {
  @Doc({ description: 'x' }) type!: string;
}

@Dto('OneOf_Str')
class OneOf_Str {
  @Str({ max: 5 }) type!: string;
}

@Dto('OneOf_NoType')
class OneOf_NoType {
  @Str({ max: 5 }) kind!: string;
}

@Dto('OneOf_RawString')
class OneOf_RawString {
  @Field(z.string()) type!: string;
}

@Dto('OneOf_RawLiteral')
class OneOf_RawLiteral {
  @Field(z.literal('raw')) type!: 'raw';
}

/** The error `assertDiscriminator` throws for `variants`, or `undefined`. */
function problem(variants: readonly DtoClass[], mode: SchemaMode = 'request'): string | undefined {
  try {
    assertDiscriminator('type', variants, mode);
    return undefined;
  } catch (error) {
    expect(error).toBeInstanceOf(FieldSchemaError);
    return (error as Error).message;
  }
}

describe('assertDiscriminator', () => {
  describe('accepts', () => {
    it.each<[string, readonly DtoClass[]]>([
      ['@Literal variants', [OneOf_Text]],
      ['an @Enum variant', [OneOf_Text, OneOf_Media]],
      ['response schemas', [OneOf_Text, OneOf_Media]],
    ])('%s', (label, variants) => {
      expect(problem(variants, label.startsWith('response') ? 'response' : 'request')).toBeUndefined();
    });
  });

  describe('rejects', () => {
    it.each<[string, DtoClass, SchemaMode, string]>([
      ['@Optional', OneOf_Optional, 'request', 'it is @Optional'],
      ['@Str', OneOf_Str, 'request', 'it is @Str'],
      ['@Str, response', OneOf_Str, 'response', 'it is @Str'],
      ['no type decorator', OneOf_Untyped, 'request', 'it has no type decorator'],
      ['no such field', OneOf_NoType, 'request', "OneOf_NoType has no field 'type'"],
      ['a raw zod string', OneOf_RawString, 'request', 'it is @Field'],
    ])('%s', (_label, cls, mode, reason) => {
      expect(problem([OneOf_Text, cls], mode)).toBe(
        `oneOf('type', …): '${cls.name}.type' must be a required @Literal or @Enum to tell the variants apart (${reason}).`,
      );
    });
  });

  describe('edge cases', () => {
    it('names the first variant that fails', () => {
      expect(problem([OneOf_Str, OneOf_Optional])).toBe(
        "oneOf('type', …): 'OneOf_Str.type' must be a required @Literal or @Enum to tell the variants apart (it is @Str).",
      );
    });

    it('a raw zod literal or enum counts too', () => {
      expect(problem([OneOf_Text, OneOf_RawLiteral])).toBeUndefined();
    });
  });
});
