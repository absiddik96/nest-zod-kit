/**
 * Builds Nest apps around generated DTOs for the OpenAPI properties, and turns the documented
 * schemas of an OpenAPI document into ajv validators.
 */
import 'reflect-metadata';
import { Body, Controller, Get, type INestApplication, type LoggerService, Post, type Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import type { AnyClass } from '../../src/core/index.js';
import { NestZodModule, Returns } from '../../src/nest/index.js';
import { namedClass } from './generated-dto.js';

/** Which side of the API a DTO is used on. */
export type Side = 'request' | 'response' | 'both';

export interface RoutedDto {
  readonly cls: AnyClass;
  readonly side: Side;
}

let controllers = 0;

const SILENT: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined };

/** Adds a handler `name` with `decorators`, as `@A() @B() name() {}` would. */
function addRoute(prototype: object, name: string, decorators: MethodDecorator[]): void {
  // A named function: Nest and swagger read a handler's metadata by its name.
  const handler = { [name]: () => undefined }[name];
  const descriptor: PropertyDescriptor = { value: handler, writable: true, configurable: true };
  Object.defineProperty(prototype, name, Reflect.decorate(decorators, prototype, name, descriptor));
}

/** A controller with `POST /d<i>` (body: the DTO) and/or `GET /d<i>` (`@Returns(DTO)`) per DTO. */
function controllerFor(dtos: readonly RoutedDto[]): AnyClass {
  const path = `prop-oa-${String(controllers++)}`;
  const cls = namedClass(path);
  const prototype = cls.prototype as object;
  dtos.forEach(({ cls: dto, side }, index) => {
    if (side !== 'response') {
      const name = `post${String(index)}`;
      Reflect.defineMetadata('design:paramtypes', [dto], prototype, name);
      Body()(prototype, name, 0);
      addRoute(prototype, name, [Post(`d${String(index)}`), Returns(null)]);
    }
    if (side !== 'request') addRoute(prototype, `get${String(index)}`, [Get(`d${String(index)}`), Returns(dto)]);
  });
  Controller(path)(cls);
  return cls;
}

/** An initialized app (not listening) with one controller for `dtos`, and its route prefix. */
export async function appFor(dtos: readonly RoutedDto[]): Promise<{ app: INestApplication; prefix: string }> {
  const controller = controllerFor(dtos);
  const moduleRef = await Test.createTestingModule({
    imports: [NestZodModule.forRoot()],
    controllers: [controller as Type],
  })
    .setLogger(SILENT)
    .compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  return { app, prefix: `/${controller.name}` };
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** OpenAPI 3.0 schema → JSON Schema: `nullable`, boolean `exclusiveMinimum`/`exclusiveMaximum`. */
function fromOpenApi30(schema: Json): Json {
  if (Array.isArray(schema)) return schema.map(fromOpenApi30);
  if (typeof schema !== 'object' || schema === null) return schema;
  const { nullable, exclusiveMinimum, exclusiveMaximum, minimum, maximum, ...rest } = schema;
  const converted: Record<string, Json> = Object.fromEntries(
    Object.entries(rest).map(([key, value]) => [key, fromOpenApi30(value)]),
  );
  exclusive(converted, { flag: exclusiveMinimum, bound: minimum, names: ['exclusiveMinimum', 'minimum'] });
  exclusive(converted, { flag: exclusiveMaximum, bound: maximum, names: ['exclusiveMaximum', 'maximum'] });
  return nullable === true ? { anyOf: [converted, { type: 'null' }] } : converted;
}

function exclusive(
  target: Record<string, Json>,
  options: { flag: Json | undefined; bound: Json | undefined; names: readonly [string, string] },
): void {
  const [exclusiveName, boundName] = options.names;
  if (typeof options.flag === 'number') target[exclusiveName] = options.flag;
  if (options.bound === undefined) return;
  target[options.flag === true ? exclusiveName : boundName] = options.bound;
}

/** Formats OpenAPI (and the package: `objectId`, next to its `pattern`) adds to JSON Schema's: documentation only. */
const DOCUMENTATION_FORMATS = ['int32', 'int64', 'float', 'double', 'byte', 'binary', 'password', 'objectId'];

export interface OpenApiDocument {
  readonly openapi: string;
  readonly paths: Record<string, Record<string, Record<string, unknown> | undefined> | undefined>;
  readonly components?: { readonly schemas?: Record<string, Json> };
}

/** Compiles the schemas of one document: `$ref`s to its components resolve. */
export function validatorsOf(document: OpenApiDocument): (schema: unknown) => ValidateFunction {
  const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: true });
  (addFormats as unknown as (instance: Ajv2020) => void)(ajv);
  for (const format of DOCUMENTATION_FORMATS) ajv.addFormat(format, true);
  const convert = document.openapi.startsWith('3.0') ? fromOpenApi30 : (schema: Json) => schema;
  const definitions = convert(document.components?.schemas ?? {});
  const relink = (schema: unknown): Json =>
    JSON.parse(JSON.stringify(schema).replaceAll('#/components/schemas/', '#/$defs/')) as Json;
  return (schema) => ajv.compile({ ...(relink(convert(schema as Json)) as object), $defs: relink(definitions) });
}

/** The JSON schema of `POST <path>`'s body, or of `GET <path>`'s 200 answer. */
export function documentedSchema(document: OpenApiDocument, path: string, side: 'request' | 'response'): unknown {
  const operation = document.paths[path]?.[side === 'request' ? 'post' : 'get'];
  type Content = { content?: Record<string, { schema?: unknown }> } | undefined;
  const holder =
    side === 'request'
      ? (operation?.requestBody as Content)
      : (operation?.responses as Record<string, Content> | undefined)?.['200'];
  const schema = holder?.content?.['application/json']?.schema;
  if (schema === undefined) throw new Error(`no documented ${side} schema at ${path}`);
  return schema;
}
