// A shared library of the app's own wrappers, compiled with `declaration: true`. Their return types
// are inferred, so tsc has to name nest-zod-kit's types in the emitted .d.ts: every one of them
// must be reachable through a public entry (`nest-zod-kit/core`, `/nest`, `/testing`), never
// through `dist/` or a hashed chunk of the build.
import { applyApiErrors, customField, Dto, Paginated, safeParseDto, Str, z } from 'nest-zod-kit/core';
import { Returns } from 'nest-zod-kit/nest';

export const AppDto = (name: string) => Dto(name);

export const Slug = () => customField(z.string().regex(/^[a-z0-9-]+$/));

export const AppReturns = (...args: Parameters<typeof Returns>) => Returns(...args);

export const applyFormErrors = (
  body: unknown,
  setError: Parameters<typeof applyApiErrors>[1],
  options?: Parameters<typeof applyApiErrors>[2],
) => applyApiErrors(body, setError, options);

@AppDto('SmokeDtsArticle')
export class SmokeDtsArticle {
  @Str({ min: 1, max: 80 }) title!: string;
  @Slug() slug!: string;
}

export const SmokeDtsArticlePage = Paginated(SmokeDtsArticle);

export const parseArticle = (input: unknown) => safeParseDto(SmokeDtsArticle, input);
