import { classNameOf, collectMeta, type DtoClass, dtoName, isDto } from '../core/metadata.js';
import { store } from '../core/metadata-store.js';
import { isRecord } from '../core/values.js';
import { COMPONENT_REF } from './openapi-names.js';

/** An OpenAPI document as `@nestjs/swagger` builds it, as far as the package reads it. */
export interface SwaggerDocument {
  readonly paths: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly components?: { readonly schemas?: Readonly<Record<string, unknown>> };
}

/** The keys of a path item that are operations. */
const METHODS = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);

/**
 * Where a component is used, for errors: the operations whose schemas refer to it
 * (`GET /users, POST /users`), else the components that do, else "no route".
 */
export function routesReferring(document: SwaggerDocument, name: string): string {
  const ref = `"$ref":${JSON.stringify(COMPONENT_REF + name)}`;
  const operations: string[] = [];
  for (const [path, item] of Object.entries(document.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      if (METHODS.has(method) && JSON.stringify(operation).includes(ref))
        operations.push(`${method.toUpperCase()} ${path}`);
    }
  }
  if (operations.length > 0) return operations.join(', ');
  const holders = Object.entries(document.components?.schemas ?? {})
    .filter(([, schema]) => JSON.stringify(schema).includes(ref))
    .map(([holder]) => `component '${holder}'`);
  return holders.length > 0 ? holders.join(', ') : 'no route (extraModels or @ApiExtraModels)';
}

/** The component names the package writes, with where each comes from, and the other components. */
interface Components {
  readonly ours: ReadonlyMap<string, string>;
  readonly foreign: Readonly<Record<string, unknown>>;
  /** The DTOs this document documents. */
  readonly dtos: Iterable<DtoClass>;
}

/**
 * Every component of the document that is not the package's is checked. It is an error when it is
 * `@nestjs/swagger`'s own model of a `@Dto` class, or another schema under a name the package uses.
 * A model of a DTO is an object of (some of) its fields, named after it: the fields the CLI plugin
 * lists, or none (`@nestjs/swagger` reads no field of a DTO). It counts for a DTO this document
 * uses, and for any other DTO only when it has no fields: a class of yours with `@ApiProperty`
 * fields that only shares its name with a DTO the document does not use is left alone.
 *
 * @throws Error naming the component, the routes that use it and what to do instead
 */
export function assertCanonical(document: SwaggerDocument, components: Components): void {
  const documented = byName(components.dtos);
  let everywhere: Map<string, DtoClass> | undefined;
  for (const name of Object.keys(components.foreign).sort()) {
    const component = components.foreign[name];
    const candidate =
      documented.get(name) ?? (hasNoFields(component) ? (everywhere ??= byName(allDtos())).get(name) : undefined);
    const dto = candidate !== undefined && isModelOf(component, candidate) ? candidate : undefined;
    const where = routesReferring(document, name);
    if (dto !== undefined) {
      const cls = classNameOf(dto);
      throw new Error(
        `nest-zod-kit: ${where}: the OpenAPI component '${name}' is @nestjs/swagger's own model of the class ${cls} (@Dto('${dtoName(dto)}')), which does not document its rules (it lists none of its fields, or only their names and types). A @Dto class given as a type (@ApiResponse({ type }), @ApiBody({ type }), @ApiQuery({ type }), @ApiParam({ type }), a lazy type: () => ${cls}, @ApiExtraModels or extraModels) is read by @nestjs/swagger, not by nest-zod-kit: use @Returns(${cls}) for a response, or standardSchema: schemaOf(${cls}).`,
      );
    }
    const ours = components.ours.get(name);
    if (ours === undefined) continue;
    throw new Error(
      `nest-zod-kit: ${where}: two different schemas are documented as the OpenAPI component '${name}': one in ${ours}, one @nestjs/swagger wrote itself (a class with @ApiProperty, or another library's schema). Give one of them another name (@Dto(name) or meta({ id })).`,
    );
  }
}

/**
 * Each DTO by its `@Dto` name and by its class name (`@nestjs/swagger` names a class's model
 * after the class); a `@Dto` name wins over another DTO's class name.
 */
function byName(dtos: Iterable<DtoClass>): Map<string, DtoClass> {
  const names = new Map<string, DtoClass>();
  const list = [...dtos];
  for (const dto of list) names.set(classNameOf(dto), dto);
  for (const dto of list) names.set(dtoName(dto), dto);
  return names;
}

/** Every DTO of the process. */
function allDtos(): DtoClass[] {
  return [...store.dtoNames.values()].map(({ cls }) => cls).filter((cls) => isDto(cls));
}

function hasNoFields(component: unknown): boolean {
  return isRecord(component) && (!isRecord(component.properties) || Object.keys(component.properties).length === 0);
}

/** True for what `@nestjs/swagger` writes for the class: an object of (some of) the DTO's fields. */
function isModelOf(component: unknown, dto: DtoClass): boolean {
  if (!isRecord(component) || component.type !== 'object') return false;
  const fields = collectMeta(dto).fields;
  const properties = isRecord(component.properties) ? Object.keys(component.properties) : [];
  return properties.every((key) => fields.has(key));
}
