import { Dto, Email, Int, Str } from 'nest-zod-kit/core';

@Dto('CreateUserRequest')
export class CreateUserRequest {
  @Str({ min: 1, max: 80 }) name!: string;
  @Email() email!: string;
}

@Dto('UserResponse')
export class UserResponse {
  @Int({ min: 1 }) id!: number;
  @Str({ max: 80 }) name!: string;
  @Email() email!: string;
}
