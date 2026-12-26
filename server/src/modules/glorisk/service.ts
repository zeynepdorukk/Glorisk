import type { GlobalRepo } from '../../db/types.js';
import { notFound } from '../../errors.js';

/** Glo Risk read-model over the versioned global datasets. */

export function normalizeIso3(raw: string): string {
  return raw.trim().toUpperCase();
}

export async function getMarketOr404(global: GlobalRepo, iso3: string) {
  const market = await global.getMarket(normalizeIso3(iso3));
  if (!market) throw notFound('Market');
  return market;
}

export async function getOutlookOr404(global: GlobalRepo, iso3: string) {
  const outlook = await global.getOutlook(normalizeIso3(iso3));
  if (!outlook) throw notFound('Outlook data');
  return outlook;
}

export async function getTradeOr404(global: GlobalRepo, iso3: string) {
  const trade = await global.getTrade(normalizeIso3(iso3));
  if (!trade) throw notFound('Trade data');
  return trade;
}
