import 'reflect-metadata';
import { ApolloDriver, type ApolloDriverConfig } from '@nestjs/apollo';
import { HttpException, type INestApplication, Module } from '@nestjs/common';
import { Args, GraphQLModule, Query, Resolver } from '@nestjs/graphql';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { Dto, Field, Str, z } from '../../src/core/index.js';
import { NestZodModule, type NestZodModuleOptions } from '../../src/nest/index.js';
import { startApp } from './fixtures.js';

// A real `@nestjs/graphql` app (Apollo driver), with `@nestjs/swagger` installed: its explorers read
// `instance.constructor` of every provider, `NestZodModule`'s included.

@Dto('Gql_Echo')
class Gql_EchoInput {
  @Str({ min: 2, max: 10 }) name!: string;
  @Field(z.int().min(1)) n!: number;
}

@Resolver()
class Gql_EchoResolver {
  @Query('echo')
  echo(@Args('input') input: Gql_EchoInput): string {
    return JSON.stringify(input);
  }
}

const typeDefs =
  'input EchoInput { name: String!, n: Int!, extra: String } type Query { echo(input: EchoInput!): String }';

function graphqlApp(options: NestZodModuleOptions = {}) {
  @Module({
    imports: [
      NestZodModule.forRoot(options),
      GraphQLModule.forRoot<ApolloDriverConfig>({ driver: ApolloDriver, typeDefs }),
    ],
    providers: [Gql_EchoResolver],
  })
  class Gql_Root {}
  return Gql_Root;
}

let app: INestApplication | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function start(options?: NestZodModuleOptions): Promise<INestApplication> {
  app = await startApp(graphqlApp(options));
  return app;
}

const echo = (input: string) => ({ query: `{ echo(input: ${input}) }` });

describe('GraphQL (@nestjs/graphql + Apollo, with @nestjs/swagger installed)', () => {
  it('starts, and a resolver argument typed with a @Dto is parsed', async () => {
    const started = await start();
    const response = await request(started.getHttpServer()).post('/graphql').send(echo('{ name: " ab ", n: 2 }'));
    expect(response.body).toEqual({ data: { echo: JSON.stringify({ name: 'ab', n: 2 }) } });
  });

  it('invalid input never reaches the resolver: a GraphQL error with the details', async () => {
    const started = await start();
    const response = await request(started.getHttpServer())
      .post('/graphql')
      .send(echo('{ name: "a", n: 2, extra: "x" }'));
    const body = response.body as { data: unknown; errors: { extensions: { originalError: unknown } }[] };
    expect(body.data).toEqual({ echo: null });
    expect(body.errors).toHaveLength(1);
    expect(body.errors[0]?.extensions.originalError).toEqual({
      error: {
        code: 'VALIDATION_FAILED',
        details: [
          { field: 'name', code: 'TOO_SHORT', params: { min: 2 } },
          { field: 'extra', code: 'UNKNOWN_FIELD' },
        ],
      },
    });
  });

  it('exceptionFactory builds the error of an invalid argument', async () => {
    class GqlProblem extends HttpException {}
    const started = await start({
      exceptionFactory: (details) => new GqlProblem({ problem: details.map((detail) => detail.code) }, 409),
    });
    const response = await request(started.getHttpServer()).post('/graphql').send(echo('{ name: "abc", n: 0 }'));
    const body = response.body as { errors: { extensions: { code: string; originalError: unknown } }[] };
    expect(body.errors).toHaveLength(1);
    expect(body.errors[0]?.extensions.originalError).toEqual({ problem: ['TOO_SMALL'] });
  });
});
