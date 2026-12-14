import 'reflect-metadata';
import {
  All,
  Controller,
  Delete,
  Get,
  Head,
  Module,
  Next,
  Options,
  Patch,
  Post,
  Put,
  Req,
  RequestMethod,
  Res,
  Search,
} from '@nestjs/common';
import { MODULE_PATH, PATH_METADATA } from '@nestjs/common/internal';
import { DiscoveryService, MetadataScanner, ModulesContainer } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { NestZodModule } from '../../src/nest/index.js';
import { discoverRoutes, methodNameOf, rememberRoute, type Route, usesRawResponse } from '../../src/nest/routes.js';
import { compile } from './fixtures.js';

@Controller('/routes//nested/')
export class Routes_Nested {
  @Get('/a/')
  a() {
    return 'a';
  }

  @Post(['first', 'second'])
  many() {
    return 'many';
  }

  /** Not a route: no `@Get()` / `@Post()` … */
  helper() {
    return 'helper';
  }
}

@Controller()
export class Routes_Root {
  @Get()
  root() {
    return 'root';
  }

  @Get('')
  empty() {
    return 'empty';
  }
}

@Controller(['v1', 'v2'])
export class Routes_ManyPaths {
  @Get('x')
  x() {
    return 'x';
  }
}

@Controller({ path: 'versioned', version: '2' })
export class Routes_Versioned {
  @Get(':id')
  one() {
    return 'one';
  }
}

@Controller('verbs')
export class Routes_Verbs {
  @Get() get() {
    return 1;
  }
  @Post() post() {
    return 1;
  }
  @Put() put() {
    return 1;
  }
  @Delete() delete() {
    return 1;
  }
  @Patch() patch() {
    return 1;
  }
  @All() all() {
    return 1;
  }
  @Options() options() {
    return 1;
  }
  @Head() head() {
    return 1;
  }
  @Search() search() {
    return 1;
  }
}

export abstract class Routes_Base {
  @Get('base')
  base() {
    return 'base';
  }

  @Get('raw')
  raw(@Res() res: unknown) {
    return res;
  }
}

@Controller('sub')
export class Routes_Sub extends Routes_Base {
  @Post('own')
  own() {
    return 'own';
  }
}

/** A handler with a path but no HTTP method (written by hand, not by Nest's decorators). */
@Controller('manual')
export class Routes_Manual {
  handler() {
    return 'manual';
  }
}
Reflect.defineMetadata(PATH_METADATA, 'only-path', Reflect.get(Routes_Manual.prototype, 'handler'));

@Controller('raw')
export class Routes_Raw {
  @Get('res') res(@Res() res: unknown) {
    return res;
  }
  @Get('next') next(@Next() next: unknown) {
    return next;
  }
  @Get('passthrough') passthrough(@Res({ passthrough: true }) res: unknown) {
    return res;
  }
  @Get('passthrough-false') passthroughFalse(@Res({ passthrough: false }) res: unknown) {
    return res;
  }
  @Get('req') req(@Req() req: unknown) {
    return req;
  }
  @Get('none') none() {
    return 'none';
  }
}

/** A DiscoveryService that lists the given metatypes as controllers. */
/** A module `RouterModule.register()` gave the path `admin` in the app `app-1`. */
class Routes_PathModule {
  readonly kind = 'module';
}
Reflect.defineMetadata(`${MODULE_PATH}app-1`, '/admin', Routes_PathModule);

function discoveryOf(...metatypes: unknown[]): DiscoveryService {
  return { getControllers: () => metatypes.map((metatype) => ({ metatype })) } as unknown as DiscoveryService;
}

const scanner = new MetadataScanner();

/** The plain fields of routes, for `toEqual`. */
const summary = (routes: readonly Route[]) =>
  routes.map(({ controller, method, verb, name, endpoint }) => ({ controller, method, verb, name, endpoint }));

describe('discoverRoutes', () => {
  describe('accepts', () => {
    it('lists the routes of a controller with their verb, name and endpoint', () => {
      expect(summary(discoverRoutes(discoveryOf(Routes_Nested), scanner))).toEqual([
        {
          controller: Routes_Nested,
          method: 'a',
          verb: RequestMethod.GET,
          name: 'Routes_Nested.a',
          endpoint: 'GET /routes/nested/a',
        },
        {
          controller: Routes_Nested,
          method: 'many',
          verb: RequestMethod.POST,
          name: 'Routes_Nested.many',
          endpoint: 'POST /routes/nested/first',
        },
      ]);
    });

    it('the handler is the method on the prototype', () => {
      const [route] = discoverRoutes(discoveryOf(Routes_Nested), scanner);
      expect(route?.handler).toBe(Reflect.get(Routes_Nested.prototype, 'a'));
    });

    it.each<[string, RequestMethod]>([
      ['get', RequestMethod.GET],
      ['post', RequestMethod.POST],
      ['put', RequestMethod.PUT],
      ['delete', RequestMethod.DELETE],
      ['patch', RequestMethod.PATCH],
      ['all', RequestMethod.ALL],
      ['options', RequestMethod.OPTIONS],
      ['head', RequestMethod.HEAD],
      ['search', RequestMethod.SEARCH],
    ])('@%s() → verb %s', (method, verb) => {
      const route = discoverRoutes(discoveryOf(Routes_Verbs), scanner).find((found) => found.method === method);
      expect(route).toMatchObject({ verb, endpoint: `${RequestMethod[verb]} /verbs` });
    });

    it.each<[string, unknown, string[]]>([
      ['@Controller() and @Get() / @Get("")', Routes_Root, ['GET /', 'GET /']],
      ['@Controller([v1, v2]) → the first path', Routes_ManyPaths, ['GET /v1/x']],
      ['@Controller({ path, version })', Routes_Versioned, ['GET /versioned/:id (version 2)']],
      ['a path without an HTTP method → GET', Routes_Manual, ['GET /manual/only-path']],
    ])('%s → %j', (_title, controller, endpoints) => {
      expect(discoverRoutes(discoveryOf(controller), scanner).map((route) => route.endpoint)).toEqual(endpoints);
    });

    it('includes inherited methods, named after the subclass', () => {
      expect(summary(discoverRoutes(discoveryOf(Routes_Sub), scanner))).toEqual([
        {
          controller: Routes_Sub,
          method: 'own',
          verb: RequestMethod.POST,
          name: 'Routes_Sub.own',
          endpoint: 'POST /sub/own',
        },
        {
          controller: Routes_Sub,
          method: 'base',
          verb: RequestMethod.GET,
          name: 'Routes_Sub.base',
          endpoint: 'GET /sub/base',
        },
        {
          controller: Routes_Sub,
          method: 'raw',
          verb: RequestMethod.GET,
          name: 'Routes_Sub.raw',
          endpoint: 'GET /sub/raw',
        },
      ]);
    });
  });

  describe('rejects', () => {
    it('skips methods that are not routes', () => {
      expect(discoverRoutes(discoveryOf(Routes_Nested), scanner).map((route) => route.method)).not.toContain('helper');
    });

    it.each<[string, unknown]>([
      ['null', null],
      ['undefined', undefined],
      ['an object', { name: 'NotAClass' }],
      ['a string', 'Routes_Nested'],
    ])('a controller wrapper whose metatype is %s → skipped', (_title, metatype) => {
      expect(discoverRoutes(discoveryOf(metatype), scanner)).toEqual([]);
    });
  });

  describe('edge cases', () => {
    it('a controller listed twice → its routes once', () => {
      expect(discoverRoutes(discoveryOf(Routes_Root, Routes_Root), scanner)).toHaveLength(2);
    });

    it.each<[string, unknown, string | undefined, string]>([
      ['the RouterModule path of its module', { metatype: Routes_PathModule }, 'app-1', 'GET /admin/routes/nested/a'],
      ["another app's RouterModule path → not used", { metatype: Routes_PathModule }, 'app-2', 'GET /routes/nested/a'],
      ['no application id', { metatype: Routes_PathModule }, undefined, 'GET /routes/nested/a'],
      ['a host without a class', { metatype: null }, 'app-1', 'GET /routes/nested/a'],
      ['no host', undefined, 'app-1', 'GET /routes/nested/a'],
    ])('a controller whose host is %s → %s', (_title, host, applicationId, endpoint) => {
      const discovery = {
        getControllers: () => [{ metatype: Routes_Nested, host }],
      } as unknown as DiscoveryService;
      expect(discoverRoutes(discovery, scanner, applicationId)[0]?.endpoint).toBe(endpoint);
    });

    it('no controllers → no routes', () => {
      expect(discoverRoutes(discoveryOf(), scanner)).toEqual([]);
    });

    it('in a real app, a controller registered in two modules → its routes once', async () => {
      @Module({ controllers: [Routes_Nested] })
      class Routes_FeatureA {}
      @Module({ controllers: [Routes_Nested] })
      class Routes_FeatureB {}
      @Module({ imports: [NestZodModule.forRoot({ onMissingReturns: 'ignore' }), Routes_FeatureA, Routes_FeatureB] })
      class Routes_App {}
      const moduleRef = await compile(Routes_App);
      const discovery = new DiscoveryService(moduleRef.get(ModulesContainer, { strict: false }));
      const realScanner = new MetadataScanner();
      expect(discovery.getControllers().filter((wrapper) => wrapper.metatype === Routes_Nested)).toHaveLength(2);
      expect(discoverRoutes(discovery, realScanner).map((route) => route.endpoint)).toEqual([
        'GET /routes/nested/a',
        'POST /routes/nested/first',
      ]);
      await moduleRef.close();
    });
  });
});

describe('usesRawResponse', () => {
  describe('accepts', () => {
    it.each<[string, object, string]>([
      ['@Res()', Routes_Raw, 'res'],
      ['@Next()', Routes_Raw, 'next'],
      ['@Res({ passthrough: false })', Routes_Raw, 'passthroughFalse'],
      ['@Res() on an inherited method', Routes_Sub, 'raw'],
    ])('%s → true', (_title, controller, method) => {
      expect(usesRawResponse(controller, method)).toBe(true);
    });
  });

  describe('rejects', () => {
    it.each<[string, object, string]>([
      ['@Res({ passthrough: true })', Routes_Raw, 'passthrough'],
      ['@Req() only', Routes_Raw, 'req'],
      ['no arguments', Routes_Raw, 'none'],
      ['an unknown method', Routes_Raw, 'missing'],
      ['an inherited method without @Res()', Routes_Sub, 'base'],
    ])('%s → false', (_title, controller, method) => {
      expect(usesRawResponse(controller, method)).toBe(false);
    });
  });
});

describe('rememberRoute / methodNameOf', () => {
  describe('accepts', () => {
    it('a remembered handler → the method name the binder found, not the function name', () => {
      const handler = Object.defineProperty(() => undefined, 'name', { value: 'traced' });
      const route: Route = {
        controller: Routes_Raw,
        method: 'list',
        handler,
        verb: RequestMethod.GET,
        name: 'Routes_Raw.list',
        endpoint: 'GET /list',
      };
      rememberRoute(route);
      expect(methodNameOf(handler)).toBe('list');
    });
  });

  describe('edge cases', () => {
    it('a handler the binder never saw (no NestZodModule) → its own name', () => {
      const handler = Object.defineProperty(() => undefined, 'name', { value: 'never-bound' });
      expect(methodNameOf(handler)).toBe('never-bound');
    });
  });
});
