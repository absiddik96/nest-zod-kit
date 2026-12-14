import 'reflect-metadata';
import {
  Controller,
  createParamDecorator,
  Get,
  Headers,
  HostParam,
  Ip,
  Post,
  RawBody,
  RequestMethod,
  Session,
  SignedCookies,
  Cookies,
  UploadedFile,
  UploadedFiles,
  type Type,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { Dto, Str, z } from '../../src/core/index.js';
import { Returns } from '../../src/nest/index.js';
import { unvalidatedDtoArgs } from '../../src/nest/passed-through-args.js';
import type { Route } from '../../src/nest/routes.js';
import { collectRouteViolations } from '../../src/testing/index.js';
import { appModule, compile, recordingLogger } from './fixtures.js';

@Dto('PassedThrough_Cookies')
class PassedThrough_Cookies {
  @Str({ max: 3 }) q!: string;
}

const PassedThrough_User = createParamDecorator((_data: unknown) => ({ q: 'waytoolong' }));

@Controller('passed-through')
class PassedThrough_Controller {
  @Get('cookies')
  @Returns(null, 200)
  cookies(@Cookies() _cookies: PassedThrough_Cookies, @SignedCookies('q') _signed: PassedThrough_Cookies) {
    return undefined;
  }

  @Post('others')
  @Returns(null)
  others(
    @Headers() _headers: PassedThrough_Cookies,
    @Session() _session: PassedThrough_Cookies,
    @UploadedFile() _file: PassedThrough_Cookies,
    @UploadedFiles() _files: PassedThrough_Cookies,
    @HostParam() _host: PassedThrough_Cookies,
    @Ip() _ip: PassedThrough_Cookies,
    @RawBody() _raw: PassedThrough_Cookies,
  ) {
    return undefined;
  }

  @Post('fine')
  @Returns(null)
  fine(
    @Cookies() _cookies: Record<string, string>,
    @Headers('x-id') _id: string,
    @RawBody({ schema: z.instanceof(Buffer) }) _raw: PassedThrough_Cookies,
    @PassedThrough_User() _user: PassedThrough_Cookies,
  ) {
    return undefined;
  }
}

function routeOf(controller: Type, method: string): Route {
  return {
    controller,
    method,
    handler: Reflect.get(controller.prototype as object, method) as object,
    verb: RequestMethod.GET,
    name: `${controller.name}.${method}`,
    endpoint: `GET /${method}`,
  };
}

const message = (endpoint: string, method: string, arg: string, decorator: string) =>
  `${endpoint} (PassedThrough_Controller.${method}): ${arg} is not validated: Nest passes @${decorator}() arguments through, so the @Dto type is not applied. Parse the value in the handler with parseDto(PassedThrough_Cookies, value).`;

describe('unvalidatedDtoArgs', () => {
  describe('accepts', () => {
    it('an argument without a @Dto type, with a schema, or of a custom decorator → not reported', () => {
      expect(unvalidatedDtoArgs(routeOf(PassedThrough_Controller, 'fine'))).toStrictEqual([]);
    });
  });

  describe('rejects', () => {
    it('@Cookies() / @SignedCookies(name) typed with a @Dto → one warning each', () => {
      expect(unvalidatedDtoArgs(routeOf(PassedThrough_Controller, 'cookies'))).toStrictEqual([
        {
          kind: 'unvalidated-dto',
          handler: 'PassedThrough_Controller.cookies',
          route: 'GET /cookies',
          arg: '@Cookies() (index 0, typed PassedThrough_Cookies)',
          message: message('GET /cookies', 'cookies', '@Cookies() (index 0, typed PassedThrough_Cookies)', 'Cookies'),
        },
        {
          kind: 'unvalidated-dto',
          handler: 'PassedThrough_Controller.cookies',
          route: 'GET /cookies',
          arg: "@SignedCookies('q') (index 1, typed PassedThrough_Cookies)",
          message: message(
            'GET /cookies',
            'cookies',
            "@SignedCookies('q') (index 1, typed PassedThrough_Cookies)",
            'SignedCookies',
          ),
        },
      ]);
    });

    it.each([
      ['Headers', 0],
      ['Session', 1],
      ['UploadedFile', 2],
      ['UploadedFiles', 3],
      ['HostParam', 4],
      ['Ip', 5],
      ['RawBody', 6],
    ])('@%s() typed with a @Dto → reported', (decorator, index) => {
      const args = unvalidatedDtoArgs(routeOf(PassedThrough_Controller, 'others')).map((violation) => violation.arg);
      expect(args).toContain(`@${decorator}() (index ${String(index)}, typed PassedThrough_Cookies)`);
    });
  });

  describe('edge cases', () => {
    it('at startup: a warning, never fatal (onMissingSchema: throw), and in the binder report', async () => {
      const logger = recordingLogger();
      const moduleRef = await compile(
        appModule({ onMissingSchema: 'throw', onMissingReturns: 'throw' }, [PassedThrough_Controller]),
        logger,
      );
      const warned = logger.warn.mock.calls.filter(([, context]) => context === 'nest-zod-kit');
      expect([warned.length, collectRouteViolations(moduleRef).map((violation) => violation.kind)]).toStrictEqual([
        9,
        Array.from({ length: 9 }, () => 'unvalidated-dto'),
      ]);
      await moduleRef.close();
    });
  });
});
