/**
 * Hostile input over HTTP (a real Nest app, Express, server-side messages on, `errors: 'all'`):
 * JSON bodies, `{ schema }` bodies, query strings and `Accept-Language` headers.
 *
 * Contract: every answer is JSON with a client-error status (never 500, nothing logged as an
 * error); a 422 is `{ error: { code: 'VALIDATION_FAILED', details } }` with well-formed details and
 * messages that echo nothing; what reaches a handler has only declared keys; no prototype changes.
 */
import 'reflect-metadata';
import { Body, Controller, Get, type LoggerService, Post, Query } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import fc from 'fast-check';
import request from 'supertest';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { Dto, Str, z } from '../../src/core/index.js';
import { NestZodModule, Returns } from '../../src/nest/index.js';
import { detailsProblems, outputProblems, polluted, prototypeSnapshot } from './hostile-checks.js';
import { bodyArb, PropSecBody, PropSecQuery, QUERY_KEYS } from './hostile-dtos.js';
import { type Ast, astArb, MARK, nastyString, PROTO_KEYS, toJson } from './hostile-json.js';
import { type HttpClient, listenOnce } from './http-client.js';
import { propertyOptions, SLOW_PROPERTY_TIMEOUT_MS } from './settings.js';

@Dto('PropSecHttpOk')
class PropSecHttpOk {
  @Str({ max: 5 }) ok!: string;
}

const RawSchema: z.ZodType = z.object({
  a: z.string().max(10).optional(),
  r: z.record(z.string(), z.number()).optional(),
  get kids() {
    return z.array(RawSchema).max(3).optional();
  },
});

/** What the last request handed to its handler. */
const received: { value?: unknown } = {};

@Controller('prop-sec')
class PropSecController {
  @Post('body')
  @Returns(PropSecHttpOk, 200)
  body(@Body() body: PropSecBody) {
    received.value = body;
    return { ok: 'y', extra: 'stripped' };
  }

  @Post('schema')
  @Returns(PropSecHttpOk, 200)
  schema(@Body({ schema: RawSchema }) body: unknown) {
    received.value = body;
    return { ok: 'y' };
  }

  @Get('query')
  @Returns(PropSecHttpOk)
  query(@Query() query: PropSecQuery) {
    received.value = query;
    return { ok: 'y' };
  }
}

const loggedErrors: string[] = [];
const logger: LoggerService = {
  log: () => undefined,
  warn: () => undefined,
  error: (message: unknown) => loggedErrors.push(String(message)),
  fatal: (message: unknown) => loggedErrors.push(String(message)),
};

const CLIENT_ERRORS = new Set([400, 413, 415, 422, 431]);
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

let http: HttpClient;
let snapshot = '';

/** Problems of a 422 body, or `[]`. */
function validationBodyProblems(body: unknown): string[] {
  const { error, ...rest } = body as { error?: { code?: unknown; details?: unknown } };
  const problems = Object.keys(rest).length > 0 ? [`top-level keys ${Object.keys(rest).join()}`] : [];
  if (error?.code !== 'VALIDATION_FAILED') problems.push('a 422 without VALIDATION_FAILED');
  const details = Array.isArray(error?.details) ? (error.details as Record<string, unknown>[]) : [];
  for (const { message } of details) {
    if (message !== undefined && (typeof message !== 'string' || message.includes(MARK)))
      problems.push(`message ${JSON.stringify(message)}`);
  }
  problems.push(...detailsProblems(details.map(({ message: _message, ...detail }) => detail)));
  return problems;
}

/** Problems of one answer, or `[]`. `kind` is the object kind the handler receives (see `DECLARED`). */
function answerProblems(response: request.Response, kind: string | undefined): string[] {
  const problems: string[] = [];
  const ok = response.status === 200;
  if (!ok && !CLIENT_ERRORS.has(response.status))
    problems.push(`status ${String(response.status)} ${response.text.slice(0, 300)}`);
  if (LONE_SURROGATE.test(response.text)) problems.push('a raw lone surrogate in the answer');
  if (response.status === 422) problems.push(...validationBodyProblems(response.body));
  if (ok && kind) problems.push(...outputProblems(received.value, kind));
  if (prototypeSnapshot() !== snapshot || polluted()) problems.push('a prototype changed');
  if (loggedErrors.length > 0) problems.push(`logged errors: ${loggedErrors.splice(0).join(' | ').slice(0, 400)}`);
  return problems;
}

function assertAnswer(response: request.Response, kind: string | undefined, label: string): void {
  const problems = answerProblems(response, kind);
  if (problems.length > 0) throw new Error(`${problems.join('\n')}\n  ${label.slice(0, 800)}`);
}

const acceptLanguage = fc.oneof(
  fc.constantFrom(
    'bn',
    'bn-BD,bn;q=0.9,en;q=0.8',
    '*',
    'xx',
    ';q=',
    'en;q=abc',
    ',,,,',
    'bn;q=1e400',
    'bn;q=-1,en;q=0',
  ),
  fc.string({ unit: 'binary-ascii', maxLength: 60 }).map((text) => text.replace(/[^\x20-\x7e]/g, '')),
);

/** Percent-encodes a string; lone surrogates become their CESU-8 bytes (invalid UTF-8), as a hostile client sends them. */
function encode(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const lone = code >= 0xd800 && code <= 0xdfff;
    out += lone
      ? [0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f)]
          .map((byte) => `%${byte.toString(16)}`)
          .join('')
      : encodeURIComponent(char);
  }
  return out;
}

async function postJson(path: string, ast: Ast, language: string): Promise<request.Response> {
  received.value = undefined;
  return http.post(path).set('content-type', 'application/json').set('accept-language', language).send(toJson(ast));
}

describe('hostile input over HTTP', () => {
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [NestZodModule.forRoot({ messages: {}, errors: 'all' })],
      controllers: [PropSecController],
    })
      .setLogger(logger)
      .compile();
    http = await listenOnce(moduleRef.createNestApplication());
    snapshot = prototypeSnapshot();
  });

  afterAll(async () => {
    await http.close();
  });

  it(
    'POST a DTO body',
    async () => {
      await fc.assert(
        fc.asyncProperty(bodyArb(), acceptLanguage, async (ast, language) => {
          assertAnswer(await postJson('/prop-sec/body', ast, language), 'body', toJson(ast));
        }),
        propertyOptions(60, 40),
      );
    },
    SLOW_PROPERTY_TIMEOUT_MS,
  );

  it(
    'POST a { schema } body of recursive raw zod',
    async () => {
      await fc.assert(
        fc.asyncProperty(astArb(['a', 'r', 'kids', ...PROTO_KEYS], 8), acceptLanguage, async (ast, language) => {
          assertAnswer(await postJson('/prop-sec/schema', ast, language), undefined, toJson(ast));
        }),
        propertyOptions(60, 41),
      );
    },
    SLOW_PROPERTY_TIMEOUT_MS,
  );

  it(
    'GET a query DTO with hostile query strings',
    async () => {
      const key = fc.oneof(
        fc.constantFrom(...QUERY_KEYS, ...PROTO_KEYS),
        fc
          .tuple(
            fc.constantFrom(...QUERY_KEYS, '__proto__', 'a'),
            fc.constantFrom('[__proto__]', '[0]', '[]', '[length]', '[toString]'),
          )
          .map(([name, suffix]) => name + suffix),
        nastyString,
      );
      const value = fc.oneof(
        fc.constantFrom('1', '0', '-1', 'true', 'a,b,c', '1|2|3', '', ' ', 'Asia/Dhaka', '10001', `${MARK}1`),
        nastyString,
      );
      const query = fc
        .array(fc.tuple(key, value), { maxLength: 12 })
        .map((pairs) => pairs.map(([name, item]) => `${encode(name)}=${encode(item)}`).join('&'));
      await fc.assert(
        fc.asyncProperty(query, acceptLanguage, async (text, language) => {
          received.value = undefined;
          const response = await http.get(`/prop-sec/query?${text}`).set('accept-language', language);
          assertAnswer(response, 'query', `?${text}`);
        }),
        propertyOptions(60, 42),
      );
    },
    SLOW_PROPERTY_TIMEOUT_MS,
  );
  it(
    'a non-numeric length on a field, as JSON or urlencoded',
    async () => {
      const cases = fc.constantFrom(
        ['/prop-sec/body', 'application/json', '{"name":{"length":{"toString":null}}}'],
        ['/prop-sec/body', 'application/json', '{"name":"x","tags":{"length":{"toString":null}}}'],
        ['/prop-sec/schema', 'application/json', '{"a":{"length":{"toString":null}}}'],
        ['/prop-sec/body', 'application/x-www-form-urlencoded', 'name[length][toString]='],
        [
          '/prop-sec/body',
          'application/x-www-form-urlencoded',
          'name=x&tags[length][valueOf]=&tags[length][toString]=',
        ],
      );
      await fc.assert(
        fc.asyncProperty(cases, async ([path, type, text]) => {
          received.value = undefined;
          const response = await http.post(path).set('content-type', type).send(text);
          assertAnswer(response, undefined, `${type} ${text}`);
        }),
        propertyOptions(20, 43),
      );
    },
    SLOW_PROPERTY_TIMEOUT_MS,
  );
});
