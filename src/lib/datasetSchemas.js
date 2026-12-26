/**
 * Structural contracts for the static datasets in public/data.
 *
 * Shared by the ETL verification step (`scripts/etl/verify.mjs`) and
 * the browser data client (`src/lib/dataClient.js`), so a malformed
 * payload is caught before it is committed and again before it is
 * rendered. Schemas validate shape only; the semantic checks with
 * thresholds and spot values stay in verify.mjs. Parsers are used
 * for validation, never transformation — callers keep the original
 * payload so newer fields survive older clients.
 */

import { z } from 'zod';

const score100 = z.number().min(0).max(100);
const yearPoint = z.tuple([z.number().int(), z.number().finite()]);
const iso3 = z.string().regex(/^[A-Z]{3}$/);

const indicatorComponent = z.object({
  value: z.number().finite().nullable().optional(),
  year: z.number().int().nullable().optional(),
  score: score100.nullable().optional(),
});

const pillar = z.object({
  score: score100.nullable(),
  coverage: z.number().min(0).max(1),
  usable: z.boolean(),
  year: z.number().int().nullable().optional(),
  components: z.record(z.string(), indicatorComponent.nullable()),
});

const country = z.object({
  id: iso3,
  iso2: z.string().nullable().optional(),
  name: z.string().min(1),
  region: z.string().min(1),
  incomeLevel: z.string().nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable(),
  longitude: z.number().min(-180).max(180).nullable(),
  economic: pillar,
  governance: pillar,
  total: score100.nullable(),
  confidence: z.enum(['high', 'medium', 'low']),
  trajectory: z.array(yearPoint),
});

export const countriesFileSchema = z.object({
  generatedAt: z.string().min(1),
  countries: z.array(country),
});

export const metaFileSchema = z.object({
  generatedAt: z.string().min(1),
  yearRange: z.tuple([z.number().int(), z.number().int()]),
  countryCount: z.number().int().nonnegative(),
  economicIndicators: z.array(z.object({ key: z.string() })),
  governanceIndicators: z.array(z.object({ key: z.string() })),
  references: z.record(
    z.string(),
    z.object({
      count: z.number().finite(),
      breakpoints: z.array(z.number().finite()),
    }),
  ),
  diagnostics: z.record(z.string(), z.unknown()),
  validation: z.object({
    convergent: z.array(z.record(z.string(), z.unknown())),
    criterion: z.array(z.record(z.string(), z.unknown())),
  }),
});

export const outlookFileSchema = z.object({
  generatedAt: z.string().min(1),
  source: z.object({
    name: z.string().min(1),
    edition: z.string().min(1),
    url: z.string().min(1),
  }),
  baseYear: z.number().int(),
  forecastFrom: z.number().int(),
  forecastThrough: z.number().int().optional(),
  indicators: z.array(
    z.object({
      key: z.string().min(1),
      code: z.string().min(1),
      label: z.string().min(1),
      unit: z.string(),
    }),
  ),
  countries: z.record(z.string(), z.record(z.string(), z.array(yearPoint))),
});

export const tradeIndexSchema = z.object({
  generatedAt: z.string().min(1),
  source: z.object({
    name: z.string().min(1),
    url: z.string().min(1),
  }),
  reporters: z.number().int().nonnegative(),
  available: z.array(iso3),
  bilateralEntries: z.number().int().nonnegative().optional(),
});

export const tradeFileSchema = z.object({
  year: z.number().int(),
  world: z.object({
    exports: z.number().positive(),
    imports: z.number().positive(),
  }),
  exports: z.record(z.string(), z.number().positive()),
  imports: z.record(z.string(), z.number().positive()),
});

export const historyFileSchema = z.record(z.string(), z.array(yearPoint));

/** Validates a payload and returns flat, human-readable issues. */
export function validateDataset(schema, payload) {
  const result = schema.safeParse(payload);
  if (result.success) return { ok: true, issues: [] };
  return {
    ok: false,
    issues: result.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
  };
}
