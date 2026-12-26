import { Hono } from 'hono';
import { z } from 'zod';

import { assertOrgRole, requireAuth } from '../../auth/middleware.js';
import type { AppVariables } from '../../context.js';
import { parseBody, requirePrincipal } from '../../http.js';
import { generateNarrative } from './service.js';

const narrativeSchema = z.object({
  facts: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        label: z.string().min(1).max(200),
        value: z.union([z.string().max(500), z.number(), z.boolean()]),
        source: z.string().max(200).optional(),
      }),
    )
    .min(1)
    .max(50),
  instructions: z.array(z.string().max(500)).max(10).optional(),
});

export function aiRoutes(): Hono<{ Variables: AppVariables }> {
  const app = new Hono<{ Variables: AppVariables }>();

  app.post('/orgs/:orgId/ai/narrative', requireAuth, async (c) => {
    assertOrgRole(c, 'analyst');
    const principal = requirePrincipal(c);
    const body = await parseBody(c, narrativeSchema);
    const result = await generateNarrative(c.var.ai, { facts: body.facts, instructions: body.instructions });
    await c.var.repos.audit.append({
      orgId: c.req.param('orgId'),
      actorUserId: principal.userId,
      action: 'ai.narrative.generated',
      entityType: 'ai_runs',
      entityId: null,
    });
    c.var.log.info('ai narrative generated', {
      orgId: c.req.param('orgId'),
      provider: result.provider,
      model: result.model,
      promptTokens: result.usage.promptTokens,
      completionTokens: result.usage.completionTokens,
    });
    return c.json({ result });
  });

  return app;
}
