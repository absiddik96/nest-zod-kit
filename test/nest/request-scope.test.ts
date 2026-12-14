import { describe, expect, it } from 'vitest';
import { resolveOptions } from '../../src/nest/options.js';
import { currentRequest, runInRequestScope } from '../../src/nest/request-scope.js';

const options = resolveOptions();
const other = resolveOptions({ status: 409 });

describe('request scope', () => {
  describe('accepts', () => {
    it('inside a request → the options of the app that handles it', () => {
      expect(runInRequestScope({ options }, () => currentRequest())).toStrictEqual({ options });
    });

    it('the scope follows the request across awaits and timers', async () => {
      const seen = await runInRequestScope({ options: other }, async () => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        return currentRequest()?.options;
      });
      expect(seen).toBe(other);
    });

    it('two requests at once each see their own app', async () => {
      const seen = await Promise.all(
        [options, other].map((app) =>
          runInRequestScope({ options: app }, async () => {
            await new Promise((resolve) => setTimeout(resolve, 1));
            return currentRequest()?.options;
          }),
        ),
      );
      expect(seen).toStrictEqual([options, other]);
    });
  });

  describe('rejects', () => {
    it('outside a request → undefined', () => {
      expect(currentRequest()).toBeUndefined();
    });
  });

  describe('edge cases', () => {
    it('the scope ends with the request: no record of what it held is kept', () => {
      runInRequestScope({ options }, () => currentRequest());
      expect(currentRequest()).toBeUndefined();
    });

    it('a scope opened inside another replaces it until it ends', () => {
      const seen = runInRequestScope({ options }, () => [
        runInRequestScope({ options: other }, () => currentRequest()?.options),
        currentRequest()?.options,
      ]);
      expect(seen).toStrictEqual([other, options]);
    });
  });
});
