import { Hono } from 'hono';
import { z } from 'zod';

import { assertOrgRole, requireAuth } from '../../auth/middleware.js';
import type { AppVariables } from '../../context.js';
import { parseBody, requirePrincipal } from '../../http.js';
import { DATASETS, type DatasetKind } from './datasets.js';
import { confirmImport, previewImport } from './service.js';

const datasetSchema = z.enum(['products', 'variants', 'costs', 'inventory', 'sales']);
const mappingSchema = z.record(z.string(), z.string().nullable()).optional();

const previewSchema = z.object({
  dataset: datasetSchema,
  csvText: z.string().min(1).max(2_000_000),
  mapping: mappingSchema,
});

const confirmSchema = z.object({
  dataset: datasetSchema,
  csvText: z.string().min(1).max(2_000_000),
  mapping: mappingSchema,
  previewId: z.string().min(1),
  mode: z.enum(['strict', 'partial']).default('strict'),
});

export function ingestionRoutes(): Hono<{ Variables: AppVariables }> {
  const app = new Hono<{ Variables: AppVariables }>();

  app.get('/orgs/:orgId/imports/datasets', async (c) => {
    assertOrgRole(c, 'viewer');
    return c.json({ datasets: DATASETS });
  });

  app.post('/orgs/:orgId/imports/preview', requireAuth, async (c) => {
    assertOrgRole(c, 'analyst');
    const body = await parseBody(c, previewSchema);
    const preview = await previewImport(c.var.repos, c.req.param('orgId'), body.dataset as DatasetKind, body.csvText, body.mapping);
    return c.json({ preview });
  });

  app.post('/orgs/:orgId/imports/confirm', requireAuth, async (c) => {
    assertOrgRole(c, 'analyst');
    const principal = requirePrincipal(c);
    const body = await parseBody(c, confirmSchema);
    const result = await confirmImport(
      c.var.repos,
      principal.userId,
      c.req.param('orgId'),
      body.dataset as DatasetKind,
      body.csvText,
      body.mapping,
      body.previewId,
      body.mode,
    );
    return c.json({ result });
  });

  return app;
}
