// Framework-free constants, shared by `nest-zod-kit/nest` and `nest-zod-kit/testing`.
// This file must not import @nestjs/*: the testing entry loads it without Nest.

/** Injection token of the resolved module options. */
export const NEST_ZOD_OPTIONS: unique symbol = Symbol.for('nest-zod-kit.options');

/** Injection token of the schema binder (its report: `violations`). */
export const NEST_ZOD_BINDER: unique symbol = Symbol.for('nest-zod-kit.binder');

/** Injection token of `{ swagger }`: the `@nestjs/swagger` module, `undefined` when it is not installed. Internal. */
export const SWAGGER_MODULE: unique symbol = Symbol.for('nest-zod-kit.swagger');

/** The context of the package's log lines. */
export const LOGGER_CONTEXT = 'nest-zod-kit';

/** Metadata key `@Returns` stores its spec under, on the handler function. */
export const RETURNS_METADATA: unique symbol = Symbol.for('nest-zod-kit.returns');

/** A route problem found when the app starts. */
export interface RouteViolation {
  /**
   * `missing-schema`: a `@Body()` / `@Query()` / `@Param()` argument (whole, or one field other than
   * a path param by name) without a `@Dto` type or `schema`. `missing-returns`: a route without
   * `@Returns`. `unvalidated-dto`: an argument of one of Nest's own decorators that the pipe passes
   * through (`@Cookies()`, `@SignedCookies()`, `@Headers()`, `@UploadedFile()`, …) typed with a `@Dto`
   * class, which is never applied to it (always a warning).
   */
  readonly kind: 'missing-schema' | 'missing-returns' | 'unvalidated-dto';
  /** E.g. `JobsController.create`. */
  readonly handler: string;
  /**
   * E.g. `POST /jobs`, or `POST /admin/jobs (version 2)`: with the path of `RouterModule` and the
   * version, but without the global prefix (`app.setGlobalPrefix()` runs after the check).
   */
  readonly route: string;
  /** The argument, for `missing-schema` and `unvalidated-dto`, e.g. `@Body() (index 0, typed Object)`. */
  readonly arg?: string;
  /** What is wrong and how to fix it. */
  readonly message: string;
}

/** What the schema binder found and did. Available as `app.get(NEST_ZOD_BINDER)`. */
export interface BinderReport {
  /**
   * The route problems found while the app was created, in route order. In a running app these
   * are the ones its options only warn about: a fatal one stops the app.
   */
  readonly violations: readonly RouteViolation[];
}
