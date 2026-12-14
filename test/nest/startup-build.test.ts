import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { Dto, Field, Nested, schemaOf, Str, z } from '../../src/core/index.js';
import { buildAtStartup } from '../../src/nest/startup-build.js';

class Startup_Empty {
  readonly kind = 'empty';
}

@Dto('Startup_Fine')
class Startup_Fine {
  @Str({ max: 3 }) name!: string;
  @Nested(() => Startup_Fine) child?: Startup_Fine;
}

@Dto('Startup_Once')
class Startup_Once {
  @Str({ max: 1 }) a!: string;
}

@Dto('Startup_Broken')
class Startup_Broken {
  @Nested(() => Startup_Empty) inner!: Startup_Empty;
}

@Dto('Startup_ThrowsString')
class Startup_ThrowsString {
  @Nested((): typeof Startup_Fine => {
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- the case under test
    throw 'boom';
  })
  inner!: Startup_Fine;
}

/** Fine as a request (a record of strings), refused as a response (an open-ended record). */
@Dto('Startup_RequestOnly')
class Startup_RequestOnly {
  @Field(z.record(z.string(), z.string())) labels!: Record<string, string>;
}

/** What the nested thunk of `Startup_ThrowsError` throws. */
let nestedError: unknown;

@Dto('Startup_ThrowsError')
class Startup_ThrowsError {
  @Nested((): typeof Startup_Fine => {
    throw nestedError;
  })
  inner!: Startup_Fine;
}

describe('buildAtStartup', () => {
  describe('accepts', () => {
    it.each(['request', 'response'] as const)('a DTO that refers to itself, %s → built', (mode) => {
      expect(() => {
        buildAtStartup(Startup_Fine, mode, 'GET /fine (Fine.get)');
      }).not.toThrow();
    });
  });

  describe('rejects', () => {
    it.each(['request', 'response'] as const)(
      'a DTO nesting a class without @Dto, %s → an error naming the DTO, the mode and the route',
      (mode) => {
        let error: unknown;
        try {
          buildAtStartup(Startup_Broken, mode, 'POST /broken (Broken.create)');
        } catch (caught) {
          error = caught;
        }
        expect(error).toBeInstanceOf(Error);
        const cause = (error as Error).cause as Error;
        expect(cause).toBeInstanceOf(Error);
        expect(cause.message).toMatch(/^nest-zod-kit: /);
        expect((error as Error).message).toBe(
          `nest-zod-kit: the ${mode} schema of Startup_Broken (used by POST /broken (Broken.create)) cannot be built: ${cause.message.slice('nest-zod-kit: '.length)} (field 'Startup_Broken.inner')`,
        );
      },
    );

    it.each<[string, unknown, string]>([
      ['the package prefix', new Error('nest-zod-kit: X.y: bad'), 'X.y: bad'],
      ['another error', new Error('boom nest-zod-kit: kept'), 'boom nest-zod-kit: kept'],
      ['the prefix not at the start', new Error(' nest-zod-kit: kept'), ' nest-zod-kit: kept'],
    ])('a cause with %s → "nest-zod-kit: " once', (_title, cause, reason) => {
      nestedError = cause;
      expect(() => {
        buildAtStartup(Startup_ThrowsError, 'request', 'GET /y (Y.z)');
      }).toThrow(
        `nest-zod-kit: the request schema of Startup_ThrowsError (used by GET /y (Y.z)) cannot be built: ${reason} (field 'Startup_ThrowsError.inner')`,
      );
    });

    it('a thrown value that is not an Error → its string in the message', () => {
      expect(() => {
        buildAtStartup(Startup_ThrowsString, 'request', 'GET /x (X.y)');
      }).toThrow(
        "nest-zod-kit: the request schema of Startup_ThrowsString (used by GET /x (X.y)) cannot be built: boom (field 'Startup_ThrowsString.inner')",
      );
    });
  });

  describe('edge cases', () => {
    it('a cause that names the field already → the field is not repeated', () => {
      nestedError = new Error("nest-zod-kit: 'Startup_ThrowsError.inner': bad");
      expect(() => {
        buildAtStartup(Startup_ThrowsError, 'request', 'GET /y (Y.z)');
      }).toThrow(
        "nest-zod-kit: the request schema of Startup_ThrowsError (used by GET /y (Y.z)) cannot be built: 'Startup_ThrowsError.inner': bad",
      );
    });

    it('a failure no field causes on its own → no field named', () => {
      const id = 'Startup_SplitId';
      @Dto('Startup_Split')
      class Startup_Split {
        @Field(z.object({ x: z.string() }).meta({ id })) a!: unknown;
        @Field(z.object({ y: z.number() }).meta({ id })) b!: unknown;
      }
      expect(() => {
        buildAtStartup(Startup_Split, 'request', 'GET /split (Split.get)');
      }).toThrow(
        /cannot be built: Duplicate schema id "Startup_SplitId" detected during JSON Schema conversion\. Two different schemas cannot share the same id when converted together\.$/,
      );
    });

    it('built as a request first, a DTO is still built as a response: each mode on its own', () => {
      buildAtStartup(Startup_RequestOnly, 'request', 'POST /labels (Labels.create)');
      buildAtStartup(Startup_RequestOnly, 'request', 'POST /labels (Labels.create)');
      expect(() => {
        buildAtStartup(Startup_RequestOnly, 'response', 'POST /labels (Labels.create)');
      }).toThrow(
        /^nest-zod-kit: the response schema of Startup_RequestOnly \(used by POST \/labels \(Labels\.create\)\) cannot be built: /,
      );
    });

    it('each DTO is built once per mode: a second call does not build again', () => {
      buildAtStartup(Startup_Once, 'request', 'GET /once (Once.get)');
      const meta = vi.spyOn(schemaOf(Startup_Once), 'meta');
      buildAtStartup(Startup_Once, 'request', 'GET /once (Once.get)');
      expect(meta).not.toHaveBeenCalled();
      meta.mockRestore();
    });
  });
});
