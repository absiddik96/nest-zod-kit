import 'reflect-metadata';
import {
  Body,
  type CallHandler,
  Cookies,
  Controller,
  createParamDecorator,
  type ExecutionContext,
  Get,
  Header,
  Headers,
  HostParam,
  HttpCode,
  Ip,
  Module,
  type NestInterceptor,
  Next,
  Param,
  Post,
  Query,
  RawBody,
  Redirect,
  Render,
  RequestMethod,
  Res,
  Session,
  SignedCookies,
  Sse,
  type Type,
  UploadedFile,
  UploadedFiles,
  UseInterceptors,
  Version,
} from '@nestjs/common';
import { RouterModule } from '@nestjs/core';
import {
  CUSTOM_ROUTE_ARGS_METADATA,
  HEADERS_METADATA,
  HTTP_CODE_METADATA,
  INTERCEPTORS_METADATA,
  METHOD_METADATA,
  MODULE_PATH,
  PARAMTYPES_METADATA,
  PATH_METADATA,
  REDIRECT_METADATA,
  RENDER_METADATA,
  RESPONSE_PASSTHROUGH_METADATA,
  ROUTE_ARGS_METADATA,
  RouteParamtypes,
  SSE_METADATA,
  VERSION_METADATA,
} from '@nestjs/common/internal';
import { ModulesContainer } from '@nestjs/core';
import { getParamsHost } from '@nestjs/core/helpers/class-ref-registry.js';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { copyMethods, ProxyClass } from './fixtures.js';
import {
  httpCodeOf,
  interceptorsOf,
  isPassthrough,
  isRawResponseKey,
  isRedirect,
  isRender,
  isSse,
  modulePathOf,
  ownsRouteArgs,
  paramsHostOf,
  paramTypesOf,
  passedThroughDecorator,
  requestMethodOf,
  responseHeadersOf,
  returnTypeOf,
  routeArgsOf,
  routePathOf,
  setInterceptors,
  setRouteArgs,
  validatedParamtype,
  versionOf,
} from '../../src/nest/nest-internals.js';

const Custom = createParamDecorator((_data: unknown): string => 'custom');
const envelope: NestInterceptor = { intercept: (_context: ExecutionContext, next: CallHandler) => next.handle() };

@Controller('internals')
class Internals_Controller {
  @Post()
  @HttpCode(202)
  create(@Body() _body: object, @Query('x') _x: string, @Param() _params: object, @Custom() _custom: string) {
    return undefined;
  }

  @Get(['a', 'b'])
  raw(@Res() _res: object, @Next() _next: object) {
    return undefined;
  }

  @Get('passthrough')
  passthrough(@Res({ passthrough: true }) _res: object) {
    return undefined;
  }

  @Sse('events')
  events() {
    return undefined;
  }

  @Get('redirect')
  @Redirect('/elsewhere')
  @Version('3')
  @UseInterceptors(envelope)
  redirect(): string {
    return '/x';
  }

  plain() {
    return undefined;
  }
}

@Controller({ path: 'child', version: '1' })
class Internals_Child extends Internals_Controller {}

const proto = Internals_Controller.prototype;

/** A handler function of `Internals_Controller` (route decorators store metadata on it). */
function handler(method: keyof Internals_Controller): object {
  return Reflect.get(proto, method);
}

describe('Nest internals (deep imports): fails loudly when a Nest release changes what nest-zod-kit relies on', () => {
  describe('accepts', () => {
    it('the metadata keys still have the values nest-zod-kit reads', () => {
      expect({
        CUSTOM_ROUTE_ARGS_METADATA,
        HTTP_CODE_METADATA,
        METHOD_METADATA,
        PARAMTYPES_METADATA,
        PATH_METADATA,
        RESPONSE_PASSTHROUGH_METADATA,
        ROUTE_ARGS_METADATA,
        SSE_METADATA,
        INTERCEPTORS_METADATA,
        MODULE_PATH,
        REDIRECT_METADATA,
        VERSION_METADATA,
      }).toEqual({
        CUSTOM_ROUTE_ARGS_METADATA: '__customRouteArgs__',
        HTTP_CODE_METADATA: '__httpCode__',
        METHOD_METADATA: 'method',
        PARAMTYPES_METADATA: 'design:paramtypes',
        PATH_METADATA: 'path',
        RESPONSE_PASSTHROUGH_METADATA: '__responsePassthrough__',
        ROUTE_ARGS_METADATA: '__routeArguments__',
        SSE_METADATA: '__sse__',
        INTERCEPTORS_METADATA: '__interceptors__',
        MODULE_PATH: '__module_path__',
        REDIRECT_METADATA: '__redirect__',
        VERSION_METADATA: '__version__',
      });
    });

    it('RouteParamtypes keeps its numbers', () => {
      expect([
        RouteParamtypes.RESPONSE,
        RouteParamtypes.NEXT,
        RouteParamtypes.BODY,
        RouteParamtypes.QUERY,
        RouteParamtypes.PARAM,
      ]).toEqual([1, 2, 3, 4, 5]);
    });

    it('route arguments are keyed "<paramtype>:<index>" (custom: "<id>__customRouteArgs__:<index>")', () => {
      const args = routeArgsOf(Internals_Controller, 'create');
      const keys = Object.keys(args);
      expect(keys.filter((key) => !key.includes('__customRouteArgs__')).sort()).toEqual(['3:0', '4:1', '5:2']);
      expect(keys.filter((key) => /^.+__customRouteArgs__:3$/.test(key))).toHaveLength(1);
      expect(keys).toHaveLength(4);
      expect(args['3:0']).toEqual({ index: 0, data: undefined, pipes: [] });
      expect(args['4:1']).toEqual({ index: 1, data: 'x', pipes: [] });
    });

    it.each([
      ['3:0', 'body'],
      ['4:1', 'query'],
      ['5:2', 'param'],
    ] as const)('validatedParamtype(%s) → %s', (key, expected) => {
      expect(validatedParamtype(key)).toBe(expected);
    });

    it.each(['1:0', '2:3'])('isRawResponseKey(%s) → true', (key) => {
      expect(isRawResponseKey(key)).toBe(true);
    });

    it('reads paths, methods, status, SSE and passthrough from real decorators', () => {
      expect({
        controllerPath: routePathOf(Internals_Controller),
        createPath: routePathOf(handler('create')),
        rawPath: routePathOf(handler('raw')),
        createMethod: requestMethodOf(handler('create')),
        rawMethod: requestMethodOf(handler('raw')),
        httpCode: httpCodeOf(handler('create')),
        sse: isSse(handler('events')),
        passthrough: isPassthrough(Internals_Controller, 'passthrough'),
        redirect: isRedirect(handler('redirect')),
        handlerVersion: versionOf(handler('redirect')),
        controllerVersion: versionOf(Internals_Child),
        interceptors: interceptorsOf(handler('redirect')),
        returnType: returnTypeOf(Internals_Controller, 'redirect'),
      }).toEqual({
        controllerPath: 'internals',
        createPath: '/',
        rawPath: ['a', 'b'],
        createMethod: RequestMethod.POST,
        rawMethod: RequestMethod.GET,
        httpCode: 202,
        sse: true,
        passthrough: true,
        redirect: true,
        handlerVersion: '3',
        controllerVersion: '1',
        interceptors: [envelope],
        returnType: String,
      });
    });

    it('paramTypesOf → the types TypeScript emitted', () => {
      expect(paramTypesOf(Internals_Controller, 'create')).toEqual([Object, String, Object, String]);
    });

    it('ownsRouteArgs → true for the class that holds them', () => {
      expect(ownsRouteArgs(Internals_Controller, 'create')).toBe(true);
    });

    it('modulePathOf → the path RouterModule.register() gave the module, per app', async () => {
      @Module({})
      class Internals_FeatureModule {}
      @Module({
        imports: [
          Internals_FeatureModule,
          RouterModule.register([{ path: 'feature', module: Internals_FeatureModule }]),
        ],
      })
      class Internals_RootModule {}
      const moduleRef = await Test.createTestingModule({ imports: [Internals_RootModule] }).compile();
      const applicationId = moduleRef.get(ModulesContainer).applicationId;
      expect(modulePathOf(Internals_FeatureModule, applicationId)).toBe('/feature');
      expect(modulePathOf(Internals_FeatureModule, 'another-app')).toBeUndefined();
      await moduleRef.close();
    });

    it('setInterceptors replaces the interceptors of a handler', () => {
      const method = (): undefined => undefined;
      setInterceptors(method, [envelope]);
      expect(interceptorsOf(method)).toEqual([envelope]);
    });
  });

  describe('rejects', () => {
    it.each(['0:0', '6:0', '8:0', '14:1', 'abc__customRouteArgs__:3', '33:0', '', 'x'])(
      'validatedParamtype(%s) → undefined',
      (key) => {
        expect(validatedParamtype(key)).toBeUndefined();
      },
    );

    it.each(['0:0', '3:0', '12:1', '11:0', 'x__customRouteArgs__:1', ''])('isRawResponseKey(%s) → false', (key) => {
      expect(isRawResponseKey(key)).toBe(false);
    });

    it('a method that is not a route has no path, method, status, SSE or redirect flag, version, interceptors', () => {
      expect([
        routePathOf(handler('plain')),
        requestMethodOf(handler('plain')),
        httpCodeOf(handler('plain')),
        isSse(handler('plain')),
        isRedirect(handler('plain')),
        versionOf(handler('plain')),
        interceptorsOf(handler('plain')),
        returnTypeOf(Internals_Controller, 'missing'),
      ]).toEqual([undefined, undefined, undefined, false, false, undefined, [], undefined]);
    });

    it.each([
      ['@Res() without passthrough', 'raw'],
      ['no @Res() at all', 'create'],
    ])('isPassthrough: %s → false', (_title, method) => {
      expect(isPassthrough(Internals_Controller, method)).toBe(false);
    });

    it('a method without arguments → no route args, no own route args', () => {
      expect(routeArgsOf(Internals_Controller, 'events')).toEqual({});
      expect(ownsRouteArgs(Internals_Controller, 'events')).toBe(false);
    });

    it('a method without emitted types → no param types', () => {
      expect(paramTypesOf(Internals_Controller, 'missing')).toEqual([]);
    });
  });

  describe('edge cases', () => {
    it('an inherited method: the arguments are found through the base class', () => {
      expect(routeArgsOf(Internals_Child, 'create')).toBe(routeArgsOf(Internals_Controller, 'create'));
      expect(ownsRouteArgs(Internals_Child, 'create')).toBe(false);
      expect(isPassthrough(Internals_Child, 'passthrough')).toBe(true);
      expect(paramTypesOf(Internals_Child, 'create')).toEqual([Object, String, Object, String]);
    });

    it('setRouteArgs replaces the arguments on the class it is given only', () => {
      class Internals_Base {
        @Get()
        find(@Query() _query: object) {
          return undefined;
        }
      }
      class Internals_Sub extends Internals_Base {}
      const next = { '4:0': { index: 0, data: undefined, pipes: [], schema: 'S' } };
      setRouteArgs(Internals_Base, 'find', next);
      expect(Reflect.getOwnMetadata(ROUTE_ARGS_METADATA, Internals_Base, 'find')).toBe(next);
      expect(routeArgsOf(Internals_Sub, 'find')).toBe(next);
      expect(Reflect.hasOwnMetadata(ROUTE_ARGS_METADATA, Internals_Sub, 'find')).toBe(false);
    });

    it('a key without ":" is its own paramtype', () => {
      expect(validatedParamtype('3')).toBe('body');
      expect(isRawResponseKey('1')).toBe(true);
    });
  });
});

/** A class whose `create` takes a body and a query field, returns a string, and passes the response through. */
function sourceClass() {
  class Internals_Source {
    @Post()
    create(@Body() _body: object, @Query('x') _x: number, @Res({ passthrough: true }) _res: object): string {
      return '';
    }
  }
  return Internals_Source;
}

/** A class decorator wrapped `Internals_Source` in a Proxy. */
function proxiedSource() {
  const source = sourceClass();
  return { source, controller: ProxyClass()(source) };
}

/** A mixin helper copied the methods of `Internals_Source`, `constructor` included. */
function mixedSource() {
  const source = sourceClass();
  return { source, controller: copyMethods(source, 'Internals_Mixed') };
}

/** A mixin that copied the methods but kept its own `constructor`. */
function copiedWithoutConstructor() {
  const source = sourceClass();
  const controller = copyMethods(source, 'Internals_OwnConstructor');
  Object.defineProperty(controller.prototype, 'constructor', { value: controller });
  return { source, controller };
}

describe('paramsHostOf: where Nest reads the argument metadata of a handler', () => {
  describe('accepts', () => {
    it.each<[string, () => { source: Type; controller: Type }, 'source' | 'controller']>([
      [
        'an ordinary class → itself',
        () => ({ source: Internals_Controller, controller: Internals_Controller }),
        'controller',
      ],
      [
        'a subclass (inherited method) → itself',
        () => ({ source: Internals_Child, controller: Internals_Child }),
        'controller',
      ],
      ['a class a class decorator wrapped in a Proxy → the wrapped class', proxiedSource, 'source'],
      ['a class a mixin built (methods and constructor copied) → the source class', mixedSource, 'source'],
      ['a mixin that kept its own constructor → itself', copiedWithoutConstructor, 'controller'],
    ])('%s, like Nest', (_title, setup, host) => {
      const classes = setup();
      expect(paramsHostOf(classes.controller, 'create')).toBe(classes[host]);
      expect(getParamsHost(classes.controller, 'create')).toBe(classes[host]);
    });

    it.each([
      ['a Proxy', proxiedSource],
      ['a mixin', mixedSource],
    ])(
      'through %s: route args, param types, return type and passthrough are read from the source class',
      (_title, setup) => {
        const { source, controller } = setup();
        expect({
          args: routeArgsOf(controller, 'create'),
          owns: ownsRouteArgs(controller, 'create'),
          types: paramTypesOf(controller, 'create'),
          returnType: returnTypeOf(controller, 'create'),
          passthrough: isPassthrough(controller, 'create'),
        }).toStrictEqual({
          args: routeArgsOf(source, 'create'),
          owns: true,
          types: [Object, Number, Object],
          returnType: String,
          passthrough: true,
        });
        expect(Object.keys(routeArgsOf(controller, 'create')).sort()).toEqual(['1:2', '3:0', '4:1']);
      },
    );

    it.each([
      ['a Proxy', proxiedSource],
      ['a mixin', mixedSource],
    ])('through %s: setRouteArgs writes on the source class, where Nest reads', (_title, setup) => {
      const { source, controller } = setup();
      const next = { '3:0': { index: 0, data: undefined, pipes: [], schema: 'S' } };
      setRouteArgs(controller, 'create', next);
      expect(Reflect.getOwnMetadata(ROUTE_ARGS_METADATA, source, 'create')).toBe(next);
    });
  });

  describe('rejects', () => {
    it('a method the source class does not have (declared next to a mixin) → the class itself', () => {
      const { source, controller } = mixedSource();
      class Internals_Extended extends controller {
        @Post('more')
        more(@Body() _body: object) {
          return undefined;
        }
      }
      expect([paramsHostOf(Internals_Extended, 'more'), getParamsHost(Internals_Extended, 'more')]).toEqual([
        Internals_Extended,
        Internals_Extended,
      ]);
      expect(paramsHostOf(Internals_Extended, 'more')).not.toBe(source);
    });

    it('a method the copy overrides → the copy itself (not the source)', () => {
      const { controller } = mixedSource();
      Object.defineProperty(controller.prototype, 'create', { value: () => undefined });
      expect(paramsHostOf(controller, 'create')).toBe(controller);
      expect(getParamsHost(controller, 'create')).toBe(controller);
    });
  });

  describe('edge cases', () => {
    const bare = Object.assign(() => undefined, { prototype: undefined });
    const noConstructor = Object.assign(() => undefined, { prototype: Object.create(null) as object });
    const badHost = Object.assign(() => undefined, {
      prototype: { constructor: Object.assign(() => undefined, { prototype: 1 }) },
    });
    it.each<[string, object]>([
      ['no prototype', bare],
      ['a prototype without constructor', noConstructor],
      ['a constructor whose prototype is not an object', badHost],
      ['a plain object', {}],
    ])('%s → the object itself', (_title, controller) => {
      expect(paramsHostOf(controller, 'create')).toBe(controller);
    });

    it('an object without a prototype → no param types, no return type', () => {
      expect([paramTypesOf({}, 'create'), returnTypeOf({}, 'create')]).toStrictEqual([[], undefined]);
    });

    it("param types missing on the source class → read on the controller's own prototype (as Nest does)", () => {
      const { source, controller } = mixedSource();
      Reflect.deleteMetadata(PARAMTYPES_METADATA, source.prototype, 'create');
      Reflect.defineMetadata(PARAMTYPES_METADATA, [String], controller.prototype as object, 'create');
      expect(paramTypesOf(controller, 'create')).toEqual([String]);
    });
  });
});

@Controller('internals-views')
class Internals_ViewsController {
  @Get('view')
  @Render('index')
  @Header('Content-Type', 'text/html')
  @Header('x-computed', () => 'now')
  view() {
    return {};
  }

  @Get('empty-view')
  @Render('')
  emptyView() {
    return {};
  }

  @Get('args')
  args(
    @Cookies() _cookies: object,
    @SignedCookies() _signed: object,
    @Headers() _headers: object,
    @Session() _session: object,
    @UploadedFile() _file: object,
    @UploadedFiles() _files: object,
    @HostParam() _host: object,
    @Ip() _ip: string,
    @RawBody() _raw: object,
  ) {
    return undefined;
  }
}

describe('Nest internals: views, response headers and pass-through decorators', () => {
  const viewHandler = Reflect.get(Internals_ViewsController.prototype, 'view') as object;
  const argsHandler = Reflect.get(Internals_ViewsController.prototype, 'args') as object;

  describe('accepts', () => {
    it('the metadata keys still have the values nest-zod-kit reads', () => {
      expect({ RENDER_METADATA, HEADERS_METADATA }).toEqual({
        RENDER_METADATA: '__renderTemplate__',
        HEADERS_METADATA: '__headers__',
      });
    });

    it('isRender and responseHeadersOf read @Render() and @Header() (applied bottom-up)', () => {
      const headers = responseHeadersOf(viewHandler);
      expect([isRender(viewHandler), headers.map(({ name }) => name), typeof headers[0]?.value]).toStrictEqual([
        true,
        ['x-computed', 'Content-Type'],
        'function',
      ]);
    });

    it("passedThroughDecorator names each of Nest's own pass-through decorators by its key", () => {
      const names = Object.keys(routeArgsOf(Internals_ViewsController, 'args'))
        .map((key) => passedThroughDecorator(key))
        .sort();
      expect(names).toStrictEqual(
        [
          'Cookies',
          'Headers',
          'HostParam',
          'Ip',
          'RawBody',
          'Session',
          'SignedCookies',
          'UploadedFile',
          'UploadedFiles',
        ].sort(),
      );
    });
  });

  describe('rejects', () => {
    it("@Render('') → false: Nest renders only a template that is not empty, and sends the result as JSON", () => {
      expect(isRender(Reflect.get(Internals_ViewsController.prototype, 'emptyView') as object)).toBe(false);
    });

    it('a handler without @Render() or @Header() → false, []', () => {
      expect([isRender(argsHandler), responseHeadersOf(argsHandler)]).toStrictEqual([false, []]);
    });

    it.each(['0:0', '1:0', '2:0', '3:0', '4:0', '5:0', '13:0', 'x__customRouteArgs__:1', '', 'x'])(
      'passedThroughDecorator(%s) → undefined',
      (key) => {
        expect(passedThroughDecorator(key)).toBeUndefined();
      },
    );
  });
});
