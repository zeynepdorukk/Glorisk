/**
 * Market-analysis arithmetic: income positioning and price scenarios.
 *
 * Everything here is derived from data the project already publishes —
 * IMF WEO income levels per country, regional peers from the risk
 * dataset, and the shared unit-economics model. The income adjustment
 * is an explicit rule (documented inline), never a researched price:
 * a suggested price is a starting point for the user's own pricing
 * decision, floored at the level that covers landed cost plus
 * operating expenses at the planned volume.
 */

import { computeProfit, normalizeInputs } from './profitModel.js';

/** Median of a numeric sample; null when empty. */
export function median(values) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * Where a market's income level sits against its region and the world.
 * Tier thresholds are stated on the ratio to the world median so the
 * label can be recomputed by hand from the printed figures.
 */
export function incomeAssessment(targetGdpPerCapita, regionalValues, worldValues) {
  const regionalMedian = median(regionalValues);
  const worldMedian = median(worldValues);
  if (targetGdpPerCapita === null || targetGdpPerCapita === undefined || !Number.isFinite(targetGdpPerCapita)) {
    return { regionalMedian, worldMedian, ratioToWorld: null, tier: null };
  }
  const ratioToWorld = worldMedian ? targetGdpPerCapita / worldMedian : null;
  const tier = ratioToWorld === null ? null : ratioToWorld < 0.6 ? 'low' : ratioToWorld > 1.4 ? 'high' : 'middle';
  return { regionalMedian, worldMedian, ratioToWorld, tier };
}

/**
 * Multiplicative income adjustment for a suggested price. Square-root
 * damping keeps rich/poor extremes from moving the price one-for-one
 * with GDP per capita; the band [0.8, 1.3] is the stated rule.
 */
export function incomeAdjustment(ratioToWorld) {
  if (ratioToWorld === null || ratioToWorld === undefined || !Number.isFinite(ratioToWorld) || ratioToWorld <= 0) return 1;
  return clamp(Math.sqrt(ratioToWorld), 0.8, 1.3);
}

/** Positioning multipliers applied on top of the mainstream suggestion. */
export const POSITIONING = {
  value: 0.9,
  mainstream: 1,
  premium: 1.2,
};

/** Gross margin on price each tier is anchored to at the cost floor. */
const TIER_MARGIN = { value: 0.1, mainstream: 0.2, premium: 0.35 };

/**
 * Three price scenarios for one product/market pair.
 *
 * Anchor: the zero-profit price at the planned volume — landed unit
 * cost plus operating expenses spread over the units. Each tier adds
 * its margin on top of that floor (cost-plus pricing), then the
 * income adjustment and positioning multiplier are applied. If the
 * adjustment would push a price under the floor, the price is floored
 * and flagged rather than silently assuming a loss.
 */
export function priceScenarios(rawInputs, { ratioToWorld = null, segment = 'mainstream' } = {}) {
  const inputs = normalizeInputs(rawInputs);
  const anchor = computeProfit(inputs);
  const annualUnits = Math.max(1, inputs.annualUnits);
  const costFloor = anchor.entryUnitCost + inputs.annualOperating / annualUnits;
  const adjustment = incomeAdjustment(ratioToWorld);

  const scenarios = Object.keys(POSITIONING).map((id) => {
    const unfloored = (costFloor / (1 - TIER_MARGIN[id])) * POSITIONING[id] * adjustment;
    const floored = unfloored < costFloor * 1.02;
    const price = floored ? costFloor * 1.02 : unfloored;
    const result = computeProfit({ ...inputs, salePrice: price });
    return {
      id,
      price,
      floored,
      recommended: id === segment,
      unitProfit: result.unitProfit,
      margin: result.margin,
      pretaxProfit: result.pretaxProfit,
      breakEvenUnits: result.breakEvenUnits,
    };
  });

  return { costFloor, adjustment, scenarios };
}
