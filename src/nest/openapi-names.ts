import { type JsonSchema, refNamesIn, renameRefs, stableJson } from './openapi-json.js';
import type { Io } from './openapi-schema.js';

/** Where an OpenAPI document keeps its schemas, as a `$ref` prefix. */
export const COMPONENT_REF = '#/components/schemas/';

/**
 * The name a side's definition has while one document is being built (`__nzk_input__User`):
 * `@nestjs/swagger` merges every conversion's definitions into one map, so the two sides of a DTO
 * are kept apart until `finalNames` says whether they are one component or two.
 */
export function placeholderOf(io: Io, name: string): string {
  return `__nzk_${io}__${name}`;
}

const PLACEHOLDER = /^__nzk_(input|output)__(.+)$/s;

/** The side and the name of a placeholder; `undefined` for any other component name. */
export function parsePlaceholder(name: string): { readonly io: Io; readonly name: string } | undefined {
  const match = PLACEHOLDER.exec(name);
  return match ? { io: match[1] as Io, name: String(match[2]) } : undefined;
}

/**
 * The final component name of each placeholder of one document (refs between them by placeholder):
 * - a definition documented on one side only keeps its name (`User`);
 * - one documented on both sides is one component when both sides are the same, and otherwise
 *   `User` (response) and `UserInput` (request). A request side that refers to an `…Input`
 *   component differs too. `UserInput_2`, `_3`, … when `isTaken` (another component, a `@Dto`).
 *
 * Names follow the document's content only, so the same app always gets the same names.
 */
export function finalNames(
  components: Readonly<Record<string, JsonSchema>>,
  isTaken: (name: string) => boolean,
): Map<string, string> {
  const sides: Record<Io, Map<string, JsonSchema>> = { input: new Map(), output: new Map() };
  const toName = new Map<string, string>();
  for (const [placeholder, def] of Object.entries(components)) {
    const parsed = parsePlaceholder(placeholder);
    if (!parsed) continue;
    sides[parsed.io].set(parsed.name, def);
    toName.set(placeholder, parsed.name);
  }
  const split = splitNames(sides, toName);
  const taken = new Set([...sides.output.keys(), ...[...sides.input.keys()].filter((name) => !split.has(name))]);
  const names = new Map<string, string>();
  for (const [placeholder, name] of toName) names.set(placeholder, name);
  for (const name of [...split].sort()) {
    names.set(
      placeholderOf('input', name),
      freeName(`${name}Input`, (candidate) => taken.has(candidate) || isTaken(candidate)),
    );
    taken.add(String(names.get(placeholderOf('input', name))));
  }
  return names;
}

/** The names documented on both sides whose request side differs, also through what it refers to. */
function splitNames(sides: Record<Io, Map<string, JsonSchema>>, toName: ReadonlyMap<string, string>): Set<string> {
  const text = (def: JsonSchema | undefined): string => stableJson(renameRefs(def, toName, COMPONENT_REF));
  const both = [...sides.input.keys()].filter((name) => sides.output.has(name));
  const split = new Set(both.filter((name) => text(sides.input.get(name)) !== text(sides.output.get(name))));
  const refersToSplit = (name: string): boolean =>
    refNamesIn(sides.input.get(name), COMPONENT_REF).some((placeholder) => {
      const parsed = parsePlaceholder(placeholder);
      return parsed?.io === 'input' && split.has(parsed.name);
    });
  for (let grown = true; grown;) {
    const more = both.filter((name) => !split.has(name) && refersToSplit(name));
    for (const name of more) split.add(name);
    grown = more.length > 0;
  }
  return split;
}

/** `base`, or `base_2`, `base_3`, … : the first one not taken. */
function freeName(base: string, isTaken: (name: string) => boolean): string {
  let name = base;
  for (let suffix = 2; isTaken(name); suffix += 1) name = `${base}_${String(suffix)}`;
  return name;
}
