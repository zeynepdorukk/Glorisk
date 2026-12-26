/**
 * Sanity checks for the generated datasets. Runs in CI before anything is
 * committed so that an upstream API outage cannot quietly publish a broken or
 * half-empty map.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ECONOMIC_INDICATORS, GOVERNANCE_INDICATORS } from '../../src/lib/riskModel.js';
import { parseEuDutyRate } from '../../src/lib/dutyRate.js';
import { outlookValue } from '../../src/lib/outlook.js';
import {
  countriesFileSchema,
  metaFileSchema,
  outlookFileSchema,
  tradeIndexSchema,
  validateDataset,
} from '../../src/lib/datasetSchemas.js';
import { hasCoordinates } from '../../src/lib/mapData.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DATA_DIR = path.join(ROOT, 'public', 'data');

const MIN_SCORED_COUNTRIES = 150;
const MIN_GEOMETRY_MATCH = 0.9;

const failures = [];
const check = (condition, message) => {
  if (!condition) failures.push(message);
};

const readJson = async (file) => JSON.parse(await fs.readFile(path.join(DATA_DIR, file), 'utf8'));

const [countriesFile, meta, geometry] = await Promise.all([
  readJson('countries.json'),
  readJson('meta.json'),
  readJson('world.geo.json'),
]);

// Structural contracts first: a payload that does not match the
// shared schema (src/lib/datasetSchemas.js, also enforced by the
// browser data client) never reaches the semantic checks below.
for (const [label, schema, payload] of [
  ['countries.json', countriesFileSchema, countriesFile],
  ['meta.json', metaFileSchema, meta],
]) {
  const { ok, issues } = validateDataset(schema, payload);
  check(ok, `${label} schema violations: ${issues.slice(0, 5).join('; ')}`);
}

const countries = countriesFile.countries ?? [];
const scored = countries.filter((country) => country.total !== null);

check(scored.length >= MIN_SCORED_COUNTRIES, `only ${scored.length} scored countries, expected at least ${MIN_SCORED_COUNTRIES}`);
check(Boolean(countriesFile.generatedAt), 'countries.json is missing generatedAt');

for (const country of countries) {
  const where = `${country.id} (${country.name})`;
  check(/^[A-Z]{3}$/.test(country.id), `${where}: malformed ISO3 code`);
  check(Boolean(country.name), `${where}: missing name`);
  check(['high', 'medium', 'low'].includes(country.confidence), `${where}: unknown confidence "${country.confidence}"`);
  if (country.total !== null) {
    check(country.total >= 0 && country.total <= 100, `${where}: score ${country.total} out of range`);
    check(country.economic.usable || country.governance.usable, `${where}: scored without a usable pillar`);
  }
  for (const point of country.trajectory) {
    check(point[1] >= 0 && point[1] <= 100, `${where}: trajectory value ${point[1]} out of range`);
  }
  const coordinatesNull = country.latitude === null && country.longitude === null;
  const coordinatesValid =
    Number.isFinite(country.latitude) && Number.isFinite(country.longitude) &&
    Math.abs(country.latitude) <= 90 && Math.abs(country.longitude) <= 180 &&
    !(country.latitude === 0 && country.longitude === 0);
  check(coordinatesNull || coordinatesValid, `${where}: invalid map coordinates`);
}

const duplicates = countries.length - new Set(countries.map((country) => country.id)).size;
check(duplicates === 0, `${duplicates} duplicate country ids`);

const scoredIds = new Set(countries.map((country) => country.id));
const polygonIds = new Set(geometry.features.map((feature) => feature.id));
const matched = geometry.features.filter((feature) => scoredIds.has(feature.id)).length;
const matchRatio = matched / geometry.features.length;
check(
  matchRatio >= MIN_GEOMETRY_MATCH,
  `only ${(matchRatio * 100).toFixed(1)}% of map polygons joined to a country record`,
);
const mapLocated = scored.filter((country) => polygonIds.has(country.id) || hasCoordinates(country)).length;
check(
  mapLocated === scored.length,
  `only ${mapLocated}/${scored.length} scored countries can be placed on the map (polygon or coordinates)`,
);

const historyFiles = new Set(await fs.readdir(path.join(DATA_DIR, 'history')));
const missingHistory = countries.filter((country) => !historyFiles.has(`${country.id}.json`));
check(missingHistory.length === 0, `missing history for: ${missingHistory.map((c) => c.id).join(', ')}`);

const definedKeys = [...ECONOMIC_INDICATORS, ...GOVERNANCE_INDICATORS].map((definition) => definition.key).sort();
const metaKeys = [...(meta.economicIndicators ?? []), ...(meta.governanceIndicators ?? [])]
  .map((definition) => definition.key)
  .sort();
check(
  JSON.stringify(definedKeys) === JSON.stringify(metaKeys),
  'meta.json indicator definitions do not match the risk model',
);

for (const key of definedKeys) {
  const reference = meta.references?.[key];
  check(Boolean(reference), `no reference distribution published for ${key}`);
  if (!reference) continue;
  check(reference.breakpoints?.length === 101, `${key}: reference should have 101 breakpoints`);
  const ascending = reference.breakpoints.every((value, index, all) => index === 0 || value >= all[index - 1]);
  check(ascending, `${key}: reference breakpoints are not sorted`);
  check(reference.count >= 200, `${key}: only ${reference.count} observations behind the reference distribution`);
}

check(Number.isFinite(meta.diagnostics?.betweenPillars), 'meta.json is missing the pillar correlation diagnostic');
check(
  Number.isFinite(meta.diagnostics?.weightSensitivity?.median),
  'meta.json is missing the weight sensitivity diagnostic',
);

const validationChecks = [...(meta.validation?.convergent ?? []), ...(meta.validation?.criterion ?? [])];
check(validationChecks.length >= 5, 'meta.json is missing the external validation results');
for (const entry of validationChecks) {
  check(Number.isFinite(entry.rho), `validation "${entry.label}" produced no correlation`);
  check(entry.rho >= -1 && entry.rho <= 1, `validation "${entry.label}": rho ${entry.rho} out of range`);
  check(entry.countries >= 100, `validation "${entry.label}": only ${entry.countries} countries matched`);
}
// The governance pillar agreeing with independent expert coding is the whole
// point of the check; a collapse here means something upstream broke.
const governanceCheck = meta.validation?.convergent?.find((entry) => entry.label === 'Governance pillar');
check(
  (governanceCheck?.rho ?? 0) >= 0.6,
  `governance pillar only correlates with V-Dem at ${governanceCheck?.rho}`,
);

// --- US tariff lines (USITC HTS) ------------------------------------------
// A rate line without a code, a description or a rate is worse than no line:
// the simulator would quote a duty nobody can trace back.

const MIN_HTS_LINES = 5000;
const hts = await readJson('hts.json');
const htsEntries = hts.entries ?? [];
check(htsEntries.length >= MIN_HTS_LINES, `hts.json: only ${htsEntries.length} tariff lines, expected at least ${MIN_HTS_LINES}`);
check(Boolean(hts.generatedAt), 'hts.json is missing generatedAt');
check(/^https?:\/\//.test(hts.source?.url ?? ''), 'hts.json is missing the source url');

const htsCodes = new Set();
for (const [code, description, general, units] of htsEntries) {
  check(/^\d{4}(\.\d{2}){2,3}$/.test(code ?? ''), `hts.json: malformed code "${code}"`);
  check(Boolean(description), `hts.json: ${code} has no description`);
  check(Boolean(general), `hts.json: ${code} has no general rate`);
  check(units === undefined || typeof units === 'string', `hts.json: ${code} has malformed units`);
  htsCodes.add(code);
}
check(htsCodes.size === htsEntries.length, `hts.json: ${htsEntries.length - htsCodes.size} duplicate codes`);
check([...htsCodes].some((code) => code.startsWith('61')), 'hts.json: no textile chapter 61 lines');

// --- EU tariff lines (Combined Nomenclature 2026, EUR-Lex) ----------------
// Same rule as the US export, plus one EU-specific check: a specific or
// compound expression must never surface as an ad-valorem rate.

const MIN_EU_LINES = 9500;
const eu = await readJson('euTariffs.json');
const euEntries = eu.entries ?? [];
const euSource = eu.source ?? {};
check(euEntries.length >= MIN_EU_LINES, `euTariffs.json: only ${euEntries.length} tariff lines, expected at least ${MIN_EU_LINES}`);
check(Boolean(eu.generatedAt) && Number.isFinite(Date.parse(eu.generatedAt)), 'euTariffs.json is missing a valid generatedAt');
check(Boolean(euSource.name), 'euTariffs.json is missing the source name');
check(/^https?:\/\//.test(euSource.url ?? ''), 'euTariffs.json is missing the source url');
check(euSource.celex === '32025R1926', `euTariffs.json: unexpected CELEX "${euSource.celex}"`);
check(euSource.appliesFrom === '2026-01-01', `euTariffs.json: unexpected appliesFrom "${euSource.appliesFrom}"`);
check(Boolean(euSource.coverage), 'euTariffs.json is missing the coverage statement');
check(
  /Customs Union/.test(euSource.caveat ?? '') && /anti-dumping/i.test(euSource.caveat ?? ''),
  'euTariffs.json caveat must state the Customs Union preference and anti-dumping exclusions',
);
check(
  /^https:\/\/trade\.ec\.europa\.eu\/access-to-markets\/.+\{code\}.+\{origin\}.+\{destination\}/.test(euSource.lookup?.url ?? ''),
  'euTariffs.json is missing the Access2Markets lookup template',
);
check(/^https?:\/\//.test(euSource.lookup?.home ?? ''), 'euTariffs.json is missing the Access2Markets home url');

const euCodes = new Set();
const euKinds = new Map();
const euNoteCount = { total: 0, rateOnly: 0 };
for (const entry of euEntries) {
  const [code, description, rateRaw, units, note] = entry;
  const where = `euTariffs.json: ${code}`;
  check(Array.isArray(entry) && entry.length >= 4 && entry.length <= 5, `${where}: malformed row`);
  check(/^\d{8}$/.test(code ?? ''), `${where}: malformed CN8 code`);
  check(Boolean(description) && description.length <= 340, `${where}: missing or oversized description`);
  check(typeof rateRaw === 'string', `${where}: malformed rate`);
  check(typeof units === 'string', `${where}: malformed units`);
  check(note === undefined || (typeof note === 'string' && note.length > 0), `${where}: empty note`);
  check(Boolean(rateRaw) || Boolean(note), `${where}: no rate and no footnote`);
  check(!/\(\s*\d+\s*\)/.test(rateRaw), `${where}: rate still carries a footnote reference "${rateRaw}"`);
  check(!/<(?:br|p|span|td|tr|div|a)\b/i.test(description ?? ''), `${where}: description contains raw HTML`);
  check(!/&(?:nbsp|amp|lt|gt|quot|#\d+|#x[0-9a-f]+);/i.test(`${description} ${note ?? ''}`), `${where}: description or footnote contains HTML entities`);

  const parsed = parseEuDutyRate(rateRaw);
  if (rateRaw) {
    check(parsed.kind !== 'unparsed', `${where}: unparsed rate "${rateRaw}"`);
    check(parsed.kind !== 'note', `${where}: rate is only a footnote reference "${rateRaw}"`);
  }
  if (parsed.kind === 'specific' || parsed.kind === 'compound') {
    check(parsed.adValorem === null, `${where}: ${parsed.kind} rate exposed as ad valorem`);
  }
  if (parsed.kind === 'ad-valorem' || parsed.kind === 'free') {
    check(parsed.adValorem !== null && parsed.adValorem >= 0 && parsed.adValorem <= 1, `${where}: ad-valorem value out of range`);
  }
  if (/€|%/.test(rateRaw)) check(parsed.adValorem === null, `${where}: currency or volume expression exposed as ad valorem`);
  euKinds.set(parsed.kind, (euKinds.get(parsed.kind) ?? 0) + 1);
  if (note) {
    euNoteCount.total += 1;
    if (rateRaw) euNoteCount.rateOnly += 1;
  }
  euCodes.add(code);
}
check(euCodes.size === euEntries.length, `euTariffs.json: ${euEntries.length - euCodes.size} duplicate codes`);
check(euNoteCount.total >= 150, `euTariffs.json: only ${euNoteCount.total} lines keep their footnote conditions`);
check(euNoteCount.total - euNoteCount.rateOnly >= 100, 'euTariffs.json: footnote-only duty lines lost their note');
check((euKinds.get('specific') ?? 0) + (euKinds.get('compound') ?? 0) >= 500, 'euTariffs.json: too few specific/compound lines');
check((euKinds.get('ad-valorem') ?? 0) >= 5000, 'euTariffs.json: too few ad-valorem lines');
check((euKinds.get('free') ?? 0) >= 1500, 'euTariffs.json: too few free lines');

const euByCode = new Map(euEntries.map((entry) => [entry[0], entry]));
const euSpot = (code, label) => check(euCodes.has(code), `euTariffs.json: missing ${label} (${code})`);
euSpot('61091000', 't-shirts');
euSpot('69072100', 'ceramic tiles');
euSpot('01012100', 'pure-bred horses');
euSpot('08081080', 'footnote-only apples');
euSpot('22051090', 'volume-based wine duty');
const euTshirt = euByCode.get('61091000');
check(parseEuDutyRate(euTshirt?.[2]).adValorem === 0.12, 'euTariffs.json: CN 61091000 should carry the 12% conventional rate');
const euTiles = euByCode.get('69072100');
check(parseEuDutyRate(euTiles?.[2]).adValorem === 0.05, 'euTariffs.json: CN 69072100 should carry the 5% conventional rate');
const euHorse = euByCode.get('01012100');
check(parseEuDutyRate(euHorse?.[2]).kind === 'free' && euHorse?.[3] === 'p/st', 'euTariffs.json: CN 01012100 should be free with supplementary unit p/st');
const euApples = euByCode.get('08081080');
check(!euApples?.[2] && /Annex 2/.test(euApples?.[4] ?? ''), 'euTariffs.json: CN 08081080 should be footnote-only with its entry-price note');
const euWine = euByCode.get('22051090');
check(parseEuDutyRate(euWine?.[2]).adValorem === null, 'euTariffs.json: CN 22051090 specific duty must not be treated as ad valorem');

// --- IMF World Economic Outlook context -------------------------------------
// Projections are context only; every series must carry its year, unit and
// WEO edition, and cover enough countries to be useful.

const outlook = await readJson('outlook.json');
{
  const { ok, issues } = validateDataset(outlookFileSchema, outlook);
  check(ok, `outlook.json schema violations: ${issues.slice(0, 5).join('; ')}`);
}
const outlookCountries = outlook.countries ?? {};
const outlookIds = Object.keys(outlookCountries);
check(Boolean(outlook.generatedAt) && Number.isFinite(Date.parse(outlook.generatedAt)), 'outlook.json is missing a valid generatedAt');
check(/World Economic Outlook/i.test(outlook.source?.name ?? ''), 'outlook.json is missing the IMF WEO source name');
check(Boolean(outlook.source?.edition) && /(January|April|July|October)\s+\d{4}/.test(outlook.source.edition), 'outlook.json is missing the WEO edition');
check(/^https:\/\//.test(outlook.source?.url ?? ''), 'outlook.json is missing the WEO source url');
check(Number.isInteger(outlook.forecastFrom) && Number.isInteger(outlook.baseYear) && outlook.forecastFrom > outlook.baseYear, 'outlook.json has invalid base/forecast years');
check(outlookIds.length >= 170, `outlook.json: only ${outlookIds.length} countries with WEO data`);
const outlookIndicatorKeys = (outlook.indicators ?? []).map((indicator) => indicator.key);
for (const key of ['growth', 'inflation', 'debt', 'fiscalBalance', 'currentAccount', 'gdp', 'gdpPerCapitaPpp', 'population']) {
  check(outlookIndicatorKeys.includes(key), `outlook.json is missing the ${key} indicator`);
}
let outlookWithForecast = 0;
for (const [iso, entry] of Object.entries(outlookCountries)) {
  check(/^[A-Z]{3}$/.test(iso), `outlook.json: malformed ISO3 "${iso}"`);
  check(entry && typeof entry === 'object', `outlook.json: ${iso} has no indicator object`);
  for (const [key, series] of Object.entries(entry ?? {})) {
    check(outlookIndicatorKeys.includes(key), `outlook.json: ${iso} carries unknown indicator "${key}"`);
    check(Array.isArray(series) && series.length > 0, `outlook.json: ${iso}.${key} has no observations`);
    for (const point of series ?? []) {
      check(Array.isArray(point) && Number.isInteger(point[0]) && Number.isFinite(point[1]), `outlook.json: ${iso}.${key} has a malformed point`);
    }
  }
  if (entry.growth?.some(([year]) => year >= outlook.forecastFrom)) outlookWithForecast += 1;
}
check(outlookWithForecast >= 160, `outlook.json: only ${outlookWithForecast} countries with projections from ${outlook.forecastFrom}`);
const outlookSpot = outlookValue(outlook, 'TUR', 'growth', outlook.forecastFrom) ?? outlookValue(outlook, 'TUR', 'growth', outlook.baseYear);
check(outlookSpot !== null && Math.abs(outlookSpot) < 50, 'outlook.json: Türkiye growth projection missing or implausible');
const outlookGdp = outlookValue(outlook, 'DEU', 'gdp', outlook.forecastFrom);
check(outlookGdp !== null && outlookGdp > 1000, 'outlook.json: Germany GDP level missing or implausible');

// --- UN Comtrade goods trade ------------------------------------------------
// Per-reporter files are generated from the UN Comtrade public preview API.
// Values must be positive USD amounts tied to real country partners, and the
// reporter set must be broad enough for a global product.

const TRADE_DIR = path.join(DATA_DIR, 'trade');
const tradeIndex = await readJson('trade/index.json');
{
  const { ok, issues } = validateDataset(tradeIndexSchema, tradeIndex);
  check(ok, `trade/index.json schema violations: ${issues.slice(0, 5).join('; ')}`);
}
check(Boolean(tradeIndex.generatedAt) && Number.isFinite(Date.parse(tradeIndex.generatedAt)), 'trade/index.json is missing a valid generatedAt');
check(/UN Comtrade/i.test(tradeIndex.source?.name ?? ''), 'trade/index.json is missing the UN Comtrade source name');
check(/^https:\/\//.test(tradeIndex.source?.url ?? ''), 'trade/index.json is missing the UN Comtrade source url');
check(Number.isInteger(tradeIndex.reporters) && tradeIndex.reporters >= 150, `trade/index.json: only ${tradeIndex.reporters} reporters`);
check(Array.isArray(tradeIndex.available) && tradeIndex.available.length === tradeIndex.reporters, 'trade/index.json: missing available reporter manifest');
const tradeFiles = (await fs.readdir(TRADE_DIR)).filter((file) => file.endsWith('.json') && file !== 'index.json');
check(tradeFiles.length === tradeIndex.reporters, `trade: ${tradeFiles.length} files but index says ${tradeIndex.reporters} reporters`);
let tradeEntries = 0;
let tradeReportersWithBilateral = 0;
for (const file of tradeFiles) {
  const iso = file.slice(0, -5);
  check(scoredIds.has(iso), `trade/${file}: reporter is not a country in the risk dataset`);
  const trade = JSON.parse(await fs.readFile(path.join(TRADE_DIR, file), 'utf8'));
  check(Number.isInteger(trade.year) && trade.year >= 2023 && trade.year <= 2025, `trade/${file}: invalid year`);
  check(Number.isFinite(trade.world?.exports) && trade.world.exports > 0, `trade/${file}: invalid world exports`);
  check(Number.isFinite(trade.world?.imports) && trade.world.imports > 0, `trade/${file}: invalid world imports`);
  const flows = [0, 0];
  for (const [index, flow] of ['exports', 'imports'].entries()) {
    for (const [partner, value] of Object.entries(trade[flow] ?? {})) {
      check(/^[A-Z]{3}$/.test(partner) && partner !== iso, `trade/${file}: malformed partner "${partner}"`);
      check(scoredIds.has(partner), `trade/${file}: partner ${partner} is not in the country dataset`);
      check(Number.isFinite(value) && value > 0, `trade/${file}: ${flow}.${partner} is not a positive USD amount`);
      flows[index] += 1;
    }
  }
  tradeEntries += flows[0] + flows[1];
  if (flows[0] > 0 && flows[1] > 0) tradeReportersWithBilateral += 1;
}
check(tradeFiles.includes('TUR.json'), 'trade: missing Türkiye reporter file');
check(tradeFiles.includes('DEU.json'), 'trade: missing Germany reporter file');
check(tradeReportersWithBilateral >= 120, `trade: only ${tradeReportersWithBilateral} reporters have both export and import partner rows`);
check(tradeEntries >= 10000, `trade: only ${tradeEntries} bilateral flow entries`);
const turTrade = JSON.parse(await fs.readFile(path.join(TRADE_DIR, 'TUR.json'), 'utf8'));
check(turTrade.world?.exports > 1e11 || turTrade.world?.imports > 1e11, 'trade/TUR.json: world trade totals implausibly small');

if (failures.length > 0) {
  console.error(`[verify] ${failures.length} problem(s) found:`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(
  `[verify] ok: ${scored.length} scored countries, ${(matchRatio * 100).toFixed(1)}% of polygons joined, ${mapLocated}/${scored.length} map-located, ${htsEntries.length} US and ${euEntries.length} EU tariff lines, ${outlookIds.length} IMF WEO countries, ${tradeFiles.length} UN Comtrade reporters`,
);
