import { describe, expect, it } from 'vitest';

import { incomeAdjustment, incomeAssessment, median, priceScenarios } from './marketAnalysis.js';

describe('median', () => {
  it('handles odd, even and empty samples', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
    expect(median([Number.NaN, 5])).toBe(5);
  });
});

describe('incomeAssessment', () => {
  it('tiers by ratio to the world median', () => {
    expect(incomeAssessment(10000, [8000, 10000, 12000], [5000, 10000, 20000]).tier).toBe('middle');
    expect(incomeAssessment(3000, [3000], [5000, 10000, 20000]).tier).toBe('low');
    expect(incomeAssessment(30000, [30000], [5000, 10000, 20000]).tier).toBe('high');
  });

  it('reports medians and nulls for missing income', () => {
    const result = incomeAssessment(null, [1, 2, 3], [10, 20, 30]);
    expect(result.regionalMedian).toBe(2);
    expect(result.worldMedian).toBe(20);
    expect(result.tier).toBeNull();
  });
});

describe('incomeAdjustment', () => {
  it('damps extremes into the stated band', () => {
    expect(incomeAdjustment(null)).toBe(1);
    expect(incomeAdjustment(1)).toBe(1);
    expect(incomeAdjustment(4)).toBe(1.3);
    expect(incomeAdjustment(0.09)).toBe(0.8);
  });
});

describe('priceScenarios', () => {
  const inputs = {
    productCost: 15,
    salePrice: 45,
    annualUnits: 10000,
    unitLogistics: 3,
    annualOperating: 60000,
    tariff: 0.15,
    investment: 0,
  };

  it('anchors every tier above the zero-profit floor', () => {
    const { costFloor, scenarios } = priceScenarios(inputs, { ratioToWorld: 1, segment: 'mainstream' });
    // Landed unit cost 15*1.15+3 = 20.25, plus 60000/10000 = 6 -> 26.25.
    expect(costFloor).toBeCloseTo(26.25);
    for (const scenario of scenarios) {
      expect(scenario.price).toBeGreaterThan(costFloor);
      expect(scenario.margin).toBeGreaterThan(0);
    }
    expect(scenarios.find((s) => s.id === 'premium').price)
      .toBeGreaterThan(scenarios.find((s) => s.id === 'mainstream').price);
    expect(scenarios.filter((s) => s.recommended)).toHaveLength(1);
    expect(scenarios.find((s) => s.recommended).id).toBe('mainstream');
  });

  it('flags and floors prices a poor market would push under cost', () => {
    const { costFloor, scenarios } = priceScenarios(inputs, { ratioToWorld: 0.01, segment: 'value' });
    const value = scenarios.find((s) => s.id === 'value');
    expect(value.floored).toBe(true);
    expect(value.price).toBeGreaterThanOrEqual(costFloor * 1.02 - 1e-9);
    expect(value.margin).toBeGreaterThan(0);
  });
});
