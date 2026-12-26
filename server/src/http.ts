import type { Context } from 'hono';
import type { z } from 'zod';

import type { AppVariables, Principal } from './context.js';
import { toValidationError, unauthenticated, validationError } from './errors.js';

type Ctx = Context<{ Variables: AppVariables }>;

/** Parses and validates a JSON request body against a Zod schema. */
export async function parseBody<T>(c: Ctx, schema: z.ZodType<T>): Promise<T> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw validationError('Request body must be valid JSON');
  }
  const result = schema.safeParse(body);
  if (!result.success) throw toValidationError(result.error);
  return result.data;
}

export function requirePrincipal(c: Ctx): Principal {
  const principal = c.get('principal');
  if (!principal) throw unauthenticated();
  return principal;
}
