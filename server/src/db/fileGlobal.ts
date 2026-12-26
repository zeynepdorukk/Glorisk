/**
 * Global-dataset adapter over the ETL's static JSON output
 * (public/data). This is the Phase 1 development wiring: it lets the
 * API serve exactly the explorer's datasets with zero duplication.
 * The production adapter reads the same shapes from Postgres
 * (dataset_versions + typed tables) behind the same interface.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { bandFor, bandThresholds, GRADE_BY_BAND } from '../../../src/lib/riskModel.js';
import type {
  DatasetVersionInfo,
  GlobalRepo,
  MarketSummary,
  OutlookData,
  TariffLineResult,
  TradeData,
} from './types.js';

interface RawCountry {
  id: string;
  iso2?: string | null;
  name: string;
  region?: string | null;
  incomeLevel?: string | null;
  total: number | null;
  confidence?: string | null;
  trajectory?: [number, number][];
}

interface RawCountriesFile {
  generatedAt?: string;
  countries: RawCountry[];
}

interface RawOutlook {
  generatedAt?: string;
  source?: { edition?: string; retrievedAt?: string };
  baseYear?: number;
  forecastFrom?: number;
  indicators?: { key: string; label: string; unit: string; kind: string }[];
  countries?: Record<string, Record<string, [number, number][]>>;
}

interface RawTradeFile {
  year?: number;
  world?: { exports?: number; imports?: number };
  exports?: Record<string, number>;
  imports?: Record<string, number>;
}

interface RawTariffsFile {
  entries?: (string | undefined)[][];
}

function topPartners(flows: Record<string, number> | undefined, worldTotal: number | undefined, limit: number) {
  return Object.entries(flows ?? {})
    .filter(([, value]) => Number.isFinite(value) && value > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([partnerIso3, valueUsd]) => ({
      partnerIso3,
      valueUsd,
      sharePct: worldTotal && worldTotal > 0 ? (valueUsd / worldTotal) * 100 : null,
    }));
}

function parseAdValorem(rateText: string | undefined): number | null {
  const match = /^([0-9]+(?:\.[0-9]+)?)%$/.exec((rateText ?? '').trim());
  return match ? Number(match[1]) / 100 : null;
}

export class FileGlobalRepo implements GlobalRepo {
  private cache = new Map<string, unknown>();

  constructor(private readonly dataDir: string) {}

  private async load<T>(relative: string): Promise<T> {
    const cached = this.cache.get(relative);
    if (cached) return cached as T;
    const parsed = JSON.parse(await readFile(path.join(this.dataDir, relative), 'utf8')) as T;
    this.cache.set(relative, parsed);
    return parsed;
  }

  private async summaries(): Promise<MarketSummary[]> {
    const file = await this.load<RawCountriesFile>('countries.json');
    const scored = file.countries.filter((c) => c.total !== null);
    const thresholds = bandThresholds(scored.map((c) => c.total as number));
    const ascending = [...scored].sort((a, b) => (a.total as number) - (b.total as number));
    const rankById = new Map<string, { rank: number; percentile: number }>();
    ascending.forEach((country, index) => {
      rankById.set(country.id, {
        rank: ascending.length - index,
        percentile: ascending.length < 2 ? 50 : Math.round((index / (ascending.length - 1)) * 100),
      });
    });
    return file.countries.map((country) => {
      const band = country.total !== null ? bandFor(country.total, thresholds) : null;
      const rankInfo = rankById.get(country.id);
      return {
        iso3: country.id,
        iso2: country.iso2 ?? null,
        name: country.name,
        region: country.region ?? null,
        incomeLevel: country.incomeLevel ?? null,
        score: country.total,
        band: band?.id ?? null,
        grade: band ? (GRADE_BY_BAND[band.id] ?? null) : null,
        rank: rankInfo?.rank ?? null,
        percentile: rankInfo?.percentile ?? null,
        confidence: country.confidence ?? null,
        trajectory: country.trajectory ?? [],
      };
    });
  }

  async listMarkets(input: { region?: string; query?: string }): Promise<MarketSummary[]> {
    let markets = await this.summaries();
    if (input.region) markets = markets.filter((m) => m.region === input.region);
    if (input.query) {
      const q = input.query.toLowerCase();
      markets = markets.filter((m) => m.name.toLowerCase().includes(q) || m.iso3.toLowerCase().includes(q));
    }
    return markets;
  }

  async getMarket(iso3: string): Promise<MarketSummary | null> {
    return (await this.summaries()).find((m) => m.iso3 === iso3.toUpperCase()) ?? null;
  }

  async listDatasetVersions(): Promise<DatasetVersionInfo[]> {
    const versions: DatasetVersionInfo[] = [];
    try {
      const meta = await this.load<{ generatedAt?: string }>('meta.json');
      versions.push({
        source: 'world-bank-wdi+wgi',
        vintage: meta.generatedAt ?? 'unknown',
        retrievedAt: meta.generatedAt ?? null,
        generatedAt: meta.generatedAt ?? null,
      });
    } catch { /* dataset not built yet */ }
    try {
      const outlook = await this.load<RawOutlook>('outlook.json');
      versions.push({
        source: 'imf-weo',
        vintage: outlook.source?.edition ?? 'unknown',
        retrievedAt: outlook.source?.retrievedAt ?? null,
        generatedAt: outlook.generatedAt ?? null,
      });
    } catch { /* dataset not built yet */ }
    try {
      const index = await this.load<{ generatedAt?: string }>('trade/index.json');
      versions.push({
        source: 'un-comtrade',
        vintage: index.generatedAt ?? 'unknown',
        retrievedAt: index.generatedAt ?? null,
        generatedAt: index.generatedAt ?? null,
      });
    } catch { /* dataset not built yet */ }
    return versions;
  }

  async getOutlook(iso3: string): Promise<OutlookData | null> {
    let outlook: RawOutlook;
    try {
      outlook = await this.load<RawOutlook>('outlook.json');
    } catch {
      return null;
    }
    const entry = outlook.countries?.[iso3.toUpperCase()];
    if (!entry) return null;
    return {
      iso3: iso3.toUpperCase(),
      edition: outlook.source?.edition ?? null,
      baseYear: outlook.baseYear ?? null,
      forecastFrom: outlook.forecastFrom ?? null,
      indicators: (outlook.indicators ?? [])
        .filter((indicator) => entry[indicator.key])
        .map((indicator) => ({
          key: indicator.key,
          label: indicator.label,
          unit: indicator.unit,
          kind: indicator.kind,
          points: entry[indicator.key] as [number, number][],
        })),
    };
  }

  async latestOutlookValues(indicatorKey: string): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    let outlook: RawOutlook;
    try {
      outlook = await this.load<RawOutlook>('outlook.json');
    } catch {
      return result;
    }
    for (const [iso3, entry] of Object.entries(outlook.countries ?? {})) {
      const points = entry[indicatorKey];
      if (points && points.length > 0) {
        const last = points[points.length - 1];
        if (last) result.set(iso3, last[1]);
      }
    }
    return result;
  }

  async getTrade(iso3: string): Promise<TradeData | null> {
    const code = iso3.toUpperCase();
    let index: { available?: string[] };
    try {
      index = await this.load<{ available?: string[] }>('trade/index.json');
    } catch {
      return null;
    }
    if (Array.isArray(index.available) && !index.available.includes(code)) return null;
    let trade: RawTradeFile;
    try {
      trade = await this.load<RawTradeFile>(`trade/${code}.json`);
    } catch {
      return null;
    }
    return {
      iso3: code,
      year: trade.year ?? null,
      worldExports: trade.world?.exports ?? null,
      worldImports: trade.world?.imports ?? null,
      topExports: topPartners(trade.exports, trade.world?.exports, 6),
      topImports: topPartners(trade.imports, trade.world?.imports, 6),
    };
  }

  async searchTariffs(input: { regime: 'hts' | 'eu'; query: string; limit: number }): Promise<TariffLineResult[]> {
    const file = input.regime === 'hts' ? 'hts.json' : 'euTariffs.json';
    let data: RawTariffsFile;
    try {
      data = await this.load<RawTariffsFile>(file);
    } catch {
      return [];
    }
    const query = input.query.toLowerCase();
    const results: TariffLineResult[] = [];
    for (const entry of data.entries ?? []) {
      const [code = '', description = '', rateText = '', units = ''] = entry;
      if (!code.toLowerCase().includes(query) && !description.toLowerCase().includes(query)) continue;
      results.push({
        code,
        description,
        rateText,
        adValoremRate: parseAdValorem(rateText),
        units,
      });
      if (results.length >= input.limit) break;
    }
    return results;
  }
}
