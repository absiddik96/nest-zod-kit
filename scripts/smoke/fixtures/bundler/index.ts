// Type-checks every entry under `moduleResolution: bundler` (Vite, webpack, esbuild, Next.js), with
// `skipLibCheck: false` and `exactOptionalPropertyTypes`.
import { Dto, ErrorCode, Optional, parseDto, safeParseDto, Str } from 'nest-zod-kit/core';
import type { NestZodModuleOptions } from 'nest-zod-kit/nest';
import { expectInvalid, expectValid } from 'nest-zod-kit/testing';

@Dto('SmokeBundlerRequest')
export class SmokeBundlerRequest {
  @Str({ min: 1, max: 20 }) name!: string;
  @Optional() @Str({ max: 20 }) nickname?: string | null;
}

const parsed: SmokeBundlerRequest = parseDto(SmokeBundlerRequest, { name: 'Ada' });
const result = safeParseDto(SmokeBundlerRequest, {});
const code: string = ErrorCode.REQUIRED;
const options: NestZodModuleOptions = { errors: 'first' };

export const checks = [parsed, result, code, options, expectValid, expectInvalid];
