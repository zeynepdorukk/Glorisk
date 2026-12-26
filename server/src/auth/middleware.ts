import { createMiddleware } from 'hono/factory';

import type { AppVariables, Principal } from '../context.js';
import { ROLE_RANK, type OrgRole } from '../db/types.js';
import { forbidden, unauthenticated } from '../errors.js';
import { verifySupabaseJwt } from './supabaseJwt.js';

const ORG_ROLES: OrgRole[] = ['owner', 'admin', 'analyst', 'viewer'];

function parseDevPrincipal(headers: Headers): Principal | null {
  const userId = headers.get('x-dev-user-id');
  if (!userId) return null;
  const devRoleRaw = headers.get('x-dev-role');
  const devRole = ORG_ROLES.includes(devRoleRaw as OrgRole) ? (devRoleRaw as OrgRole) : undefined;
  return {
    userId,
    email: headers.get('x-dev-email') ?? undefined,
    devOrgId: headers.get('x-dev-org-id') ?? undefined,
    devRole,
  };
}

/**
 * Resolves the caller principal for every request. A Bearer token is
 * always verified (Supabase JWT) — dev headers are honoured only
 * when the server explicitly enabled them outside production.
 * Leaves `principal` null for anonymous public routes.
 */
export const attachPrincipal = createMiddleware<{ Variables: AppVariables }>(async (c, next) => {
  const config = c.var.config;
  const authorization = c.req.header('authorization');
  if (authorization?.startsWith('Bearer ')) {
    const token = authorization.slice('Bearer '.length).trim();
    const verified = await verifySupabaseJwt(token, config);
    c.set('principal', { userId: verified.userId, email: verified.email });
  } else if (config.allowDevAuth) {
    c.set('principal', parseDevPrincipal(c.req.raw.headers));
  } else {
    c.set('principal', null);
  }
  await next();
});

export const requireAuth = createMiddleware<{ Variables: AppVariables }>(async (c, next) => {
  if (!c.var.principal) throw unauthenticated();
  await next();
});

/**
 * Resolves org membership for routes under /v1/orgs/:orgId/*.
 * Missing org or membership yields 404 (existence is not leaked to
 * non-members); present-but-insufficient role yields 403 via
 * `assertOrgRole` in handlers.
 */
export const attachOrgContext = createMiddleware<{ Variables: AppVariables }>(async (c, next) => {
  const principal = c.var.principal;
  const orgId = c.req.param('orgId');
  c.set('orgRole', null);
  if (!orgId) {
    await next();
    return;
  }
  const org = await c.var.repos.orgs.getOrg(orgId);
  if (!org) {
    c.set('orgRole', null);
    await next();
    return;
  }
  if (!principal) {
    await next();
    return;
  }
  const membership = await c.var.repos.orgs.findMembership(orgId, principal.userId);
  if (membership) {
    c.set('orgRole', membership.role);
  } else if (c.var.config.allowDevAuth && principal.devOrgId === orgId && principal.devRole) {
    c.set('orgRole', principal.devRole);
  }
  await next();
});

/** Throws unless the caller holds at least `minRole` in the route org. */
export function assertOrgRole(c: { var: AppVariables }, minRole: OrgRole): OrgRole {
  const principal = c.var.principal;
  if (!principal) throw unauthenticated();
  const role = c.var.orgRole;
  if (!role) throw forbidden('You are not a member of this organization');
  if (ROLE_RANK[role] < ROLE_RANK[minRole]) {
    throw forbidden(`This action requires the ${minRole} role or above`);
  }
  return role;
}
