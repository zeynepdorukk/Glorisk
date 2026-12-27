import { Hono } from 'hono';
import { z } from 'zod';

import { assertOrgRole, requireAuth } from '../../auth/middleware.js';
import type { AppVariables } from '../../context.js';
import { notFound } from '../../errors.js';
import { parseBody, requirePrincipal } from '../../http.js';
import {
  acceptInvitation,
  addMember,
  createInvitation,
  createOrganization,
  removeMember,
  revokeInvitation,
  toPublicInvitation,
  updateMemberRole,
} from './service.js';

const roleSchema = z.enum(['owner', 'admin', 'analyst', 'viewer']);
const createOrgSchema = z.object({ name: z.string().trim().min(2).max(120) });
const addMemberSchema = z.object({ userId: z.string().min(1), role: roleSchema });
const updateRoleSchema = z.object({ role: roleSchema });
const inviteSchema = z.object({ email: z.string().email(), role: roleSchema });
const acceptInviteSchema = z.object({ token: z.string().min(10) });

export function identityRoutes(): Hono<{ Variables: AppVariables }> {
  const app = new Hono<{ Variables: AppVariables }>();

  app.get('/me', requireAuth, async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.var.repos;
    const memberships = await repos.orgs.listMembershipsForUser(principal.userId);
    const views = await Promise.all(
      memberships.map(async (m) => {
        const org = await repos.orgs.getOrg(m.orgId);
        return { orgId: m.orgId, orgName: org?.name ?? null, slug: org?.slug ?? null, role: m.role };
      }),
    );
    if (views.length === 0 && principal.devOrgId && principal.devRole) {
      const org = await repos.orgs.getOrg(principal.devOrgId);
      if (org) views.push({ orgId: org.id, orgName: org.name, slug: org.slug, role: principal.devRole });
    }
    return c.json({ user: { id: principal.userId, email: principal.email ?? null }, memberships: views });
  });

  app.post('/orgs', requireAuth, async (c) => {
    const principal = requirePrincipal(c);
    const body = await parseBody(c, createOrgSchema);
    const org = await createOrganization(c.var.repos, principal.userId, body.name);
    return c.json({ org }, 201);
  });

  app.post('/invitations/accept', requireAuth, async (c) => {
    const principal = requirePrincipal(c);
    const body = await parseBody(c, acceptInviteSchema);
    const accepted = await acceptInvitation(c.var.repos, principal, body.token);
    return c.json({ membership: accepted.membership, invitation: toPublicInvitation(accepted.invitation) });
  });

  app.post('/orgs/:orgId/invitations', requireAuth, async (c) => {
    const actorRole = assertOrgRole(c, 'admin');
    const principal = requirePrincipal(c);
    const body = await parseBody(c, inviteSchema);
    const result = await createInvitation(c.var.repos, principal.userId, actorRole, c.req.param('orgId'), body);
    return c.json({ invitation: result.invitation, token: result.token }, 201);
  });

  app.get('/orgs/:orgId/invitations', async (c) => {
    assertOrgRole(c, 'admin');
    const invitations = await c.var.repos.invitations.listByOrg(c.req.param('orgId'));
    return c.json({ invitations: invitations.map(toPublicInvitation) });
  });

  app.delete('/orgs/:orgId/invitations/:invitationId', requireAuth, async (c) => {
    assertOrgRole(c, 'admin');
    const principal = requirePrincipal(c);
    await revokeInvitation(c.var.repos, principal.userId, c.req.param('orgId'), c.req.param('invitationId'));
    return c.body(null, 204);
  });

  app.get('/orgs/:orgId', async (c) => {
    assertOrgRole(c, 'viewer');
    const org = await c.var.repos.orgs.getOrg(c.req.param('orgId'));
    if (!org) throw notFound('Organization');
    return c.json({ org });
  });

  app.get('/orgs/:orgId/members', async (c) => {
    assertOrgRole(c, 'viewer');
    const members = await c.var.repos.orgs.listMembers(c.req.param('orgId'));
    return c.json({ members });
  });

  app.post('/orgs/:orgId/members', async (c) => {
    const actorRole = assertOrgRole(c, 'admin');
    const principal = requirePrincipal(c);
    const body = await parseBody(c, addMemberSchema);
    const membership = await addMember(c.var.repos, principal.userId, actorRole, c.req.param('orgId'), body);
    return c.json({ membership }, 201);
  });

  app.patch('/orgs/:orgId/members/:userId', async (c) => {
    const actorRole = assertOrgRole(c, 'admin');
    const principal = requirePrincipal(c);
    const body = await parseBody(c, updateRoleSchema);
    const membership = await updateMemberRole(
      c.var.repos,
      principal.userId,
      actorRole,
      c.req.param('orgId'),
      c.req.param('userId'),
      body.role,
    );
    return c.json({ membership });
  });

  app.delete('/orgs/:orgId/members/:userId', async (c) => {
    const principal = requirePrincipal(c);
    const userId = c.req.param('userId');
    // Org admins manage members; anyone may leave (remove themselves).
    const actorRole = assertOrgRole(c, principal.userId === userId ? 'viewer' : 'admin');
    await removeMember(c.var.repos, principal.userId, actorRole, c.req.param('orgId'), userId);
    return c.body(null, 204);
  });

  return app;
}
