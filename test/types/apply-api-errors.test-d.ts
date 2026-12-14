import { describe, expectTypeOf, it } from 'vitest';
import { type ApiFieldError, applyApiErrors, type SetApiError } from '../../src/core/index.js';

/*
 * A structural copy of react-hook-form's `UseFormSetError<T>` (v7), so the test needs no
 * dependency on it. `FieldPath<T>` is simplified to the top-level keys, which is narrower than
 * `string` in the same way.
 */
type FieldPath<T> = Extract<keyof T, string>;
type LiteralUnion<T extends U, U extends string> = T | (U & Record<never, never>);
interface ErrorOption {
  message?: string;
  type?: LiteralUnion<'required' | 'min' | 'max' | 'pattern', string>;
  types?: Record<string, string | string[] | boolean | undefined>;
}
type UseFormSetError<T> = (
  name: FieldPath<T> | `root.${string}` | 'root',
  error: ErrorOption,
  options?: { shouldFocus: boolean },
) => void;

interface JobForm {
  title: string;
  salary: number;
}

declare const setError: UseFormSetError<JobForm>;

describe('applyApiErrors', () => {
  it("takes react-hook-form's typed form.setError", () => {
    expectTypeOf(applyApiErrors(null, setError)).toEqualTypeOf<boolean>();
  });

  it('takes a plain callback, and one with a narrower name', () => {
    applyApiErrors(null, (name: string, error: ApiFieldError) => [name, error]);
    const setTitleError = (name: 'title', error: { type: string; message?: string }): string => `${name} ${error.type}`;
    applyApiErrors(null, setTitleError);
    expectTypeOf<SetApiError>().parameters.toEqualTypeOf<[name: string, error: ApiFieldError]>();
  });

  it('rejects a callback whose error parameter does not fit', () => {
    // @ts-expect-error `type` is a string, not a number
    applyApiErrors(null, (_name: string, error: { type: number }) => error);
    // @ts-expect-error the name is a string, not a number
    applyApiErrors(null, (name: number) => name);
  });
});
