/**
 * Profit AI business logic. All arithmetic delegates to the shared
 * deterministic engines in src/lib (profitModel, marketAnalysis);
 * this module adds the market-data join (income assessment from IMF
 * WEO values) and orchestrates a full market-analysis result.
 */

import { incomeAdjustment, incomeAssessment, priceScenarios } from '../../../../src/lib/marketAnalysis.js';
import { computeProfit, normalizeInputs, type ProfitInputs } from '../../../../src/lib/profitModel.js';
import type { GlobalRepo } from '../../db/types.js';
import { notFound } from '../../errors.js';

export type Segment = 'value' | 'mainstream' | 'premium';

export function calculate(inputs: Record<string, unknown>) {
  return computeProfit(inputs);
}

export function pricing(inputs: Record<string, unknown>, ratioToWorld: number | null, segment: Segment) {
  return priceScenarios(inputs, { ratioToWorld, segment });
}

export interface MarketAnalysisResult {
  market: { iso3: string; name: string; region: string | null; incomeLevel: string | null; score: number | null; band: string | null; grade: string | null };
  income: {
    gdpPerCapitaPpp: number | null;
    regionalMedianGdpPerCapitaPpp: number | null;
    worldMedianGdpPerCapitaPpp: number | null;
    ratioToWorld: number | null;
    tier: 'low' | 'middle' | 'high' | null;
    incomeAdjustment: number;
  };
  populationSharePct: number | null;
  pricing: ReturnType<typeof priceScenarios>;
  result: ReturnType<typeof computeProfit>;
}

export async function analyzeMarket(
  global: GlobalRepo,
  input: { targetIso3: string; inputs: Record<string, unknown>; segment: Segment },
): Promise<MarketAnalysisResult> {
  const market = await global.getMarket(input.targetIso3.toUpperCase());
  if (!market) throw notFound('Market');

  const gdpPerCapitaValues = await global.latestOutlookValues('gdpPerCapitaPpp');
  const populationValues = await global.latestOutlookValues('population');
  const markets = await global.listMarkets({});
  const regionMarkets = market.region ? markets.filter((m) => m.region === market.region) : [];
  const regionalValues = regionMarkets.map((m) => gdpPerCapitaValues.get(m.iso3) ?? null);
  const worldValues = markets.map((m) => gdpPerCapitaValues.get(m.iso3) ?? null);
  const income = incomeAssessment(gdpPerCapitaValues.get(market.iso3) ?? null, regionalValues, worldValues);

  const regionalPopulation = regionMarkets.reduce((sum, m) => sum + (populationValues.get(m.iso3) ?? 0), 0);
  const targetPopulation = populationValues.get(market.iso3) ?? null;
  const populationSharePct =
    targetPopulation !== null && regionalPopulation > 0
      ? Math.round((targetPopulation / regionalPopulation) * 1000) / 10
      : null;

  const normalized: ProfitInputs = normalizeInputs(input.inputs);
  return {
    market: {
      iso3: market.iso3,
      name: market.name,
      region: market.region,
      incomeLevel: market.incomeLevel,
      score: market.score,
      band: market.band,
      grade: market.grade,
    },
    income: {
      gdpPerCapitaPpp: gdpPerCapitaValues.get(market.iso3) ?? null,
      regionalMedianGdpPerCapitaPpp: income.regionalMedian,
      worldMedianGdpPerCapitaPpp: income.worldMedian,
      ratioToWorld: income.ratioToWorld,
      tier: income.tier,
      incomeAdjustment: incomeAdjustment(income.ratioToWorld),
    },
    populationSharePct,
    pricing: priceScenarios(normalized as unknown as Record<string, unknown>, {
      ratioToWorld: income.ratioToWorld,
      segment: input.segment,
    }),
    result: computeProfit(normalized as unknown as Record<string, unknown>),
  };
}
