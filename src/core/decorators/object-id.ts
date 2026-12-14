import { z } from 'zod';
import { extend, type Extend, extendedResponse, type FieldDecorator, fieldDecorator } from '../field.js';
import type { FieldOptions } from '../types.js';
import { isObject } from '../values.js';

/** A MongoDB ObjectId in its usual form: 24 lowercase hex digits. What a parsed value is. */
const OBJECT_ID = /^[0-9a-f]{24}$/;

/** What a request accepts before it is trimmed and lowercased; OpenAPI shows it as the input pattern. */
const OBJECT_ID_INPUT = /^\s*[0-9a-fA-F]{24}\s*$/;

/** Something that writes itself as hex, as a MongoDB `ObjectId` (bson, mongoose) does. */
interface HexWritable {
  toHexString(): unknown;
}

function isHexWritable(value: unknown): value is HexWritable {
  return isObject(value) && typeof value.toHexString === 'function';
}

/**
 * A MongoDB ObjectId, as 24 hex digits. Trimmed and lowercased (`' 65A1… '` → `'65a1…'`).
 * Failure code: `INVALID_FORMAT` with `params: { format: 'objectId' }`. OpenAPI shows a string
 * with `format: objectId` and the pattern: `^\s*[0-9a-fA-F]{24}\s*$` for the input side (what a
 * client may send), `^[0-9a-f]{24}$` for the output side. Works as an `@ArrayOf` / `@QueryArray` item.
 *
 * A response schema takes a hex string as it is, or an object with `toHexString()` (an
 * `ObjectId` from bson or mongoose), which it writes as its hex string; no format is checked.
 * The extend callback gets the parsed string (after the input pattern passed): it can add rules
 * or change the result, not widen what a request accepts (for `null`, use `@Nullable()`).
 *
 * @example
 * @ObjectId() companyId!: string;
 * @ArrayOf(ObjectId(), { max: 50 }) tagIds!: string[];
 */
export function ObjectId<R extends z.ZodType = z.ZodString>(
  options: FieldOptions = {},
  extendFn?: Extend<z.ZodString, R>,
): FieldDecorator<z.output<R>> {
  return fieldDecorator<z.output<R>>(
    'ObjectId',
    (mode) => {
      // The extend callback's schema takes the string the input side passes on.
      const output = (): z.ZodString => z.string().trim().toLowerCase().check(z.stringFormat('objectId', OBJECT_ID));
      if (mode === 'response') return extendedResponse(responseObjectId(), output, extendFn) as z.ZodType<z.output<R>>;
      // Two sides, so OpenAPI shows what a client may send (input) and what the server gets (output).
      const input = z.string().check(z.stringFormat('objectId', OBJECT_ID_INPUT));
      return input.pipe(extend(output(), extendFn) as z.ZodType as z.ZodString) as z.ZodType as z.ZodType<z.output<R>>;
    },
    options,
  );
}

/** A string as it is, or what an object's `toHexString()` returns (which must be a string). */
function responseObjectId(): z.ZodType<string> {
  return z.preprocess((value) => (isHexWritable(value) ? value.toHexString() : value), z.string());
}
