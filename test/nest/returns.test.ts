import 'reflect-metadata';
import { Controller, Delete, Get, HttpCode, type INestApplication, Post } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Dto, type DtoClass, Str } from '../../src/core/index.js';
import { Returns, type ReturnsSpec } from '../../src/nest/index.js';
import { getReturns } from '../../src/nest/returns.js';
import { httpCodeOf } from '../../src/nest/nest-internals.js';
import { createApp, http } from './fixtures.js';

@Dto('Returns_Item')
export class Returns_Item {
  @Str({ max: 10 }) name!: string;
}

/** Not a DTO: no `@Dto`. */
class Returns_Plain {
  name!: string;
}

/** Applies `decorator` to a fresh method and returns that method. */
function decorated(decorator: MethodDecorator): object {
  class Host {
    method(): unknown {
      return undefined;
    }
  }
  const descriptor = Object.getOwnPropertyDescriptor(Host.prototype, 'method');
  if (!descriptor) throw new Error('Host.method is missing');
  decorator(Host.prototype, 'method', descriptor);
  return descriptor.value as object;
}

const item = { name: 'a', secret: 's' };

@Controller('returns')
export class Returns_Controller {
  @Post()
  @Returns(Returns_Item)
  create() {
    return item;
  }

  @Get()
  @Returns(Returns_Item)
  read() {
    return item;
  }

  @Get('explicit')
  @Returns(Returns_Item, 203)
  explicit() {
    return item;
  }

  @Post('explicit')
  @Returns(Returns_Item, 200)
  explicitPost() {
    return item;
  }

  @Delete()
  @Returns(null)
  remove() {
    return item;
  }

  @Post('null-200')
  @Returns(null, 200)
  nullWithStatus() {
    return item;
  }

  @Post('http-code')
  @HttpCode(202)
  @Returns(Returns_Item)
  httpCode() {
    return item;
  }

  @Get('http-code-above')
  @HttpCode(202)
  @Returns(Returns_Item, 203)
  httpCodeAbove() {
    return item;
  }

  @Get('http-code-below')
  @Returns(Returns_Item, 203)
  @HttpCode(202)
  httpCodeBelow() {
    return item;
  }

  @Delete('http-code')
  @HttpCode(202)
  @Returns(null)
  httpCodeNull() {
    return item;
  }
}

describe('Returns', () => {
  describe('accepts', () => {
    it.each<[string, MethodDecorator, ReturnsSpec, number | undefined]>([
      ['Returns(Dto)', Returns(Returns_Item), { dto: Returns_Item, isArray: false }, undefined],
      ['Returns([Dto])', Returns([Returns_Item]), { dto: Returns_Item, isArray: true }, undefined],
      ['Returns(Dto, 201)', Returns(Returns_Item, 201), { dto: Returns_Item, isArray: false, status: 201 }, 201],
      ['Returns([Dto], 206)', Returns([Returns_Item], 206), { dto: Returns_Item, isArray: true, status: 206 }, 206],
      ['Returns(null)', Returns(null), { dto: null, isArray: false }, 204],
      ['Returns(null, 200)', Returns(null, 200), { dto: null, isArray: false, status: 200 }, 200],
    ])('%s → spec %j, @HttpCode %s', (_title, decorator, spec, code) => {
      const handler = decorated(decorator);
      expect(getReturns(handler)).toEqual(spec);
      expect(httpCodeOf(handler)).toBe(code);
    });

    it('records the spec on the handler function', () => {
      expect(getReturns(Reflect.get(Returns_Controller.prototype, 'read') as object)).toEqual({
        dto: Returns_Item,
        isArray: false,
      });
    });
  });

  describe('rejects', () => {
    const anonymous = (() =>
      class {
        readonly field = 1;
      })();
    it.each<[string, unknown, string]>([
      [
        'a class without @Dto',
        Returns_Plain,
        "nest-zod-kit: @Returns(Returns_Plain): Returns_Plain is not a DTO. Add @Dto('Returns_Plain') to it.",
      ],
      [
        'an array of a class without @Dto',
        [Returns_Plain],
        "nest-zod-kit: @Returns(Returns_Plain): Returns_Plain is not a DTO. Add @Dto('Returns_Plain') to it.",
      ],
      [
        'undefined',
        undefined,
        "nest-zod-kit: @Returns() was given undefined, not a DTO class. Pass a class with @Dto('Name'), [Dto] or null.",
      ],
      [
        'an empty array',
        [],
        "nest-zod-kit: @Returns() was given undefined, not a DTO class. Pass a class with @Dto('Name'), [Dto] or null.",
      ],
      [
        'an anonymous class',
        anonymous,
        "nest-zod-kit: @Returns() was given an anonymous class, not a DTO class. Pass a class with @Dto('Name'), [Dto] or null.",
      ],
      [
        'a string',
        'Returns_Item',
        "nest-zod-kit: @Returns() was given the string 'Returns_Item', not a DTO class. Pass a class with @Dto('Name'), [Dto] or null.",
      ],
      [
        'a number',
        42,
        "nest-zod-kit: @Returns() was given 42, not a DTO class. Pass a class with @Dto('Name'), [Dto] or null.",
      ],
    ])('%s → throws when the decorator is created', (_title, dto, message) => {
      expect(() => Returns(dto as DtoClass)).toThrow(new Error(message));
    });
  });

  describe('edge cases', () => {
    it('an undecorated handler → undefined', () => {
      expect(getReturns(decorated(() => undefined))).toBeUndefined();
    });

    it('one decorator applied to two handlers records the same spec on both', () => {
      const decorator = Returns(Returns_Item, 201);
      expect(getReturns(decorated(decorator))).toEqual(getReturns(decorated(decorator)));
    });
  });
});

describe('Returns over HTTP', () => {
  let app: INestApplication;
  beforeAll(async () => {
    app = await createApp({ controllers: [Returns_Controller] });
  });
  afterAll(() => app.close());

  describe('accepts', () => {
    it.each<[string, 'get' | 'post' | 'delete', string, number, unknown]>([
      ['POST without status', 'post', '/returns', 201, { name: 'a' }],
      ['GET without status', 'get', '/returns', 200, { name: 'a' }],
      ['GET with status 203', 'get', '/returns/explicit', 203, { name: 'a' }],
      ['POST with status 200', 'post', '/returns/explicit', 200, { name: 'a' }],
    ])('%s → %s %s answers %i', async (_title, method, path, status, body) => {
      const res = await http(app)[method](path).expect(status);
      expect(res.body).toEqual(body);
    });

    it.each<[string, 'post' | 'delete', string, number]>([
      ['Returns(null)', 'delete', '/returns', 204],
      ['Returns(null, 200)', 'post', '/returns/null-200', 200],
      ['@HttpCode(202) above Returns(null)', 'delete', '/returns/http-code', 202],
    ])('%s → %s %s answers %i with no body', async (_title, method, path, status) => {
      const res = await http(app)[method](path).expect(status);
      expect(res.text).toBe('');
    });
  });

  describe('edge cases', () => {
    it('@HttpCode(202) with Returns(Dto) and no status → 202', async () => {
      expect((await http(app).post('/returns/http-code').expect(202)).body).toEqual({ name: 'a' });
    });

    // Decorators apply bottom-up: the one written higher sets the status last and wins.
    it.each<[string, string, number]>([
      ['@HttpCode(202) written above Returns(Dto, 203)', '/returns/http-code-above', 202],
      ['@HttpCode(202) written below Returns(Dto, 203)', '/returns/http-code-below', 203],
    ])('%s → %s answers %i', async (_title, path, status) => {
      expect((await http(app).get(path).expect(status)).body).toEqual({ name: 'a' });
    });
  });

  describe('OpenAPI', () => {
    // Regression: the docs used to say 203 for `http-code-above`, a status the route never sends.
    it.each<[string, string, string]>([
      ['@HttpCode(202) written above Returns(Dto, 203)', '/returns/http-code-above', '202'],
      ['@HttpCode(202) written below Returns(Dto, 203)', '/returns/http-code-below', '203'],
    ])('%s → %s documents the status it answers with (%s)', (_title, path, status) => {
      const document = SwaggerModule.createDocument(app, new DocumentBuilder().build());
      expect(Object.keys(document.paths[path]?.get?.responses ?? {})).toEqual([status]);
    });
  });
});
