import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

const DEFAULT_PORT = 3000;

const app = await NestFactory.create(AppModule, { logger: ['error', 'warn'] });
app.enableShutdownHooks();
await app.listen(Number(process.env['PORT'] ?? DEFAULT_PORT), '127.0.0.1');
// scripts/smoke.mjs reads this line to find the port (it starts the app with PORT=0).
console.log(`Listening on ${await app.getUrl()}`);
