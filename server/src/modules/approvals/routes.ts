import { Hono } from 'hono';
import { z } from 'zod';

import { assertOrgRole, requireAuth } from '../../auth/middleware.js';
import type { AppVariables } from '../../context.js';
import type { ActionStatus } from '../../db/types.js';
import { notFound, validationError } from '../../errors.js';
import { parseBody, requirePrincipal } from '../../http.js';
import { createAction, decideAction, executeAction, submitAction } from './service.js';

const createActionSchema = z.object({
  kind: z.enum(['reprice', 'pause_listing', 'resume_listing', 'update_listing', 'supplier_note', 'custom']),
  payload: z.record(z.string(), z.unknown()).optional(),
  productId: z.string().nullish(),
  listingId: z.string().nullish(),
});

const decideSchema = z.object({ decision: z.enum(['approved', 'rejected']) });

const ACTION_STATUSES: ActionStatus[] = [
  'draft', 'pending_approval', 'approved', 'rejected', 'executing', 'executed', 'failed', 'cancelled',
];

export function approvalRoutes(): Hono<{ Variables: AppVariables }> {
  const app = new Hono<{ Variables: AppVariables }>();

  app.post('/orgs/:orgId/actions', requireAuth, async (c) => {
    assertOrgRole(c, 'analyst');
    const principal = requirePrincipal(c);
    const body = await parseBody(c, createActionSchema);
    const action = await createAction(c.var.repos, principal.userId, c.req.param('orgId'), body);
    return c.json({ action }, 201);
  });

  app.get('/orgs/:orgId/actions', async (c) => {
    assertOrgRole(c, 'viewer');
    const statusRaw = c.req.query('status');
    if (statusRaw !== undefined && !ACTION_STATUSES.includes(statusRaw as ActionStatus)) {
      throw validationError(`status must be one of ${ACTION_STATUSES.join(', ')}`);
    }
    const actions = await c.var.repos.actions.listByOrg(c.req.param('orgId'), statusRaw as ActionStatus | undefined);
    return c.json({ actions });
  });

  app.get('/orgs/:orgId/actions/:actionId', async (c) => {
    assertOrgRole(c, 'viewer');
    const action = await c.var.repos.actions.get(c.req.param('orgId'), c.req.param('actionId'));
    if (!action) throw notFound('Action');
    return c.json({ action });
  });

  app.post('/orgs/:orgId/actions/:actionId/submit', requireAuth, async (c) => {
    assertOrgRole(c, 'analyst');
    const principal = requirePrincipal(c);
    const action = await submitAction(c.var.repos, principal.userId, c.req.param('orgId'), c.req.param('actionId'));
    return c.json({ action });
  });

  app.post('/orgs/:orgId/actions/:actionId/decide', requireAuth, async (c) => {
    assertOrgRole(c, 'admin');
    const principal = requirePrincipal(c);
    const body = await parseBody(c, decideSchema);
    const action = await decideAction(c.var.repos, principal.userId, c.req.param('orgId'), c.req.param('actionId'), body.decision);
    return c.json({ action });
  });

  app.post('/orgs/:orgId/actions/:actionId/execute', requireAuth, async (c) => {
    assertOrgRole(c, 'admin');
    const principal = requirePrincipal(c);
    const action = await executeAction(c.var.repos, principal.userId, c.req.param('orgId'), c.req.param('actionId'));
    return c.json({ action });
  });

  return app;
}
