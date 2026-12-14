import { Dto } from './decorators/class.js';
import { assertLengths } from './decorators/number-bounds.js';
import { Int } from './decorators/number.js';
import { ArrayOf } from './decorators/structure.js';
import {
  type AnyClass,
  type ClassTarget,
  collectMeta,
  type DtoClass,
  dtoName,
  type FieldMeta,
  isDto,
  ownMeta,
  prototypeOf,
} from './metadata.js';
import { store } from './metadata-store.js';

/**
 * `T` with its keys spelled out (`{ a: string } & { b: number }` shows as `{ a: string; b: number }`):
 * the instance type of the classes `PartialDto` & co. return.
 */
export type Plain<T> = { [K in keyof T]: T[K] };

/**
 * Every field becomes `@Optional()` (`key?: T | null`), for PATCH requests.
 * Defaults are removed, so fields the client did not send are never overwritten.
 * Cross-field `@Check`s are dropped (their fields may be missing); add them again on the subclass.
 *
 * @example
 * @Dto('UpdateJobRequest')
 * export class UpdateJobRequest extends PartialDto(CreateJobRequest) {
 *   @Int({ min: 0 }) expectedVersion!: number;
 * }
 */
export function PartialDto<T>(dto: ClassTarget<T>): DtoClass<Plain<{ [K in keyof T]?: T[K] | null }>> {
  return derive(`Partial${dto.name}`, dto, (fields) =>
    fields.map(({ default: _default, nullable: _nullable, requiredIf: _requiredIf, ...field }) => ({
      ...field,
      optional: true,
    })),
  );
}

/**
 * The keys of `T` that can be fields: its string keys that are not methods. `PickDto` / `OmitDto`
 * take any string key of `T`, so they also work in generic helpers (where this type cannot be
 * resolved); a key that is no field (a method) throws when the class is created.
 */
export type FieldKeys<T> = {
  [K in keyof T & string]: T[K] extends (...args: never[]) => unknown ? never : K;
}[keyof T & string];

/**
 * Only the listed fields. Cross-field `@Check`s are dropped. A key that is no field (a method)
 * throws: `nest-zod-kit: PickDto(Job): no field 'Job.label'.`
 *
 * @example
 * export class JobTitleOnly extends PickDto(CreateJobRequest, ['title']) {}
 */
export function PickDto<T, const K extends keyof T & string>(
  dto: ClassTarget<T>,
  keys: readonly K[],
): DtoClass<Plain<Pick<T, K>>> {
  assertKeys('PickDto', dto, keys);
  const picked = new Set<string>(keys);
  return derive(`Pick${dto.name}`, dto, (fields) => fields.filter((field) => picked.has(field.key)));
}

/**
 * All fields except the listed ones. Cross-field `@Check`s are dropped. A key that is no field
 * (a method) throws, as for `PickDto`.
 *
 * @example
 * export class JobWithoutLink extends OmitDto(CreateJobRequest, ['link']) {}
 */
export function OmitDto<T, const K extends keyof T & string>(
  dto: ClassTarget<T>,
  keys: readonly K[],
): DtoClass<Plain<Omit<T, K>>> {
  assertKeys('OmitDto', dto, keys);
  const omitted = new Set<string>(keys);
  return derive(`Omit${dto.name}`, dto, (fields) => fields.filter((field) => !omitted.has(field.key)));
}

/**
 * Fields of both DTOs (the second wins on a clash, in the type too), with the `@Check`s of both.
 *
 * @example
 * export class JobWithSalary extends IntersectDto(CreateJobRequest, SalaryRange) {}
 */
export function IntersectDto<A, B>(a: ClassTarget<A>, b: ClassTarget<B>): DtoClass<Plain<Omit<A, keyof B> & B>> {
  const cls = emptyClass(`${a.name}${b.name}`);
  const meta = ownMeta(cls);
  for (const source of [a, b]) {
    const sourceMeta = collectMeta(source);
    for (const field of sourceMeta.fields.values()) meta.fields.set(field.key, { ...field });
    meta.checks.push(...sourceMeta.checks);
  }
  return cls as DtoClass<Plain<Omit<A, keyof B> & B>>;
}

function derive<R>(name: string, dto: ClassTarget, map: (fields: FieldMeta[]) => FieldMeta[]): DtoClass<R> {
  const cls = emptyClass(name);
  const meta = ownMeta(cls);
  for (const field of map([...collectMeta(dto).fields.values()])) meta.fields.set(field.key, field);
  return cls as DtoClass<R>;
}

/** A fresh class to extend. It stays empty: what it declares lives in the metadata store. */
function emptyClass(name: string): AnyClass {
  // eslint-disable-next-line @typescript-eslint/no-extraneous-class -- the fields are metadata, not class members
  const cls = class {};
  Object.defineProperty(cls, 'name', { value: name });
  return cls;
}

/** Throws when a key is no field of the DTO: `nest-zod-kit: PickDto(Job): no field 'Job.nope'.` */
function assertKeys(helper: string, dto: ClassTarget, keys: readonly string[]): void {
  const fields = collectMeta(dto).fields;
  const unknown = keys.filter((key) => !fields.has(key)).map((key) => `'${dto.name}.${key}'`);
  if (unknown.length > 0) throw new Error(`nest-zod-kit: ${helper}(${dto.name}): no field ${unknown.join(', ')}.`);
}

/** One page of a list response: what `Paginated(Item)` validates. */
export interface PageOf<T> {
  /** The items on this page, at most the `max` given to `Paginated`. */
  items: T[];
  /** How many items there are on all pages together, an integer >= 0. */
  total: number;
  /** The number of this page, from 1. */
  page: number;
  /** Items per page the client asked for, from 1. */
  limit: number;
}

/** Options of `Paginated`. */
export interface PaginatedOptions {
  /** Most items on a page (`maxItems` in OpenAPI), a whole number >= 1. Default `DEFAULT_PAGE_MAX`. */
  readonly max?: number;
}

/** Most items on a page when `Paginated` is not given a `max`. */
const DEFAULT_PAGE_MAX = 100;

/**
 * A DTO for one page of `Item`s, named `<Item>Page` (`@Dto` name of the item + `Page`):
 * `{ items: Item[] (at most max), total: int ≥ 0, page: int ≥ 1, limit: int ≥ 1 }`.
 * Created once per item DTO, also across installed copies of the package; asking again with
 * another `max` throws (one OpenAPI name, one shape). A `max` that is not a whole number >= 1
 * throws. The page's `@Dto` name follows the usual rules: a project DTO already named
 * `<Item>Page` makes it throw (outside production, a class of that class name is replaced, with
 * a hot-reload warning).
 *
 * @example
 * @Get() @Returns(Paginated(JobResponse))
 * list(@Query() query: ListJobsQuery): Promise<PageOf<JobResponse>> { … }
 */
export function Paginated<T>(item: ClassTarget<T>, options: PaginatedOptions = {}): DtoClass<PageOf<T>> {
  const max = options.max ?? DEFAULT_PAGE_MAX;
  assertLengths(`Paginated(${item.name})`, { max }, true);
  const known = store.pages.get(item);
  if (known) {
    if (known.max !== max) {
      throw new Error(
        `nest-zod-kit: Paginated(${item.name}) was already created with max ${String(known.max)}. One item DTO has one page DTO.`,
      );
    }
    return known.page as DtoClass<PageOf<T>>;
  }
  const page = pageClass(item, max);
  store.pages.set(item, { max, page });
  return page;
}

function pageClass<T>(item: ClassTarget<T>, max: number): DtoClass<PageOf<T>> {
  const className = item.name;
  if (!isDto(item)) {
    throw new Error(
      `nest-zod-kit: Paginated(${className}): ${className} is not a DTO. Add @Dto('${className}') to it.`,
    );
  }
  const itemName = dtoName(item);
  const cls = emptyClass(`${itemName}Page`);
  const prototype = prototypeOf(cls) as Record<keyof PageOf<T>, unknown>;
  ArrayOf(() => item, { max })(prototype, 'items');
  Int({ min: 0 })(prototype, 'total');
  Int({ min: 1 })(prototype, 'page');
  Int({ min: 1 })(prototype, 'limit');
  Dto(`${itemName}Page`, { description: `A page of ${itemName}.` })(cls);
  return cls as DtoClass<PageOf<T>>;
}
