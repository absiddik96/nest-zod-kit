/**
 * The OpenAPI document against the runtime (BRIEF5 decision 6), over apps built from generated DTOs.
 *
 * Contract, for a document from `createOpenApiDocument(app, config)` (OpenAPI 3.0 and 3.1):
 * - docs vs runtime, request: every body the server accepts validates against the documented
 *   request schema. Known limits, left out: padded and blank strings (the server trims, and turns
 *   blank into null), `@Query*` decorators and raw `z.preprocess` (documented by the parsed value).
 * - docs vs runtime, response: what a `@Returns` route sends validates against its documented schema.
 * - determinism: the document of an app is the same before and after another app, with the same
 *   DTOs on other sides, was created, documented and closed, and after a plain
 *   `SwaggerModule.createDocument` of the app (which must not throw either).
 */
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import fc from 'fast-check';
import { describe, it } from 'vitest';
import { type AnyClass, safeParseDto, schemaOf } from '../../src/core/index.js';
import { createOpenApiDocument } from '../../src/nest/index.js';
import { FIELD_SPECS } from './field-specs.js';
import { buildDto, describeFields, fieldsArb, type GeneratedField, inputArb } from './generated-dto.js';
import {
  appFor,
  documentedSchema,
  type OpenApiDocument,
  type RoutedDto,
  type Side,
  validatorsOf,
} from './openapi-app.js';
import { propertyOptions, SLOW_PROPERTY_TIMEOUT_MS } from './settings.js';

const bodySpecs = FIELD_SPECS.filter((spec) => spec.queryOnly !== true);

interface GeneratedDto {
  readonly fields: GeneratedField[];
  readonly side: Side;
  readonly inputs: Record<string, unknown>[];
}

/**
 * A DTO on a side. Every field that needs `{ response }` declares one (decision 5: without it the
 * response schema throws), on every side: the determinism check uses each DTO on the other side too.
 */
const dtoArb: fc.Arbitrary<GeneratedDto> = fc.constantFrom<Side>('request', 'response', 'both').chain((side) =>
  fieldsArb(bodySpecs).chain((generated) => {
    const fields = generated.map((field) => ({ ...field, explicitResponse: true }));
    return fc.record({
      fields: fc.constant(fields),
      side: fc.constant(side),
      inputs: fc.array(inputArb(fields), { minLength: 1, maxLength: 4 }),
    });
  }),
);

/** Strings the server trims or turns into null: the document cannot say so. */
const PADDED_OR_BLANK = /"(\s[^"]*|[^"]*\s|)"/;

function documentable(dto: GeneratedDto, input: Record<string, unknown>): boolean {
  if (dto.fields.some((field) => field.spec.undocumentedInput === true)) return false;
  return !PADDED_OR_BLANK.test(JSON.stringify(input));
}

const config = (version: string) => new DocumentBuilder().setTitle('properties').setOpenAPIVersion(version).build();

function requestProblems(document: OpenApiDocument, path: string, dto: GeneratedDto, cls: AnyClass): string[] {
  const validate = validatorsOf(document)(documentedSchema(document, path, 'request'));
  const problems: string[] = [];
  for (const input of dto.inputs) {
    if (!safeParseDto(cls, input).success || !documentable(dto, input) || validate(input)) continue;
    problems.push(
      `request doc rejects accepted ${JSON.stringify(input)}: ${JSON.stringify(validate.errors?.slice(0, 3))}`,
    );
  }
  return problems;
}

function jsonOf(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

function responseProblems(document: OpenApiDocument, path: string, dto: GeneratedDto, cls: AnyClass): string[] {
  const validate = validatorsOf(document)(documentedSchema(document, path, 'response'));
  const response = schemaOf(cls, 'response');
  const problems: string[] = [];
  for (const input of dto.inputs) {
    const request = safeParseDto(cls, input);
    const sent = request.success ? response.safeParse(request.data) : undefined;
    if (!sent?.success) continue;
    const body = jsonOf(sent.data);
    if (body instanceof Error) problems.push(`the response sends no JSON: ${body.message}`);
    else if (!validate(body))
      problems.push(
        `response doc rejects sent ${JSON.stringify(body)}: ${JSON.stringify(validate.errors?.slice(0, 3))}`,
      );
  }
  return problems;
}

interface BuiltDto extends GeneratedDto {
  readonly cls: AnyClass;
}

function documentProblems(document: OpenApiDocument, prefix: string, dtos: readonly BuiltDto[]): string[] {
  return dtos.flatMap((dto, index) => {
    const path = `${prefix}/d${String(index)}`;
    const { cls } = dto;
    const problems = [
      ...(dto.side === 'response' ? [] : requestProblems(document, path, dto, cls)),
      ...(dto.side === 'request' ? [] : responseProblems(document, path, dto, cls)),
    ];
    return problems.map((problem) => `DTO ${String(index)} (${dto.side}; ${describeFields(dto.fields)}): ${problem}`);
  });
}

const FLIPPED: Readonly<Record<Side, Side>> = { request: 'response', response: 'request', both: 'both' };

/** Problems with the determinism of the document of `app`, or `[]`. */
async function determinismProblems(
  routed: readonly RoutedDto[],
  first: string,
  document: () => OpenApiDocument,
): Promise<string[]> {
  const other = await appFor(routed.map(({ cls, side }) => ({ cls, side: FLIPPED[side] })));
  try {
    createOpenApiDocument(other.app, config('3.1.0'));
  } finally {
    await other.app.close();
  }
  return JSON.stringify(document()) === first ? [] : ['the document changed after another app was documented'];
}

async function checkApp(dtos: readonly GeneratedDto[], version: string): Promise<void> {
  const built = dtos.map((dto) => ({ ...dto, cls: buildDto('PropOa', dto.fields) }));
  const routed = built.map(({ cls, side }) => ({ cls, side }));
  const { app, prefix } = await appFor(routed);
  try {
    const document = () => createOpenApiDocument(app, config(version)) as unknown as OpenApiDocument;
    const first = document();
    const problems = documentProblems(first, prefix, built);
    SwaggerModule.createDocument(app, config(version));
    problems.push(...(await determinismProblems(routed, JSON.stringify(first), document)));
    if (problems.length > 0) throw new Error(`OpenAPI ${version}:\n${problems.join('\n')}`);
  } finally {
    await app.close();
  }
}

describe('OpenAPI document against the runtime', () => {
  it(
    'documents what the server accepts and sends, the same way every time',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(dtoArb, { minLength: 1, maxLength: 3 }),
          fc.constantFrom('3.0.0', '3.1.0'),
          async (dtos, version) => {
            await checkApp(dtos, version);
          },
        ),
        propertyOptions(15, 50),
      );
    },
    SLOW_PROPERTY_TIMEOUT_MS,
  );
});
