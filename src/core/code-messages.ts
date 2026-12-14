import { isProduction } from './dto-names.js';
import { store } from './metadata-store.js';
import type { LocalizedMessage } from './types.js';

/**
 * Registers the message of a custom code given through `{ error, message }`. A code has one
 * message app-wide, so a different message for a known code is an error in production. Outside
 * production it replaces the earlier one with a warning: a hot reload runs the decorators again,
 * with the edited text.
 */
export function registerCodeMessage(code: string, message: LocalizedMessage): void {
  const known = store.codeMessages.get(code);
  if (known && JSON.stringify(known) !== JSON.stringify(message)) {
    if (isProduction()) throw new Error(`nest-zod-kit: code '${code}' was given two different messages.`);
    console.warn(
      `nest-zod-kit: code '${code}' was given another message (hot reload?); the new one is used. In production two different messages for one code are an error.`,
    );
  }
  store.codeMessages.set(code, message);
}

/** Messages registered by decorators, keyed by code. */
export function decoratorMessages(): ReadonlyMap<string, LocalizedMessage> {
  return store.codeMessages;
}
