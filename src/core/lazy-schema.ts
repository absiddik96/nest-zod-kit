import { z } from 'zod';
import { resetLazy } from './zod-internals.js';

/**
 * `z.lazy`, except that a `resolve` that throws throws again on the next parse. zod's own lazy
 * schema remembers it was resolving when its getter throws and answers `undefined` after that,
 * so a DTO whose schema failed to build would fail with a `TypeError` on every later request.
 */
export function lazySchema<T>(resolve: () => z.ZodType<T>): z.ZodType<T> {
  const schema = z.lazy(() => {
    try {
      return resolve();
    } catch (error) {
      resetLazy(schema);
      throw error;
    }
  });
  return schema;
}
