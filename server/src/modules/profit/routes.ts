import { Hono } from 'hono';
import { z } from 'zod';

import { assertOrgRole, requireAuth } from '../../auth/middleware.js';
import type { AppVariables } from '../../context.js';
import { notFound } from '../../errors.js';
import { parseBody, requirePrincipal } from '../../http.js';
import { analyzeMarket, calculate, pricing, type Segment } from './service.js';

const segmentSchema = z.enum(['value', 'mainstream', 'premium']);

const profitInputsSchema = z.object({
  productCost: z.number().min(0),
  salePrice: z.number().min(0).optional(),
  annualUnits: z.number().int().min(0),
  unitLogistics: z.number().min(0).optional(),
  annualOperating: z.number().min(0).optional(),
  tariff: z.number().min(0).max(1).optional(),
  investment: z.number().min(0).optional(),
});

const calculateSchema = z.object({ inputs: profitInputsSchema });

const pricingSchema = z.object({
  inputs: profitInputsSchema,
  segment: segmentSchema.default('mainstream'),
  ratioToWorld: z.number().positive().optional(),
});

const analyzeSchema = z.object({
  targetIso3: z.string().regex(/^[A-Za-z]{3}$/),
  segment: segmentSchema.default('mainstream'),
  inputs: profitInputsSchema,
});

const createAnalysisSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  marketIso3: z.string().regex(/^[A-Za-z]{3}$/).optional(),
  productId: z.string().optional(),
  segment: segmentSchema.default('mainstream'),
  inputs: profitInputsSchema,
});

const updateStatusSchema = z.object({
  status: z.enum(['draft', 'finalized', 'archived']),
});

export function profitRoutes(): Hono<{ Variables: AppVariables }> {
  const app = new Hono<{ Variables: AppVariables }>();

  // Public calculators: same deterministic engines as the explorer.
  app.post('/profit/calculate', async (c) => {
    const body = await parseBody(c, calculateSchema);
    return c.json({ result: calculate(body.inputs) });
  });

  app.post('/profit/pricing-scenarios', async (c) => {
    const body = await parseBody(c, pricingSchema);
    const pricingResult = pricing(body.inputs, body.ratioToWorld ?? null, body.segment as Segment);
    return c.json({ pricing: pricingResult });
  });

  app.post('/profit/market-analysis', async (c) => {
    const body = await parseBody(c, analyzeSchema);
    const analysis = await analyzeMarket(c.var.repos.global, {
      targetIso3: body.targetIso3,
      inputs: body.inputs,
      segment: body.segment as Segment,
    });
    return c.json({ analysis });
  });

  // Org-scoped saved analyses.
  app.post('/orgs/:orgId/analyses', requireAuth, async (c) => {
    assertOrgRole(c, 'analyst');
    const principal = requirePrincipal(c);
    const body = await parseBody(c, createAnalysisSchema);
    const repos = c.var.repos;
    const orgId = c.req.param('orgId');
    let resultPayload: unknown;
    let marketIso3: string | null = body.marketIso3?.toUpperCase() ?? null;
    if (body.marketIso3) {
      resultPayload = await analyzeMarket(repos.global, {
        targetIso3: body.marketIso3,
        inputs: body.inputs,
        segment: body.segment as Segment,
      });
    } else {
      resultPayload = { result: calculate(body.inputs) };
    }
    if (body.productId) {
      const product = await repos.catalog.getProduct(orgId, body.productId);
      if (!product) throw notFound('Product');
    }
    const marketName = marketIso3 ?? 'No market';
    const analysis = await repos.analyses.create({
      orgId,
      createdBy: principal.userId,
      title: body.title ?? `${marketName} market analysis`,
      status: 'draft',
      marketIso3,
      productId: body.productId ?? null,
      inputPayload: body as unknown as Record<string, unknown>,
      resultPayload: resultPayload as Record<string, unknown>,
      currency: 'USD',
    });
    await repos.audit.append({
      orgId,
      actorUserId: principal.userId,
      action: 'analysis.created',
      entityType: 'analyses',
      entityId: analysis.id,
    });
    return c.json({ analysis }, 201);
  });

  app.get('/orgs/:orgId/analyses', async (c) => {
    assertOrgRole(c, 'viewer');
    const analyses = await c.var.repos.analyses.listByOrg(c.req.param('orgId'));
    return c.json({ analyses });
  });

  app.get('/orgs/:orgId/analyses/:analysisId', async (c) => {
    assertOrgRole(c, 'viewer');
    const analysis = await c.var.repos.analyses.get(c.req.param('orgId'), c.req.param('analysisId'));
    if (!analysis) throw notFound('Analysis');
    return c.json({ analysis });
  });

  app.patch('/orgs/:orgId/analyses/:analysisId/status', requireAuth, async (c) => {
    assertOrgRole(c, 'analyst');
    const body = await parseBody(c, updateStatusSchema);
    const analysis = await c.var.repos.analyses.updateStatus(
      c.req.param('orgId'),
      c.req.param('analysisId'),
      body.status,
    );
    if (!analysis) throw notFound('Analysis');
    return c.json({ analysis });
  });

  return app;
}
