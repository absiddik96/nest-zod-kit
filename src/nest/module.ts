import {
  type ConfigurableModuleAsyncOptions,
  ConfigurableModuleBuilder,
  type DynamicModule,
  Module,
} from '@nestjs/common';
import {
  APP_FILTER,
  APP_INTERCEPTOR,
  APP_PIPE,
  DiscoveryService,
  MetadataScanner,
  ModulesContainer,
} from '@nestjs/core';
import { SchemaBinder } from './binder.js';
import { DtoValidationFilter } from './filter.js';
import { loadSwagger, type SwaggerHolder } from './openapi.js';
import { type NestZodModuleOptions, resolveOptions, type ResolvedNestZodOptions } from './options.js';
import { modulePipe } from './pipe.js';
import { NEST_ZOD_BINDER, NEST_ZOD_OPTIONS, SWAGGER_MODULE } from './tokens.js';
import { ValidationInterceptor } from './validation-interceptor.js';

const { ConfigurableModuleClass, MODULE_OPTIONS_TOKEN } = new ConfigurableModuleBuilder<NestZodModuleOptions>({
  moduleName: 'NestZod',
})
  .setClassMethodName('forRoot')
  // Always global, with no `isGlobal` option: the pipe and the filter are app-wide
  // anyway, and they (and every feature module) need `NEST_ZOD_OPTIONS`.
  .setExtras({}, (definition) => ({ ...definition, global: true }))
  .build();

/** Options of `NestZodModule.forRootAsync()`: `useFactory` + `inject`, `useClass` or `useExisting`. */
export type NestZodModuleAsyncOptions = ConfigurableModuleAsyncOptions<NestZodModuleOptions>;

/**
 * Registers, for the whole app: the fail-closed `ZodValidationPipe`, `DtoValidationFilter` (it
 * answers `DtoValidationHttpException` and `DtoValidationError` on HTTP), an interceptor (it opens
 * each request's scope, so another `ZodValidationPipe` passes values through and `fieldError()`
 * takes the app's status, and applies `exceptionFactory`), and the schema binder that
 * prepares every route (its arguments, its `@Returns` check and its OpenAPI documentation)
 * while the app is created. Always global: there is no `isGlobal` option, and every module can
 * inject `NEST_ZOD_OPTIONS`.
 *
 * @example
 * @Module({ imports: [NestZodModule.forRoot({ messages: { locales: ['bn', 'en'] } })] })
 * export class AppModule {}
 */
@Module({
  providers: [
    {
      provide: NEST_ZOD_OPTIONS,
      useFactory: (options: NestZodModuleOptions | undefined): ResolvedNestZodOptions => resolveOptions(options),
      inject: [MODULE_OPTIONS_TOKEN],
    },
    // `@nestjs/swagger` when installed; a provider of its own so a test can override it. Held in a
    // plain object: the module namespace has a null prototype, and explorers such as
    // `@nestjs/graphql`'s read `instance.constructor` of every provider.
    { provide: SWAGGER_MODULE, useFactory: async (): Promise<SwaggerHolder> => ({ swagger: await loadSwagger() }) },
    {
      provide: NEST_ZOD_BINDER,
      useFactory: (options: ResolvedNestZodOptions, modules: ModulesContainer, holder: SwaggerHolder): SchemaBinder => {
        assertImportedOnce(modules);
        const discovery = new DiscoveryService(modules);
        return new SchemaBinder(options, modules.applicationId).bind(discovery, new MetadataScanner(), holder.swagger);
      },
      inject: [NEST_ZOD_OPTIONS, ModulesContainer, SWAGGER_MODULE],
    },
    { provide: APP_PIPE, useFactory: modulePipe, inject: [NEST_ZOD_OPTIONS] },
    { provide: APP_INTERCEPTOR, useClass: ValidationInterceptor },
    { provide: APP_FILTER, useClass: DtoValidationFilter },
  ],
  exports: [NEST_ZOD_OPTIONS, NEST_ZOD_BINDER],
})
export class NestZodModule extends ConfigurableModuleClass {
  /** Registers the module with `options` (all optional). Global. */
  static override forRoot(options: NestZodModuleOptions = {}): DynamicModule {
    return super.forRoot(options);
  }

  /** Registers the module with options from a factory, e.g. from `ConfigService`. Global. */
  static override forRootAsync(options: NestZodModuleAsyncOptions): DynamicModule {
    return super.forRootAsync(options);
  }
}

/**
 * Two `NestZodModule`s in one app (`forRoot()` in two modules, or `forRoot()` and
 * `forRootAsync()`) would register the pipe, the filter and the binder twice:
 * every argument would be parsed twice, and a value the first pipe coerced (`page: 2`) fails
 * the second. The module is global, so it belongs in the root module only.
 */
function assertImportedOnce(modules: ModulesContainer): void {
  const count = [...modules.values()].filter((module) => module.metatype === NestZodModule).length;
  if (count <= 1) return;
  throw new Error(
    `nest-zod-kit: NestZodModule is imported ${String(count)} times in this app (forRoot() / forRootAsync()). ` +
      'Import it once, in the root module: it is global, so every module already gets its pipe, filter and options.',
  );
}
