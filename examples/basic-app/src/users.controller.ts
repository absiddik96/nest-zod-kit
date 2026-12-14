import { Body, Controller, Post } from '@nestjs/common';
import { Returns } from 'nest-zod-kit/nest';
import { CreateUserRequest, UserResponse } from './users.dto.js';

@Controller('users')
export class UsersController {
  private nextId = 1;

  @Post()
  @Returns(UserResponse, 201)
  create(@Body() body: CreateUserRequest) {
    // `passwordHash` is not declared on UserResponse, so @Returns strips it from the response.
    return { id: this.nextId++, ...body, passwordHash: 'never-sent' };
  }
}
