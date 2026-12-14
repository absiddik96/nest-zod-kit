# Frontend

## `nest-zod-kit/core` in the browser

`nest-zod-kit/core` imports no Nest package and no Node.js built-in, so a frontend can share DTO classes with the API and validate a form with the same rules (`safeParseDto`), or just read the API's errors.

- Turn on `experimentalDecorators` and `emitDecoratorMetadata` in the frontend's `tsconfig.json`, as in the API, and use a bundler that compiles legacy (experimental) decorators for the files with DTOs. Core itself reads no `design:type` metadata and needs no `reflect-metadata`.
- Import only from `nest-zod-kit/core`. `nest-zod-kit/nest` needs Nest and Node.js.
- The package is marked `sideEffects: false` and ships one file per source module, so a bundler drops what you do not import: `import { applyApiErrors } from 'nest-zod-kit/core'` on its own bundles to about 1.5 KB minified, without zod. A decorator, `parseDto` or `z` brings zod in.
- The DTO-name rule and the minified-name warning read `process.env.NODE_ENV` inside a `try`, so a bundler that defines `process.env.NODE_ENV` folds it to a constant. Without that definition, a browser (no `process`) counts as not production (see [DTO names](presence-and-mapped-dtos.md#dto-names)).

## `applyApiErrors`

With the default codes-only errors, `applyApiErrors(body, setError, options?)` puts the details of a 422 response on a form. It takes react-hook-form's `setError` as it is, or any function with the same shape.

```ts
// job-form.ts (browser)
import { applyApiErrors } from 'nest-zod-kit/core';
import type { UseFormSetError } from 'react-hook-form';

interface JobForm {
  company: string;
  contactEmail: string;
}

export async function submitJob(
  values: JobForm,
  setError: UseFormSetError<JobForm>,
  t: (key: string, params?: object) => string,
): Promise<boolean> {
  const res = await fetch('/jobs', {
    method: 'POST',
    body: JSON.stringify(values),
    headers: { 'content-type': 'application/json' },
  });
  if (res.ok) return true;
  const handled = applyApiErrors(await res.json(), setError, { translate: (d) => t(`errors.${d.code}`, d.params) });
  if (!handled) alert('Something went wrong');
  return false;
}
```

- It calls `setError(field, { type: code, message })` once per field, with the first detail of that field.
- The message is the detail's own `message` (server-side messages), else what `translate(detail)` returns, else it is left out.
- It returns `false`, and sets nothing, for a body that is not a validation error (a 500, a 404, a different error format). Malformed details (no `code`, say) are skipped.
- **Errors that belong to no form field go to `root.serverError`** (change it with `rootName`): a detail whose `field` is `null`, `""` or missing, and one whose field contains a key the client sent that no form can hold: one written in brackets (`meta["b.c"]`, `[""]`), with an escape (`\u000a`), or cut short (`…`). Those are errors of the whole object: a `@Check` without a `path`, `fieldError(null, …)`, the `TOO_MANY_UNKNOWN_FIELDS` and `TOO_MANY_ISSUES` summaries, every error of a named argument such as `@Query('page', { schema })` (which validates a single value), and unknown keys with odd names. Only the first one is set; each keeps its own `type` and message (`translate` gets the detail with its `field` as sent).
- Show `errors.root?.serverError` somewhere in the form, or those errors are invisible.

The codes and their `params` are listed in [Errors and messages](errors-and-messages.md#codes); `params` holds what a translation needs (`{ max: 120 }`).
