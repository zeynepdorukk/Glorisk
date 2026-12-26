/**
 * Builds the US tariff slice of the dataset from the USITC HTS export.
 *
 * This is the first real tariff source in the project. It covers one
 * direction - goods entering the United States - because that is the corridor
 * the product starts with and the schedule is published openly. The general
 * (column 1) rate is the one that applies to Turkish goods: Türkiye has no US
 * free-trade agreement, and "special" rates only matter for agreement
 * partners. Chapter 99 (Section 301 and similar additional duties) is
 * excluded, so the app calls this the general rate, not the final duty.
 *
 * Every line carries the source and the retrieval date in hts.json, and
 * verify.mjs refuses to publish an empty or malformed export.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseDutyRate } from '../../src/lib/dutyRate.js';
import { preserveOnFailure, writeJsonAtomic } from './resilient.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT_FILE = path.join(ROOT, 'public', 'data', 'hts.json');

const EXPORT_URL = 'https://hts.usitc.gov/reststop/exportList?from=0101&to=9800&format=JSON&styles=false';
export const HTS_SOURCE = {
  name: 'USITC Harmonized Tariff Schedule',
  url: 'https://hts.usitc.gov',
  coverage: 'Goods entering the United States; general (column 1) rates, chapters 1-97.',
};

const log = (...parts) => console.log('[hts]', ...parts);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clean = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

const RATE_LINE = /^\d{4}(\.\d{2}){2,3}$/;

async function fetchExport({ attempts = 4 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const res = await fetch(EXPORT_URL, {
        headers: { accept: 'application/json', 'user-agent': 'Glorisk data pipeline (https://github.com/zeynepdorukk/Glorisk)' },
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (!Array.isArray(json) || json.length === 0) throw new Error('empty export');
      return json;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await sleep(1000 * 2 ** attempt);
    }
  }
  throw new Error(`USITC HTS export failed: ${lastError?.message}`);
}

/** The heading and subheading a line sits under, so search finds "cotton t-shirt". */
function ancestry(code, byCode) {
  const parts = [];
  const segments = code.split('.');
  for (let length = 1; length < segments.length; length += 1) {
    const ancestor = byCode.get(segments.slice(0, length).join('.'));
    if (ancestor) parts.push(clean(ancestor.description).replace(/:$/, ''));
  }
  return parts;
}

/**
 * Keeps only lines that actually carry a duty and can be looked up by an
 * 8- or 10-digit code: [code, description, general rate, units].
 */
export function compactEntries(raw) {
  const byCode = new Map(raw.map((entry) => [entry.htsno, entry]));
  const lines = raw
    .filter((entry) => RATE_LINE.test(entry.htsno ?? ''))
    .filter((entry) => !/^(98|99)/.test(entry.htsno ?? ''))
    .filter((entry) => clean(entry.general) !== '' && parseDutyRate(entry.general).kind !== 'none');

  return lines.map((entry) => {
    const chain = [...ancestry(entry.htsno, byCode), clean(entry.description)];
    // Drop repeated text such as a subheading restating its heading.
    const description = chain
      .filter((part, index) => part && part !== chain[index - 1])
      .join(' · ')
      .slice(0, 240);
    const units = Array.isArray(entry.units) ? entry.units.join('/') : clean(entry.units);
    return [entry.htsno, description, clean(entry.general), units];
  });
}

export async function buildHts() {
  log('fetching the USITC HTS export');
  const raw = await fetchExport();
  const entries = compactEntries(raw);
  log(`${raw.length} raw entries, ${entries.length} rate lines kept`);

  const payload = {
    generatedAt: new Date().toISOString(),
    source: HTS_SOURCE,
    entries,
  };
  await writeJsonAtomic(OUT_FILE, payload);
  log(`wrote ${entries.length} tariff lines to public/data/hts.json`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { preserved } = await preserveOnFailure('USITC HTS tariffs', OUT_FILE, () => buildHts());
  if (preserved) log('keeping the previous hts.json vintage; the refresh continues without new US tariff lines');
}
