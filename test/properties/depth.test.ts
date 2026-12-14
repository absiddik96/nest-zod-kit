/**
 * Depth limit (BRIEF5 decision 4): one limit per parse, counted in plain objects from the root.
 * - `safeParseDto` / `parseDto` use 32 unless the root DTO says otherwise (`@Dto(name, { maxDepth })`);
 *   the pipe uses the module option `maxDepth`, overridden by the root DTO's.
 * - A nested DTO's own `maxDepth` does not apply: the root's limit counts the whole input.
 * - Input past the limit fails with exactly one `TOO_DEEP` (`params.max` = the limit), whatever its
 *   shape and however deep: `safeParseDto` never throws, `parseDto` throws only `DtoValidationError`.
 */
import 'reflect-metadata';
import { Body, Controller, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type DtoClass,
  Dto,
  DtoValidationError,
  Field,
  Nested,
  Optional,
  parseDto,
  safeParseDto,
  Str,
  z,
} from '../../src/core/index.js';
import { NestZodModule, Returns } from '../../src/nest/index.js';
import { listenOnce } from './http-client.js';
import { propertyOptions, SLOW_PROPERTY_TIMEOUT_MS } from './settings.js';

const DEFAULT_LIMIT = 32;

@Dto('PropDepthNode')
class PropDepthNode {
  @Str({ max: 5 }) name!: string;
  @Optional() @Nested(() => PropDepthNode) child?: PropDepthNode | null;
}

@Dto('PropDepthShallow', { maxDepth: 5 })
class PropDepthShallow {
  @Str({ max: 5 }) name!: string;
  @Optional() @Nested(() => PropDepthShallow) child?: PropDepthShallow | null;
}

@Dto('PropDepthDeep', { maxDepth: 40 })
class PropDepthDeep {
  @Str({ max: 5 }) name!: string;
  @Optional() @Nested(() => PropDepthDeep) child?: PropDepthDeep | null;
}

/** A root with the default limit around a DTO declaring a smaller one: the root's limit applies. */
@Dto('PropDepthHolder')
class PropDepthHolder {
  @Nested(() => PropDepthShallow) node!: PropDepthShallow;
}

@Dto('PropDepthOpen')
class PropDepthOpen {
  @Optional() @Field(z.unknown()) blob?: unknown;
}

interface Root {
  readonly dto: DtoClass;
  readonly limit: number;
  /** The input for a chain of `objects` plain objects in total, the root included. */
  readonly input: (objects: number) => unknown;
}

/** `{ name, child: { name, child: … } }`, `count` objects; built iteratively, so any depth works. */
function nodeChain(count: number): Record<string, unknown> {
  let node: Record<string, unknown> = { name: 'n' };
  for (let level = 1; level < count; level++) node = { name: 'n', child: node };
  return node;
}

/** `count` nested objects, each wrapped in `wrap` arrays: arrays do not count as levels of objects. */
function mixedChain(count: number, wrap: number): unknown {
  let value: unknown = 1;
  for (let level = 0; level < count; level++) {
    value = { a: value };
    for (let array = 0; array < wrap; array++) value = [value];
  }
  return value;
}

const ROOTS: readonly Root[] = [
  { dto: PropDepthNode, limit: DEFAULT_LIMIT, input: nodeChain },
  { dto: PropDepthShallow, limit: 5, input: nodeChain },
  { dto: PropDepthDeep, limit: 40, input: nodeChain },
  { dto: PropDepthHolder, limit: DEFAULT_LIMIT, input: (objects) => ({ node: nodeChain(objects - 1) }) },
  { dto: PropDepthOpen, limit: DEFAULT_LIMIT, input: (objects) => ({ blob: mixedChain(objects - 1, 0) }) },
];

/** Problems with how a parse of input nested past `limit` failed, or `[]`. */
function tooDeepProblems(dto: DtoClass, input: unknown, limit: number): string[] {
  const result = safeParseDto(dto, input, { errors: 'all' });
  if (result.success) return ['accepted'];
  const [detail, ...rest] = result.details;
  if (rest.length > 0 || detail?.code !== 'TOO_DEEP' || detail.params?.max !== limit) {
    return [`expected one TOO_DEEP with max ${String(limit)}, got ${JSON.stringify(result.details).slice(0, 300)}`];
  }
  return [];
}

/** For accepted input of `objects` levels under the default limit. */
function pastLimitProblems(objects: number): string[] {
  return objects > DEFAULT_LIMIT ? [`accepted ${String(objects)} levels of objects`] : [];
}

function acceptedProblems(dto: DtoClass, input: unknown): string[] {
  const result = safeParseDto(dto, input);
  return result.success ? [] : [`refused within the limit: ${JSON.stringify(result.details).slice(0, 300)}`];
}

/** `parseDto` returns where `accept` says, and throws a `DtoValidationError` otherwise. */
function parseDtoProblems(dto: DtoClass, input: unknown, accept: boolean): string[] {
  try {
    parseDto(dto, input);
    return accept ? [] : ['parseDto accepted it'];
  } catch (error) {
    if (!(error instanceof DtoValidationError)) return [`parseDto threw ${String(error)}`];
    return accept ? ['parseDto refused it'] : [];
  }
}

describe('depth limit', () => {
  it('accepts a chain of objects iff it is within the root DTO limit', () => {
    const objects = fc.oneof(fc.integer({ min: 1, max: 45 }), fc.constantFrom(1000, 20_000));
    fc.assert(
      fc.property(fc.constantFrom(...ROOTS), objects, (root, count) => {
        const input = root.input(count);
        const within = count <= root.limit;
        const problems = within ? acceptedProblems(root.dto, input) : tooDeepProblems(root.dto, input, root.limit);
        problems.push(...parseDtoProblems(root.dto, input, within));
        if (problems.length > 0) throw new Error(`${root.dto.name}, ${String(count)} objects: ${problems.join('; ')}`);
      }),
      propertyOptions(60, 10),
    );
  });

  it('never throws, and fails with one TOO_DEEP, for objects and arrays mixed in any shape', () => {
    const shape = fc.record({ objects: fc.integer({ min: 1, max: 3000 }), wrap: fc.integer({ min: 0, max: 3 }) });
    fc.assert(
      fc.property(shape, ({ objects, wrap }) => {
        const input = { blob: mixedChain(objects, wrap) };
        const accepted = safeParseDto(PropDepthOpen, input).success;
        const problems = accepted
          ? pastLimitProblems(objects + 1)
          : tooDeepProblems(PropDepthOpen, input, DEFAULT_LIMIT);
        problems.push(...parseDtoProblems(PropDepthOpen, input, accepted));
        if (problems.length > 0)
          throw new Error(`${String(objects)} objects, ${String(wrap)} arrays each: ${problems.join('; ')}`);
      }),
      propertyOptions(60, 11),
    );
  });
});

@Controller('prop-depth')
class PropDepthController {
  @Post('node')
  @Returns(null)
  node(@Body() _body: PropDepthNode) {
    // 204: the property checks the validation only
  }

  @Post('deep')
  @Returns(null)
  deep(@Body() _body: PropDepthDeep) {
    // 204: the property checks the validation only
  }
}

describe('depth limit over HTTP: module option maxDepth', () => {
  it(
    'accepts iff within the module limit, or the root DTO limit when it declares one',
    async () => {
      const moduleLimit = 4;
      const moduleRef = await Test.createTestingModule({
        imports: [NestZodModule.forRoot({ maxDepth: moduleLimit })],
        controllers: [PropDepthController],
      }).compile();
      const http = await listenOnce(moduleRef.createNestApplication());
      const routes = [
        { path: '/prop-depth/node', limit: moduleLimit },
        { path: '/prop-depth/deep', limit: 40 },
      ];
      try {
        await fc.assert(
          fc.asyncProperty(fc.constantFrom(...routes), fc.integer({ min: 1, max: 45 }), async (route, count) => {
            const response = await http.post(route.path).send(nodeChain(count));
            if (count <= route.limit) return response.status === 204;
            const details = (response.body as { error?: { details?: unknown } }).error?.details;
            expect({ status: response.status, details }).toEqual({
              status: 422,
              details: [expect.objectContaining({ code: 'TOO_DEEP', params: { max: route.limit } })],
            });
            return true;
          }),
          propertyOptions(30, 12),
        );
      } finally {
        await http.close();
      }
    },
    SLOW_PROPERTY_TIMEOUT_MS,
  );
});
