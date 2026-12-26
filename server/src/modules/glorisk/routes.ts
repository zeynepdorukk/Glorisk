import { Hono } from 'hono';
import { z } from 'zod';

import type { AppVariables } from '../../context.js';
import { validationError } from '../../errors.js';
import { getMarketOr404, getOutlookOr404, getTradeOr404, normalizeIso3 } from './service.js';

const iso3Param = z.string().regex(/^[A-Za-z]{3}$/, 'country code must be ISO3');

function parseIso3(raw: string): string {
  const parsed = iso3Param.safeParse(raw);
  if (!parsed.success) throw validationError('country code must be ISO3');
  return normalizeIso3(parsed.data);
}

/** Public read-only Glo Risk endpoints (same data as the explorer). */
export function gloriskRoutes(): Hono<{ Variables: AppVariables }> {
  const app = new Hono<{ Variables: AppVariables }>();

  app.get('/markets', async (c) => {
    const region = c.req.query('region') || undefined;
    const query = c.req.query('q') || undefined;
    const markets = await c.var.repos.global.listMarkets({ region, query });
    return c.json({ markets, count: markets.length });
  });

  app.get('/markets/:iso3', async (c) => {
    const market = await getMarketOr404(c.var.repos.global, parseIso3(c.req.param('iso3')));
    return c.json({ market });
  });

  app.get('/markets/:iso3/outlook', async (c) => {
    const outlook = await getOutlookOr404(c.var.repos.global, parseIso3(c.req.param('iso3')));
    return c.json({ outlook });
  });

  app.get('/markets/:iso3/trade', async (c) => {
    const trade = await getTradeOr404(c.var.repos.global, parseIso3(c.req.param('iso3')));
    return c.json({ trade });
  });

  app.get('/datasets', async (c) => {
    const versions = await c.var.repos.global.listDatasetVersions();
    return c.json({ datasets: versions });
  });

  app.get('/tariffs', async (c) => {
    const regimeRaw = c.req.query('regime') ?? 'hts';
    if (regimeRaw !== 'hts' && regimeRaw !== 'eu') {
      throw validationError("regime must be 'hts' or 'eu'");
    }
    const query = c.req.query('q') ?? '';
    const limitRaw = Number(c.req.query('limit') ?? '20');
    const limit = Number.isFinite(limitRaw) ? Math.min(50, Math.max(1, Math.floor(limitRaw))) : 20;
    const tariffs = await c.var.repos.global.searchTariffs({ regime: regimeRaw, query, limit });
    return c.json({ regime: regimeRaw, tariffs });
  });

  return app;
}
