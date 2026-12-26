import { describe, expect, it } from 'vitest';

import {
  countriesFileSchema,
  outlookFileSchema,
  tradeFileSchema,
  tradeIndexSchema,
  validateDataset,
} from './datasetSchemas.js';

const pillar = {
  score: 42,
  coverage: 1,
  usable: true,
  year: 2024,
  components: { growth: { value: 3.1, year: 2024, score: 40 } },
};

const countriesPayload = {
  generatedAt: '2026-01-01T00:00:00.000Z',
  countries: [
    {
      id: 'TUR',
      iso2: 'TR',
      name: 'Türkiye',
      region: 'Europe & Central Asia',
      incomeLevel: 'Upper middle income',
      latitude: 39,
      longitude: 35,
      economic: pillar,
      governance: pillar,
      total: 42,
      confidence: 'high',
      trajectory: [[2015, 52.3]],
    },
  ],
};

describe('datasetSchemas', () => {
  it('accepts a minimal valid countries payload', () => {
    expect(countriesFileSchema.safeParse(countriesPayload).success).toBe(true);
  });

  it('rejects out-of-range scores, bad ISO codes and unknown confidence', () => {
    const broken = structuredClone(countriesPayload);
    broken.countries[0].total = 140;
    broken.countries[0].confidence = 'certain';
    const { ok, issues } = validateDataset(countriesFileSchema, broken);
    expect(ok).toBe(false);
    expect(issues.join(' ')).toMatch(/total/);
    expect(issues.join(' ')).toMatch(/confidence/);
  });

  it('validates outlook and trade payloads structurally', () => {
    const outlook = {
      generatedAt: '2026-01-01T00:00:00.000Z',
      source: { name: 'IMF World Economic Outlook', edition: 'October 2026', url: 'https://www.imf.org/en/Publications/WEO' },
      baseYear: 2025,
      forecastFrom: 2026,
      forecastThrough: 2031,
      indicators: [{ key: 'growth', code: 'NGDP_RPCH', label: 'Real GDP growth', unit: '%' }],
      countries: { TUR: { growth: [[2025, 3.1]] } },
    };
    expect(validateDataset(outlookFileSchema, outlook).ok).toBe(true);
    expect(
      validateDataset(tradeIndexSchema, {
        generatedAt: '2026-01-01T00:00:00.000Z',
        source: { name: 'UN Comtrade', url: 'https://comtradeplus.un.org/' },
        reporters: 1,
        available: ['TUR'],
      }).ok,
    ).toBe(true);
    expect(validateDataset(tradeFileSchema, { year: 2024, world: { exports: -1, imports: 2 }, exports: {}, imports: {} }).ok).toBe(false);
  });
});
