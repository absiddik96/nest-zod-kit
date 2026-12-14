// A CommonJS project (`"type": "commonjs"`) with `module: nodenext`, the setting the docs recommend
// for CommonJS apps (TypeScript 5.8 and newer). TypeScript compiles these imports to `require()` of
// the ES module entries, which Node.js 22.12+ loads without a flag.
import { Dto, parseDto, Str } from 'nest-zod-kit/core';
import { NestZodModule, type NestZodModuleOptions } from 'nest-zod-kit/nest';
import { expectValid } from 'nest-zod-kit/testing';

@Dto('SmokeNodenextCjsRequest')
class SmokeNodenextCjsRequest {
  @Str({ min: 1, max: 20 }) name!: string;
}

const options: NestZodModuleOptions = { errors: 'first' };
const parsed: SmokeNodenextCjsRequest = parseDto(SmokeNodenextCjsRequest, { name: ' Ada ' });
if (parsed.name !== 'Ada') throw new Error(`expected "Ada", got ${JSON.stringify(parsed.name)}`);
expectValid(SmokeNodenextCjsRequest, { name: 'Grace' });
if (typeof NestZodModule.forRoot !== 'function') throw new Error('NestZodModule.forRoot missing');

console.log(`cjs-nodenext: compiled and ran (errors: ${String(options.errors)})`);
