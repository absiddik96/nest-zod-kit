// A classic CommonJS Nest project (`module: commonjs`, `moduleResolution: node10`) does not read
// package.json `exports`; it finds the subpath types through `typesVersions`.
import { Dto, parseDto, Str } from 'nest-zod-kit/core';
import { NestZodModule, type NestZodModuleOptions } from 'nest-zod-kit/nest';
import { expectValid } from 'nest-zod-kit/testing';

@Dto('SmokeNode10Request')
class SmokeNode10Request {
  @Str({ min: 1, max: 20 }) name!: string;
}

const options: NestZodModuleOptions = { errors: 'first' };
const parsed: SmokeNode10Request = parseDto(SmokeNode10Request, { name: ' Ada ' });
if (parsed.name !== 'Ada') throw new Error(`expected "Ada", got ${JSON.stringify(parsed.name)}`);
expectValid(SmokeNode10Request, { name: 'Grace' });
if (typeof NestZodModule.forRoot !== 'function') throw new Error('NestZodModule.forRoot missing');

console.log(`cjs-node10: compiled and ran (errors: ${String(options.errors)})`);
