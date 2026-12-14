// A CommonJS app loads the ESM-only package with require() (Node.js 22.12+, no flag).
'use strict';
const assert = require('node:assert/strict');

const core = require('nest-zod-kit/core');
const nest = require('nest-zod-kit/nest');
const testing = require('nest-zod-kit/testing');

for (const [name, value] of [
  ['core.Dto', core.Dto],
  ['core.Str', core.Str],
  ['core.parseDto', core.parseDto],
  ['core.safeParseDto', core.safeParseDto],
  ['core.schemaOf', core.schemaOf],
  ['nest.NestZodModule', nest.NestZodModule],
  ['nest.Returns', nest.Returns],
  ['nest.ZodValidationPipe', nest.ZodValidationPipe],
  ['testing.expectValid', testing.expectValid],
  ['testing.expectInvalid', testing.expectInvalid],
]) {
  assert.equal(typeof value, 'function', `${name} is not a function`);
}

// Decorators applied by hand, as TypeScript's legacy decorators would.
class SmokeCjsRequest {}
core.Str({ min: 1, max: 20 })(SmokeCjsRequest.prototype, 'name');
core.Dto('SmokeCjsRequest')(SmokeCjsRequest);

assert.deepEqual(core.parseDto(SmokeCjsRequest, { name: '  Ada ' }), { name: 'Ada' });
const failed = core.safeParseDto(SmokeCjsRequest, {});
assert.equal(failed.success, false);
assert.deepEqual(failed.details, [{ field: 'name', code: 'REQUIRED' }]);

// One shared metadata store: `testing` sees the DTO registered through `core`.
assert.deepEqual(testing.expectValid(SmokeCjsRequest, { name: 'Grace' }), { name: 'Grace' });

console.log('cjs-require: core, nest and testing loaded with require()');
