/**
 * Fetches annual bilateral merchandise trade from the UN Comtrade public
 * preview API and writes one small file per reporter under
 * public/data/trade/<ISO3>.json plus public/data/trade/index.json.
 *
 * Scope: goods trade, HS classification, TOTAL (all commodities), latest
 * available annual year per reporter (2025 down to 2023). Exports are FOB and
 * imports CIF, in current US dollars, exactly as reported by the reporter.
 *
 * The public preview endpoint rate-limits aggressively and caps each response
 * at 500 rows, so the matrix is fetched in bounded reporter x partner chunks
 * with spacing and retry. The ETL refuses to publish a truncated chunk.
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { preserveOnFailure, writeJsonAtomic } from './resilient.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DATA_DIR = path.join(ROOT, 'public', 'data');
const OUT_DIR = path.join(DATA_DIR, 'trade');
const CACHE_DIR = path.join(ROOT, '.cache', 'comtrade');
const API = 'https://comtradeapi.un.org/public/v1/preview/C/A/HS';
const REFERENCE_BASE = 'https://comtradeapi.un.org/files/v1/app/reference';
const YEAR_CANDIDATES = [2025, 2024, 2023];
const REPORTER_CHUNK = 8;
const PARTNER_CHUNK = 30; // 8 x 30 x 2 flows = 480 rows, below the 500-row preview cap
const MIN_DELAY_MS = 3100;

const log = (...parts) => console.log('[trade]', ...parts);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let nextRequestAt = 0;

async function getJson(url, { attempts = 10 } = {}) {
  const cacheFile = path.join(CACHE_DIR, `${crypto.createHash('sha1').update(url).digest('hex')}.json`);
  try {
    return JSON.parse(await fs.readFile(cacheFile, 'utf8'));
  } catch {
    // first time this query is requested
  }
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const wait = Math.max(0, nextRequestAt - Date.now());
    if (wait > 0) await sleep(wait);
    nextRequestAt = Date.now() + MIN_DELAY_MS;
    try {
      const response = await fetch(url, {
        headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (compatible; GloriskDataPipeline/1.0)' },
        signal: AbortSignal.timeout(90_000),
      });
      if (response.status === 429 || response.status === 403) {
        const retryAfter = Number(response.headers.get('retry-after'));
        let message = `HTTP ${response.status}`;
        try {
          const body = await response.json();
          if (body?.message) message = `${message}: ${body.message}`;
        } catch {
          // ignore non-JSON body
        }
        const quotaWait = Number.isFinite(retryAfter) && retryAfter > 0 ? (retryAfter + 2) * 1000 : 5000 * attempt;
        if (quotaWait > 10 * 60 * 1000) {
          const fatal = new Error(`Comtrade quota exhausted (${message}); retry-after ${retryAfter}s — rerun later.`);
          fatal.fatal = true;
          throw fatal;
        }
        lastError = new Error(message);
        nextRequestAt = Date.now() + quotaWait;
        log(`rate limit/quotas (${message}); waiting ${Math.ceil(quotaWait / 1000)}s before retry ${attempt}`);
        continue;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      if (!text.trimStart().startsWith('{')) throw new Error('non-JSON response');
      const json = JSON.parse(text);
      await fs.mkdir(CACHE_DIR, { recursive: true });
      await fs.writeFile(cacheFile, text);
      return json;
    } catch (error) {
      if (error.fatal) throw error;
      lastError = error;
      if (attempt < attempts) {
        nextRequestAt = Date.now() + 1500 * attempt;
      }
    }
  }
  throw new Error(`Comtrade request failed: ${url}\n  ${lastError?.message}`);
}

async function fetchRows(url) {
  const json = await getJson(url);
  if (typeof json.count === 'number' && json.count > 500 && (json.data?.length ?? 0) < json.count) {
    throw new Error(`Truncated Comtrade response (count=${json.count}, rows=${json.data?.length ?? 0}) for ${url}`);
  }
  if (json.error) throw new Error(`Comtrade error: ${json.error}`);
  return json.data ?? [];
}

function isoSet(countriesFile) {
  return new Set((countriesFile.countries ?? []).map((country) => country.id));
}

function currentReferenceMap(results, codeKey, isoKey, descKey, known) {
  const map = new Map();
  for (const row of results) {
    if (row.isGroup || row.entryExpiredDate) continue;
    const iso = row[isoKey];
    if (!iso || !known.has(iso)) continue;
    const code = Number(row[codeKey]);
    if (!Number.isInteger(code)) continue;
    const effective = row.entryEffectiveDate ?? '';
    const existing = map.get(iso);
    if (!existing || effective > existing.effective) {
      map.set(iso, { iso, code, effective, description: row[descKey] ?? iso });
    }
  }
  return map;
}

const normalize = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : null;
};

export async function buildTrade() {
  const countriesFile = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'countries.json'), 'utf8'));
  const known = isoSet(countriesFile);

  log('fetching Comtrade reporter and partner reference tables');
  const reportersJson = await getJson(`${REFERENCE_BASE}/Reporters.json`);
  const partnersJson = await getJson(`${REFERENCE_BASE}/partnerAreas.json`);
  const reporters = currentReferenceMap(reportersJson.results ?? [], 'reporterCode', 'reporterCodeIsoAlpha3', 'reporterDesc', known);
  const partners = currentReferenceMap(partnersJson.results ?? [], 'PartnerCode', 'PartnerCodeIsoAlpha3', 'PartnerDesc', known);
  const reporterCodeToIso = new Map([...reporters.values()].map((entry) => [entry.code, entry.iso]));
  const partnerCodeToIso = new Map([...partners.values()].map((entry) => [entry.code, entry.iso]));

  const reportingCountries = [...reporters.values()].sort((a, b) => a.code - b.code);
  log(`${known.size} countries in scope; ${reportingCountries.length} current Comtrade reporters, ${partners.size} partners`);

  // 1. Latest available annual year per reporter from world totals (partner 0).
  const worldByYear = new Map(YEAR_CANDIDATES.map((year) => [year, new Map()]));
  for (const year of YEAR_CANDIDATES) {
    const bucket = worldByYear.get(year);
    for (let i = 0; i < reportingCountries.length; i += 40) {
      const chunk = reportingCountries.slice(i, i + 40);
      const rows = await fetchRows(
        `${API}?reporterCode=${chunk.map((entry) => entry.code).join(',')}&period=${year}&partnerCode=0&cmdCode=TOTAL&flowCode=X,M`,
      );
      for (const row of rows) {
        if (row.partnerCode !== 0 || row.cmdCode !== 'TOTAL' || row.flowCode !== 'X' && row.flowCode !== 'M') continue;
        const iso = reporterCodeToIso.get(row.reporterCode);
        const value = normalize(row.primaryValue);
        if (!iso || value === null) continue;
        if (!bucket.has(iso)) bucket.set(iso, {});
        bucket.get(iso)[row.flowCode] = value;
      }
    }
    log(`${year}: world totals for ${bucket.size} reporters`);
  }

  const assigned = new Map();
  for (const reporter of reportingCountries) {
    for (const year of YEAR_CANDIDATES) {
      const entry = worldByYear.get(year).get(reporter.iso);
      if (entry?.X && entry?.M) {
        assigned.set(reporter.iso, { year, world: { exports: entry.X, imports: entry.M } });
        break;
      }
    }
  }
  const yearCounts = {};
  for (const entry of assigned.values()) yearCounts[entry.year] = (yearCounts[entry.year] ?? 0) + 1;
  log(`latest-year reporters: ${assigned.size}; ${JSON.stringify(yearCounts)}`);

  // 2. Bilateral flows for each reporter's own latest year.
  const partnerWindows = [];
  const allPartnerCodes = [0, ...[...partners.values()].map((entry) => entry.code).sort((a, b) => a - b)];
  for (let i = 0; i < allPartnerCodes.length; i += PARTNER_CHUNK) {
    partnerWindows.push(allPartnerCodes.slice(i, i + PARTNER_CHUNK));
  }

  const grouped = new Map();
  for (const reporter of reportingCountries) {
    const assignment = assigned.get(reporter.iso);
    if (!assignment) continue;
    if (!grouped.has(assignment.year)) grouped.set(assignment.year, []);
    grouped.get(assignment.year).push(reporter);
  }

  const records = new Map();
  for (const iso of assigned.keys()) records.set(iso, { year: assigned.get(iso).year, world: assigned.get(iso).world, exports: {}, imports: {} });

  let requests = 0;
  for (const [year, group] of [...grouped].sort((a, b) => b[0] - a[0])) {
    for (let i = 0; i < group.length; i += REPORTER_CHUNK) {
      const reporterChunk = group.slice(i, i + REPORTER_CHUNK);
      const reporterCodes = reporterChunk.map((entry) => entry.code).join(',');
      for (const partnerChunk of partnerWindows) {
        const rows = await fetchRows(
          `${API}?reporterCode=${reporterCodes}&period=${year}&partnerCode=${partnerChunk.join(',')}&cmdCode=TOTAL&flowCode=X,M`,
        );
        requests += 1;
        for (const row of rows) {
          if (row.cmdCode !== 'TOTAL' || Number(row.refYear) !== year) continue;
          if (row.flowCode !== 'X' && row.flowCode !== 'M') continue;
          const repIso = reporterCodeToIso.get(row.reporterCode);
          const value = normalize(row.primaryValue);
          if (!repIso || value === null) continue;
          const record = records.get(repIso);
          if (!record) continue;
          if (row.partnerCode === 0) {
            if (row.flowCode === 'X') record.world.exports = value;
            else record.world.imports = value;
            continue;
          }
          const partnerIso = partnerCodeToIso.get(row.partnerCode);
          if (!partnerIso || partnerIso === repIso) continue;
          const target = row.flowCode === 'X' ? record.exports : record.imports;
          if (value > (target[partnerIso] ?? 0)) target[partnerIso] = value;
        }
      }
      log(`${year}: ${Math.min(i + REPORTER_CHUNK, group.length)}/${group.length} reporters fetched (${requests} requests)`);
    }
  }

  await fs.mkdir(OUT_DIR, { recursive: true });
  // Stage the full new vintage first and only swap it in once it is
  // known-good. Deleting the previous files up front would leave the
  // site with no trade data if anything failed mid-write.
  let bilateralPartners = 0;
  const staged = [];
  for (const [iso, record] of [...records].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!record.world?.exports || !record.world?.imports) continue;
    const exportsObj = Object.fromEntries(Object.entries(record.exports).sort((a, b) => b[1] - a[1]));
    const importsObj = Object.fromEntries(Object.entries(record.imports).sort((a, b) => b[1] - a[1]));
    bilateralPartners += Object.keys(exportsObj).length + Object.keys(importsObj).length;
    staged.push({ iso, compact: { year: record.year, world: record.world, exports: exportsObj, imports: importsObj } });
  }

  if (staged.length < 150) throw new Error(`only ${staged.length} reporters with usable data, expected at least 150`);

  const stagingDir = path.join(OUT_DIR, `.staging-${process.pid}`);
  await fs.mkdir(stagingDir, { recursive: true });
  try {
    for (const { iso, compact } of staged) {
      await fs.writeFile(path.join(stagingDir, `${iso}.json`), JSON.stringify(compact));
    }
  } catch (error) {
    await fs.rm(stagingDir, { recursive: true, force: true });
    throw error;
  }
  for (const file of await fs.readdir(OUT_DIR)) {
    if (file.endsWith('.json') && file !== 'index.json') await fs.unlink(path.join(OUT_DIR, file));
  }
  for (const { iso } of staged) {
    await fs.rename(path.join(stagingDir, `${iso}.json`), path.join(OUT_DIR, `${iso}.json`));
  }
  await fs.rm(stagingDir, { recursive: true, force: true });
  const written = staged.length;
  const available = staged.map((entry) => entry.iso);

  const retrievedAt = new Date().toISOString();
  const index = {
    generatedAt: retrievedAt,
    source: {
      name: 'UN Comtrade',
      publisher: 'United Nations Statistics Division',
      url: 'https://comtradeplus.un.org/',
      api: `${API}?reporterCode={reporter}&period={year}&partnerCode={partner}&cmdCode=TOTAL&flowCode=X,M`,
      retrievedAt,
      coverage: 'Annual international merchandise trade (goods), HS classification, TOTAL all commodities.',
      units: 'US dollars, current prices. Exports FOB; imports CIF.',
      years: YEAR_CANDIDATES,
      reporterYears: yearCounts,
      note:
        'Each reporter file uses that reporter’s latest available annual year (2025 down to 2023). Values are as reported to UN Comtrade and rounded to the nearest US dollar. Goods only; services, re-exports and intra-EU reporting conventions can affect comparability. A missing partner entry means no positive trade value reported; the interface may show a partner-reported mirror where available.',
    },
    reporters: written,
    available,
    bilateralEntries: bilateralPartners,
  };
  await writeJsonAtomic(path.join(OUT_DIR, 'index.json'), index);
  log(`wrote ${written} country trade files (${bilateralPartners} reporter-partner flow entries) + index.json`);
  log(`sample: TUR exports to DEU = ${records.get('TUR')?.exports?.DEU ?? 'n/a'} · TUR imports from DEU = ${records.get('TUR')?.imports?.DEU ?? 'n/a'}`);
  return index;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { preserved } = await preserveOnFailure('UN Comtrade trade flows', path.join(OUT_DIR, 'index.json'), () => buildTrade());
  if (preserved) log('keeping the previous trade vintage; the refresh continues without new Comtrade data');
}
