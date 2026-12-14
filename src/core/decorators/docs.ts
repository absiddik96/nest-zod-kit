import { decoratedField } from '../metadata.js';
import type { DocOptions } from '../types.js';

/**
 * OpenAPI documentation for a field: description, example, deprecated.
 * Use it together with a type decorator; it does not change validation.
 *
 * @example
 * @Doc({ description: 'Monthly salary in paisa', example: 5_000_000 })
 * @Int({ min: 0 }) salaryPaisa!: number;
 */
export function Doc(options: DocOptions) {
  return (target: object, key: string): void => {
    const field = decoratedField(target, key, 'Doc');
    field.doc = { ...field.doc, ...options };
  };
}
