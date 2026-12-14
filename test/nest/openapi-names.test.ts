import { describe, expect, it } from 'vitest';
import type { JsonSchema } from '../../src/nest/openapi-json.js';
import { COMPONENT_REF, finalNames, parsePlaceholder, placeholderOf } from '../../src/nest/openapi-names.js';

const input = (name: string): string => placeholderOf('input', name);
const output = (name: string): string => placeholderOf('output', name);
/** A ref to a placeholder, as `@nestjs/swagger` writes it in the document. */
const ref = (placeholder: string): JsonSchema => ({ $ref: COMPONENT_REF + placeholder });
const never = (): boolean => false;

/** The final names, as `{ placeholder: name }`. */
function namesOf(components: Record<string, JsonSchema>, isTaken: (name: string) => boolean = never) {
  return Object.fromEntries(finalNames(components, isTaken));
}

describe('placeholderOf / parsePlaceholder', () => {
  describe('accepts', () => {
    it.each([
      ['input', 'User', '__nzk_input__User'],
      ['output', 'Recursive_0123456789ab', '__nzk_output__Recursive_0123456789ab'],
      ['input', 'a.b-c', '__nzk_input__a.b-c'],
    ] as const)('%s %s ↔ %s', (io, name, placeholder) => {
      expect(placeholderOf(io, name)).toBe(placeholder);
      expect(parsePlaceholder(placeholder)).toEqual({ io, name });
    });
  });

  describe('rejects', () => {
    it.each(['User', '__nzk_error__0', '__nzk_both__User', '__nzk_input__', 'x__nzk_input__User'])(
      '%s → undefined',
      (name) => {
        expect(parsePlaceholder(name)).toBeUndefined();
      },
    );
  });

  describe('edge cases', () => {
    it('a name with the marker inside it keeps it', () => {
      expect(parsePlaceholder(input('__nzk_output__X'))).toEqual({ io: 'input', name: '__nzk_output__X' });
    });
  });
});

describe('finalNames', () => {
  const user = (minLength: number): JsonSchema => ({
    type: 'object',
    properties: { name: { type: 'string', minLength } },
  });

  describe('accepts', () => {
    it('one side only keeps its name, on either side', () => {
      expect(namesOf({ [input('Req')]: user(1), [output('Res')]: user(2) })).toEqual({
        [input('Req')]: 'Req',
        [output('Res')]: 'Res',
      });
    });

    it('both sides the same → one name for both', () => {
      expect(namesOf({ [input('User')]: user(1), [output('User')]: user(1) })).toEqual({
        [input('User')]: 'User',
        [output('User')]: 'User',
      });
    });

    it('both sides different → the response keeps the name, the request is …Input', () => {
      expect(namesOf({ [input('User')]: user(1), [output('User')]: user(2) })).toEqual({
        [input('User')]: 'UserInput',
        [output('User')]: 'User',
      });
    });

    it('refs to the same name on both sides compare equal (only the placeholders differ)', () => {
      const components = {
        [input('Holder')]: { properties: { self: ref(input('Holder')) } },
        [output('Holder')]: { properties: { self: ref(output('Holder')) } },
      };
      expect(namesOf(components)).toEqual({ [input('Holder')]: 'Holder', [output('Holder')]: 'Holder' });
    });

    it('a request side that refers to a split one is split too, transitively (through a Recursive_ definition)', () => {
      const components = {
        [input('Addr')]: user(1),
        [output('Addr')]: user(2),
        [input('Recursive_aaaaaaaaaaaa')]: { items: [ref(input('Addr')), ref(input('Recursive_aaaaaaaaaaaa'))] },
        [output('Recursive_aaaaaaaaaaaa')]: { items: [ref(output('Addr')), ref(output('Recursive_aaaaaaaaaaaa'))] },
        [input('Holder')]: { properties: { tree: ref(input('Recursive_aaaaaaaaaaaa')) } },
        [output('Holder')]: { properties: { tree: ref(output('Recursive_aaaaaaaaaaaa')) } },
        [input('Same')]: user(3),
        [output('Same')]: user(3),
      };
      expect(namesOf(components)).toEqual({
        [input('Addr')]: 'AddrInput',
        [output('Addr')]: 'Addr',
        [input('Recursive_aaaaaaaaaaaa')]: 'Recursive_aaaaaaaaaaaaInput',
        [output('Recursive_aaaaaaaaaaaa')]: 'Recursive_aaaaaaaaaaaa',
        [input('Holder')]: 'HolderInput',
        [output('Holder')]: 'Holder',
        [input('Same')]: 'Same',
        [output('Same')]: 'Same',
      });
    });

    it('a request-only definition that refers to an …Input one keeps its name', () => {
      const components = {
        [input('Addr')]: user(1),
        [output('Addr')]: user(2),
        [input('Create')]: { properties: { addr: ref(input('Addr')) } },
      };
      expect(namesOf(components)).toEqual({
        [input('Addr')]: 'AddrInput',
        [output('Addr')]: 'Addr',
        [input('Create')]: 'Create',
      });
    });
  });

  describe('rejects', () => {
    it.each<[string, Record<string, JsonSchema>, (name: string) => boolean, string]>([
      ['taken elsewhere (a @Dto, another component)', {}, (name) => name === 'UserInput', 'UserInput_2'],
      ['taken twice', {}, (name) => name === 'UserInput' || name === 'UserInput_2', 'UserInput_3'],
      ['a plain name of this document', { [input('UserInput')]: user(9) }, never, 'UserInput_2'],
      ['a response name of this document', { [output('UserInput')]: user(9) }, never, 'UserInput_2'],
    ])('…Input %s → the next free suffix', (_label, more, isTaken, expected) => {
      const names = namesOf({ [input('User')]: user(1), [output('User')]: user(2), ...more }, isTaken);
      expect(names[input('User')]).toBe(expected);
    });
  });

  describe('edge cases', () => {
    it('suffixes are given in name order, whatever the order of the components', () => {
      const split = (name: string): Record<string, JsonSchema> => ({
        [input(name)]: user(1),
        [output(name)]: user(2),
      });
      // `AInput` is the name `A` asks for first; `AIn` is split too and would get `AInInput`.
      const taken = (name: string): boolean => name === 'BInput';
      const forward = namesOf({ ...split('A'), ...split('B'), [input('AInput')]: user(5) }, taken);
      const backward = namesOf({ [input('AInput')]: user(5), ...split('B'), ...split('A') }, taken);
      expect(forward).toEqual(backward);
      expect(forward[input('A')]).toBe('AInput_2');
      expect(forward[input('B')]).toBe('BInput_2');
    });

    it('a name chosen for one split name is not given to the next one', () => {
      const components = {
        [input('X')]: user(1),
        [output('X')]: user(2),
        [input('XInput')]: user(3),
        [output('XInput')]: user(4),
      };
      expect(namesOf(components)).toEqual({
        [input('X')]: 'XInput_2',
        [output('X')]: 'X',
        [input('XInput')]: 'XInputInput',
        [output('XInput')]: 'XInput',
      });
    });

    it('component names that are no placeholders are left out', () => {
      expect(namesOf({ User: user(1), __nzk_error__0: {}, [input('A')]: user(1) })).toEqual({ [input('A')]: 'A' });
    });

    it('no components → no names', () => {
      expect(finalNames({}, never).size).toBe(0);
    });
  });
});
