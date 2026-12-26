/**
 * Fetches the IMF World Economic Outlook projections from the IMF DataMapper
 * API and writes public/data/outlook.json.
 *
 * The WEO is the reference forecast set used by ministries, central banks and
 * market economists. It is kept separate from the World Bank actuals that feed
 * the risk score: projections never enter the score, they are shown next to it
 * with their edition, units and vintage.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { fetchTextWithRetry, preserveOnFailure, writeJsonAtomic } from './resilient.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT_FILE = path.join(ROOT, 'public', 'data', 'outlook.json');
const API = 'https://www.imf.org/external/datamapper/api/v1';

export const OUTLOOK_INDICATORS = [
  { key: 'growth', code: 'NGDP_RPCH', label: 'Real GDP growth', unit: '%', higherIsBetter: true, kind: 'flow' },
  { key: 'inflation', code: 'PCPIPCH', label: 'Inflation (average consumer prices)', unit: '%', higherIsBetter: false, kind: 'flow' },
  { key: 'unemployment', code: 'LUR', label: 'Unemployment rate', unit: '%', higherIsBetter: false, kind: 'flow' },
  { key: 'debt', code: 'GGXWDG_NGDP', label: 'General government gross debt', unit: '% of GDP', higherIsBetter: false, kind: 'flow' },
  { key: 'fiscalBalance', code: 'GGXCNL_NGDP', label: 'General government net lending/borrowing', unit: '% of GDP', higherIsBetter: true, kind: 'flow' },
  { key: 'currentAccount', code: 'BCA_NGDPD', label: 'Current account balance', unit: '% of GDP', higherIsBetter: true, kind: 'flow' },
  { key: 'gdp', code: 'NGDPD', label: 'GDP, current prices', unit: 'USD bn', higherIsBetter: true, kind: 'level' },
  { key: 'gdpPerCapitaPpp', code: 'PPPPC', label: 'GDP per capita, PPP', unit: 'intl $', higherIsBetter: true, kind: 'level' },
  { key: 'population', code: 'LP', label: 'Population', unit: 'millions', higherIsBetter: null, kind: 'level' },
];

const log = (...parts) => console.log('[outlook]', ...parts);

async function fetchJson(url) {
  const { status, text } = await fetchTextWithRetry(url, {
    attempts: 3,
    timeoutMs: 30_000,
    baseDelayMs: 1500,
    headers: { 'user-agent': 'Glorisk data pipeline (https://github.com/zeynepdorukk/Glorisk)' },
  });
  if (status !== 200) throw new Error(`IMF request failed: ${url}\n  HTTP ${status}`);
  if (!text.trimStart().startsWith('{')) throw new Error(`IMF request failed: ${url}\n  non-JSON response`);
  return JSON.parse(text);
}

function editionFromSource(source) {
  const match = /\(([A-Za-z]+)\s+(\d{4})\)/.exec(source ?? '');
  if (!match) return { edition: null, editionYear: new Date().getUTCFullYear() };
  return { edition: `${match[1]} ${match[2]}`, editionYear: Number(match[2]) };
}

export async function buildOutlook() {
  const [countriesFile, indicatorMeta] = await Promise.all([
    fs.readFile(path.join(ROOT, 'public', 'data', 'countries.json'), 'utf8').then(JSON.parse),
    fetchJson(`${API}/indicators`),
  ]);
  const knownIds = new Set((countriesFile.countries ?? []).map((country) => country.id));
  const sources = new Set();

  const raw = {};
  for (const indicator of OUTLOOK_INDICATORS) {
    const meta = indicatorMeta.indicators?.[indicator.code];
    if (!meta) throw new Error(`IMF indicator ${indicator.code} not found in DataMapper metadata`);
    if (meta.source) sources.add(meta.source);
    const json = await fetchJson(`${API}/${indicator.code}`);
    const series = json.values?.[indicator.code] ?? {};
    raw[indicator.key] = series;
    log(`fetched ${indicator.key} (${indicator.code}): ${Object.keys(series).length} economies · ${meta.source ?? ''}`);
  }

  const sourceText = [...sources].join(' | ') || 'IMF World Economic Outlook';
  const { edition, editionYear } = editionFromSource(sourceText);
  const estimateYear = editionYear - 1;
  const forecastFrom = editionYear;
  const firstYear = editionYear - 7;
  const lastYear = editionYear + 5;

  const countriesData = {};
  const coverage = {};
  for (const indicator of OUTLOOK_INDICATORS) coverage[indicator.key] = 0;

  for (const iso3 of knownIds) {
    const entry = {};
    for (const indicator of OUTLOOK_INDICATORS) {
      const values = raw[indicator.key]?.[iso3];
      if (!values) continue;
      const points = Object.entries(values)
        .map(([year, value]) => [Number(year), Number(value)])
        .filter(([year, value]) => Number.isInteger(year) && year >= firstYear && year <= lastYear && Number.isFinite(value))
        .sort((a, b) => a[0] - b[0])
        .map(([year, value]) => [year, Number(value.toFixed(2))]);
      if (points.length > 0) {
        entry[indicator.key] = points;
        coverage[indicator.key] += 1;
      }
    }
    if (Object.keys(entry).length > 0) countriesData[iso3] = entry;
  }

  const withForecast = Object.values(countriesData).filter((entry) =>
    OUTLOOK_INDICATORS.some((indicator) => entry[indicator.key]?.some(([year]) => year >= forecastFrom)),
  ).length;
  if (Object.keys(countriesData).length < 170) {
    throw new Error(`only ${Object.keys(countriesData).length} countries matched the IMF WEO data`);
  }
  if (withForecast < 170) throw new Error(`only ${withForecast} countries have WEO projections from ${forecastFrom}`);

  const payload = {
    generatedAt: new Date().toISOString(),
    source: {
      name: 'IMF World Economic Outlook (WEO)',
      edition: edition ?? sourceText,
      publisher: 'International Monetary Fund',
      url: 'https://www.imf.org/en/Publications/WEO',
      api: API,
      apiSource: sourceText,
      retrievedAt: new Date().toISOString(),
      estimateYear,
      forecastFrom,
      years: [firstYear, lastYear],
      note:
        'WEO macroeconomic projections, shown as context only and never used in the Glorisk risk score. Historical estimates and projections are those of the stated WEO vintage; later releases revise them.',
    },
    baseYear: estimateYear,
    forecastFrom,
    forecastThrough: lastYear,
    indicators: OUTLOOK_INDICATORS,
    coverage,
    countries: countriesData,
  };

  await writeJsonAtomic(OUT_FILE, payload);
  log(`edition ${payload.source.edition}; ${Object.keys(countriesData).length} countries, ${withForecast} with projections ${forecastFrom}+`);
  log(`coverage ${OUTLOOK_INDICATORS.map((d) => `${d.key}=${coverage[d.key]}`).join(' ')}`);
  log(`wrote public/data/outlook.json (${(JSON.stringify(payload).length / 1024).toFixed(0)} KB)`);
  return payload;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // A blocked or down IMF endpoint must not abort the whole daily
  // refresh: keep serving the last good WEO vintage and let the
  // other datasets update. With no previous file this still fails.
  const { preserved } = await preserveOnFailure('IMF WEO outlook', OUT_FILE, () => buildOutlook());
  if (preserved) log('keeping the previous outlook.json vintage; the refresh continues without new WEO data');
}
