import { Hono } from 'hono';
import { z } from 'zod';

import { assertOrgRole, requireAuth } from '../../auth/middleware.js';
import type { AppVariables } from '../../context.js';
import { notFound } from '../../errors.js';
import { parseBody, requirePrincipal } from '../../http.js';
import { createReport, getReportBytes } from './service.js';

const createReportSchema = z.object({
  analysisId: z.string().min(1),
  kind: z.enum(['excel', 'pdf']).default('excel'),
});

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export function reportRoutes(): Hono<{ Variables: AppVariables }> {
  const app = new Hono<{ Variables: AppVariables }>();

  app.post('/orgs/:orgId/reports', requireAuth, async (c) => {
    assertOrgRole(c, 'analyst');
    const principal = requirePrincipal(c);
    const body = await parseBody(c, createReportSchema);
    const report = await createReport(c.var.repos, principal.userId, c.req.param('orgId'), body);
    return c.json({ report }, 201);
  });

  app.get('/orgs/:orgId/reports', async (c) => {
    assertOrgRole(c, 'viewer');
    const reports = await c.var.repos.reports.listByOrg(c.req.param('orgId'));
    return c.json({ reports });
  });

  app.get('/orgs/:orgId/reports/:reportId', async (c) => {
    assertOrgRole(c, 'viewer');
    const report = await c.var.repos.reports.get(c.req.param('orgId'), c.req.param('reportId'));
    if (!report) throw notFound('Report');
    return c.json({ report });
  });

  app.get('/orgs/:orgId/reports/:reportId/download', async (c) => {
    assertOrgRole(c, 'viewer');
    const { report, bytes } = await getReportBytes(c.var.repos, c.req.param('orgId'), c.req.param('reportId'));
    return new Response(bytes as unknown as BodyInit, {
      headers: {
        'Content-Type': XLSX_MIME,
        'Content-Disposition': `attachment; filename="glorisk-report-${report.id}.xlsx"`,
        'x-content-type-options': 'nosniff',
        'x-request-id': c.var.requestId,
      },
    });
  });

  return app;
}
