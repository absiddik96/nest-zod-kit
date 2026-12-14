# Getting started

This guide builds a small jobs API: DTOs, a service, a controller with `@Returns`, and the module. The other pages reuse its DTOs. For the smallest runnable app, see the [quick start](../README.md#quick-start) or [`examples/basic-app`](../examples/basic-app).

The examples are ES modules (`"type": "module"`, `"module": "nodenext"`), so relative imports end in `.js`. For CommonJS apps, see [Installation](installation.md#commonjs-apps).

## 1. DTOs

`@Dto(name)` marks a class as a DTO. The name is its OpenAPI component name and must be unique in the app.

```ts
// jobs.dto.ts
import { ArrayOf, DateTime, Default, Dto, Email, Enum, Optional, Str, Url, Uuid } from 'nest-zod-kit/core';

export const JOB_STATUSES = ['applied', 'interview', 'offer', 'rejected'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

@Dto('CreateJobRequest')
export class CreateJobRequest {
  @Str({ min: 1, max: 120 }) company!: string;
  @Str({ min: 1, max: 120 }) title!: string;
  @Email() contactEmail!: string;
  @Optional() @Url() link?: string | null;
  @Default('applied') @Enum(JOB_STATUSES) status!: JobStatus;
  @ArrayOf(Str({ max: 30 }), { max: 20, unique: true }) tags!: string[];
}

@Dto('JobResponse')
export class JobResponse {
  @Uuid() id!: string;
  @Str({ max: 120 }) company!: string;
  @Str({ max: 120 }) title!: string;
  @Enum(JOB_STATUSES) status!: JobStatus;
  @ArrayOf(Str({ max: 30 }), { max: 20 }) tags!: string[];
  @DateTime() createdAt!: string;
}
```

- A field without a presence decorator is required. `@Optional()` allows a missing key, `null` or a blank string, and `@Default(value)` fills one in (see [Presence](presence-and-mapped-dtos.md)).
- `max` is required on `@Str` and `@ArrayOf`: unbounded input is a cheap denial of service.
- `JobResponse` is a response DTO: `@Returns` checks only its shape and strips undeclared keys (see [Responses](responses.md)).

## 2. A service

Nothing here is specific to the package: the service gets validated input and returns whatever it stores.

```ts
// jobs.service.ts
import { randomUUID } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import type { CreateJobRequest } from './jobs.dto.js';

export interface Job extends CreateJobRequest {
  id: string;
  createdAt: Date;
  ownerId: string; // internal: JobResponse does not declare it, so it is never sent
}

@Injectable()
export class JobsService {
  private readonly jobs = new Map<string, Job>();

  create(input: CreateJobRequest): Job {
    const job: Job = { ...input, id: randomUUID(), createdAt: new Date(), ownerId: 'user-1' };
    this.jobs.set(job.id, job);
    return job;
  }

  get(id: string): Job {
    const job = this.jobs.get(id);
    if (!job) throw new NotFoundException();
    return job;
  }

  remove(id: string): void {
    this.jobs.delete(id);
  }
}
```

## 3. A controller

```ts
// jobs.controller.ts
import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { Returns } from 'nest-zod-kit/nest';
import { CreateJobRequest, JobResponse } from './jobs.dto.js';
import { JobsService } from './jobs.service.js';

@Controller('jobs')
export class JobsController {
  constructor(private readonly jobs: JobsService) {}

  @Post()
  @Returns(JobResponse, 201)
  create(@Body() body: CreateJobRequest) {
    // `body` is a plain, validated object: trimmed, defaults applied, no unknown keys.
    return this.jobs.create(body);
  }

  @Get(':id')
  @Returns(JobResponse)
  get(@Param('id') id: string) {
    return this.jobs.get(id); // `ownerId` is stripped; `createdAt` (a Date) is sent as an ISO string
  }

  @Delete(':id')
  @Returns(null) // 204, no body
  remove(@Param('id') id: string) {
    this.jobs.remove(id);
  }
}
```

- `@Body()` typed with a `@Dto` class is validated by the global pipe. Typed with an interface, `object` or `any`, it would stop the app at startup.
- `@Param('id')` (one path param by name) is a string and passes through: add `ParseUUIDPipe` and friends as usual.
- Every route should have `@Returns`: `@Returns(Dto)`, `@Returns([Dto])` for an array, or `@Returns(null)` for no body. A route without it is reported at startup (a warning by default).

## 4. The module

Import `NestZodModule` once, in the root module. It registers the global validation pipe, a global interceptor (it gives each request its scope and applies `exceptionFactory` to errors thrown by handlers) and the error filter, and checks every route while the app is created.

```ts
// app.module.ts
import { Module } from '@nestjs/common';
import { NestZodModule } from 'nest-zod-kit/nest';
import { JobsController } from './jobs.controller.js';
import { JobsService } from './jobs.service.js';

@Module({
  imports: [NestZodModule.forRoot()],
  controllers: [JobsController],
  providers: [JobsService],
})
export class AppModule {}
```

```ts
// main.ts (ESM only: it uses top-level await)
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

const app = await NestFactory.create(AppModule);
await app.listen(3000);
```

## 5. Try it

`POST /jobs` with `{"company":" Acme ","title":"Engineer","contactEmail":" A@B.COM ","tags":["remote"]}` answers `201` (the `id` and `createdAt` differ every time):

```json
{
  "id": "4949c395-67b5-4e96-853e-3da74e534ff5",
  "company": "Acme",
  "title": "Engineer",
  "status": "applied",
  "tags": ["remote"],
  "createdAt": "2026-12-12T05:24:01.512Z"
}
```

`{"company":"  ","title":"x","contactEmail":"nope","tags":[…21 items…],"salary":5}` answers `422`:

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "details": [
      { "field": "company", "code": "REQUIRED" },
      { "field": "contactEmail", "code": "INVALID_EMAIL", "params": { "format": "email" } },
      { "field": "tags", "code": "TOO_MANY", "params": { "max": 20 } },
      { "field": "salary", "code": "UNKNOWN_FIELD" }
    ]
  }
}
```

- A blank `company` is `REQUIRED`, not `TOO_SHORT`: a blank string is never a value.
- Each field reports its first issue. `NestZodModule.forRoot({ errors: 'all' })` reports every one.
- The codes are stable; the wording belongs to the client, or to [server-side messages](errors-and-messages.md#server-side-messages).

## Next

- [Module options](nest-integration.md#module-options): the status, messages, and what to do about routes without a schema or `@Returns`.
- [Decorators](decorators.md) and [nested objects](nested-objects.md).
- [Errors found in services](errors-and-messages.md#errors-found-in-services-fielderror) ("this email is taken").
- [OpenAPI](openapi.md) and [testing](testing.md).
