// `skipLibCheck: false`: the published .d.ts files must type-check on their own.
import * as core from 'nest-zod-kit/core';
import * as nest from 'nest-zod-kit/nest';
import * as testing from 'nest-zod-kit/testing';

export const entries = [core, nest, testing];
