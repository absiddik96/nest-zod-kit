import { Module } from '@nestjs/common';
import { NestZodModule } from 'nest-zod-kit/nest';
import { UsersController } from './users.controller.js';

@Module({
  imports: [NestZodModule.forRoot()],
  controllers: [UsersController],
})
export class AppModule {}
