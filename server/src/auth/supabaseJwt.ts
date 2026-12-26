import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';

import type { ServerConfig } from '../config.js';
import { unauthenticated } from '../errors.js';

export interface VerifiedToken {
  userId: string;
  email?: string;
}

const jwksByUrl = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function jwksFor(supabaseUrl: string) {
  let cached = jwksByUrl.get(supabaseUrl);
  if (!cached) {
    cached = createRemoteJWKSet(new URL(`${supabaseUrl}/auth/v1/.well-known/jwks.json`));
    jwksByUrl.set(supabaseUrl, cached);
  }
  return cached;
}

async function verifyHs256(token: string, secret: string): Promise<JWTPayload> {
  const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
    algorithms: ['HS256'],
    audience: 'authenticated',
  });
  return payload;
}

async function verifyJwks(token: string, supabaseUrl: string): Promise<JWTPayload> {
  const { payload } = await jwtVerify(token, jwksFor(supabaseUrl), {
    issuer: `${supabaseUrl}/auth/v1`,
    audience: 'authenticated',
    algorithms: ['ES256'],
  });
  return payload;
}

/**
 * Verifies a Supabase Auth access token. Prefers the project's JWKS
 * (current asymmetric signing keys); falls back to the legacy HS256
 * shared secret when configured. Throws a uniform 401 on any failure
 * so token probing reveals nothing about which check failed.
 */
export async function verifySupabaseJwt(token: string, config: ServerConfig): Promise<VerifiedToken> {
  const errors: unknown[] = [];
  if (config.supabaseUrl) {
    try {
      const payload = await verifyJwks(token, config.supabaseUrl);
      if (payload.sub) return { userId: payload.sub, email: typeof payload.email === 'string' ? payload.email : undefined };
    } catch (error) {
      errors.push(error);
    }
  }
  if (config.supabaseJwtSecret) {
    try {
      const payload = await verifyHs256(token, config.supabaseJwtSecret);
      if (payload.sub) return { userId: payload.sub, email: typeof payload.email === 'string' ? payload.email : undefined };
    } catch (error) {
      errors.push(error);
    }
  }
  if (!config.supabaseUrl && !config.supabaseJwtSecret) {
    throw unauthenticated('Token verification is not configured on this deployment');
  }
  throw unauthenticated('Invalid or expired token');
}
