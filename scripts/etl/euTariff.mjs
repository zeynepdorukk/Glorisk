/**
 * Builds the EU tariff slice of the dataset from the Combined Nomenclature
 * published in the Official Journal (EUR-Lex Cellar).
 *
 * The schedule is Annex I to Regulation (EEC) No 2658/87. Commission
 * Implementing Regulation (EU) 2025/1926 amends that annex to set out the 2026
 * Combined Nomenclature, applicable from 1 January 2026. One XHTML fetch gives
 * every CN8 line with its description, conventional (erga omnes / MFN) duty
 * expression and supplementary unit.
 *
 * Two things are deliberately kept out of the arithmetic:
 *   - Türkiye-origin preferential treatment under the EU-Türkiye Customs Union
 *     is not in this schedule (it varies by product and separate arrangements
 *     cover agriculture);
 *   - anti-dumping/countervailing duties, tariff quotas, suspensions and
 *     entry-price or seasonal conditions are not folded into a single rate.
 *     Cells whose duty lives in a footnote keep that footnote as a note.
 *
 * The packaged JSON carries the source, legal act and retrieval date. verify.mjs
 * refuses to publish an empty or malformed export.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseEuDutyRate } from '../../src/lib/dutyRate.js';
import { preserveOnFailure, writeJsonAtomic } from './resilient.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT_FILE = path.join(ROOT, 'public', 'data', 'euTariffs.json');

const CELEX = '32025R1926';
const FETCH_URL = `https://publications.europa.eu/resource/celex/${CELEX}`;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MIN_DOCUMENT_CHARS = 1_000_000;
const MAX_DOCUMENT_CHARS = 60_000_000;
const DESCRIPTION_LIMIT = 320;

export const EU_SOURCE = {
  name: 'Combined Nomenclature 2026 (Annex I to Council Regulation (EEC) No 2658/87, as amended by Commission Implementing Regulation (EU) 2025/1926)',
  url: 'https://eur-lex.europa.eu/eli/reg_impl/2025/1926/oj',
  celex: CELEX,
  appliesFrom: '2026-01-01',
  coverage: 'EU conventional (erga omnes / MFN) customs duty rates at CN8 level with supplementary units.',
  caveat:
    'Conventional EU rates only. They are not the Türkiye-origin preferential rates under the EU-Türkiye Customs Union, and anti-dumping or countervailing duties, tariff quotas, suspensions and entry-price or seasonal conditions are not applied. Footnote conditions on a duty cell are stored as notes. Verify the applicable rate in Access2Markets / TARIC.',
  lookup: {
    name: 'Access2Markets',
    url: 'https://trade.ec.europa.eu/access-to-markets/en/results?product={code}&origin={origin}&destination={destination}',
    home: 'https://trade.ec.europa.eu/access-to-markets/en/home',
  },
};

const log = (...parts) => console.log('[eu]', ...parts);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Decodes the OJ table cell HTML into readable plain text. */
function decodeHtml(text) {
  return String(text ?? '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(?:p|tr|div|li)>/gi, ' ')
    .replace(/<\/?(?:span|i|b|em|strong|sup|sub)\b[^>]*>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|[\u00a0]/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/[\u00ad\u200b]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')');
}

const FOOTNOTE_REF = /\(\s*\d+\s*\)/g;

const cleanDescription = (raw) =>
  decodeHtml(raw)
    .replace(FOOTNOTE_REF, ' ')
    .replace(/^((?:[–—−-]\s*)+)/, '')
    .replace(/\s+/g, ' ')
    .replace(/:\s*$/, '')
    .replace(/\s+([,.;])/g, '$1')
    .trim();

const dashDepth = (raw) => {
  const match = decodeHtml(raw).match(/^((?:[–—−-]\s*)+)/);
  return match ? (match[1].match(/[–—−-]/g) ?? []).length : 0;
};

/**
 * Keeps the root heading and the line's own description, filling the space
 * between them with the intermediate levels that fit. The leaf text is never
 * cut off, so keyword search finds the product that distinguishes the line.
 */
function composeDescription(levels, limit = DESCRIPTION_LIMIT) {
  const chain = levels.filter(Boolean).filter((part, index, all) => index === 0 || part !== all[index - 1]);
  if (chain.length === 0) return '';
  const separator = ' › ';
  if (chain.length === 1) return chain[0].slice(0, limit);
  const full = chain.join(separator);
  if (full.length <= limit) return full;

  let root = chain[0];
  const leaf = chain[chain.length - 1];
  const middle = chain.slice(1, -1);
  if (root.length > 110) root = `${root.slice(0, 109).trimEnd()}…`;

  // Closest ancestors get priority, but enough room is reserved for the leaf.
  const minLeaf = Math.min(leaf.length, 130);
  const kept = [];
  let beforeLeaf = root.length;
  for (let index = middle.length - 1; index >= 0; index -= 1) {
    const segment = middle[index];
    const added = separator.length + segment.length;
    if (beforeLeaf + added + separator.length + minLeaf <= limit) {
      kept.unshift(segment);
      beforeLeaf += added;
    }
  }
  const leafRoom = limit - beforeLeaf - separator.length;
  const leafPart = leaf.length <= leafRoom ? leaf : `${leaf.slice(0, Math.max(20, leafRoom - 1)).trimEnd()}…`;
  return [root, ...kept, leafPart].join(separator);
}

/** Footnote definitions are anchored by `id="ntrN-..."`; each runs to the next one. */
export function extractFootnotes(html) {
  const anchors = [...html.matchAll(/<a\s+id="ntr(\d+)-[^"]*"[^>]*>[\s\S]*?<\/a>/g)];
  const notes = new Map();
  for (let index = 0; index < anchors.length; index += 1) {
    const match = anchors[index];
    const start = match.index + match[0].length;
    const end = index + 1 < anchors.length ? anchors[index + 1].index : Math.min(html.length, start + 4000);
    const text = decodeHtml(html.slice(start, end));
    if (text && !notes.has(match[1])) notes.set(match[1], text);
  }
  return notes;
}

function scheduleBounds(html) {
  const starts = [...html.matchAll(/PART\s+TWO/g)].map((match) => match.index);
  const ends = [...html.matchAll(/PART\s+THREE/g)].map((match) => match.index);
  for (const start of starts) {
    const end = ends.find((position) => position > start);
    if (end && end - start > 1_000_000 && /CHAPTER\s+1\b/.test(html.slice(start, start + 120_000))) {
      return { start, end };
    }
  }
  return null;
}

const isCodeCell = (text) => /^\d{4}(?: \d{2}){0,2}$/.test(text);
const isCnHeader = (cells) =>
  cells.length === 4 &&
  /^CN code$/i.test(cells[0]) &&
  /^Description$/i.test(cells[1]) &&
  /^Conventional rate of duty \(%\)$/i.test(cells[2]) &&
  /^Supplementary unit$/i.test(cells[3]);
const isOtherHeader = (cells) =>
  /^(?:Code|Order No|CN code ex)$/i.test(cells[0]) && !/^CN code$/i.test(cells[0] ?? '');

/**
 * Parses the Annex I schedule from the OJ XHTML into compact CN8 rows:
 * [code, description, conventional rate, supplementary unit, note?].
 */
export function parseEuSchedule(html) {
  const bounds = scheduleBounds(html);
  if (!bounds) throw new Error('could not locate the Combined Nomenclature schedule (Part Two)');
  const schedule = html.slice(bounds.start, bounds.end);
  const footnotes = extractFootnotes(html);

  const entries = [];
  const missingFootnotes = new Set();
  const stack = [];
  let inCn = false;
  let chapterTables = 0;
  const stats = { rows: 0, headings: 0, subheadings: 0 };

  for (const row of schedule.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/g)].map((cell) => decodeHtml(cell[1]));
    if (cells.length < 2) continue;

    if (isCnHeader(cells)) {
      inCn = true;
      chapterTables += 1;
      stack.length = 0;
      continue;
    }
    if (isOtherHeader(cells)) {
      inCn = false;
      continue;
    }
    if (!inCn || cells.length !== 4) continue;

    const [rawCode, rawDescription, rawRate, rawUnit] = cells;
    const code = rawCode.replace(/ /g, '');
    const codeRow = isCodeCell(rawCode);
    const blankRow = rawCode === '';
    if (!codeRow && !blankRow) continue;

    const description = cleanDescription(rawDescription);
    if (!description) continue;
    const depth = dashDepth(rawDescription);
    if (blankRow && depth === 0) continue;

    stack[depth] = description;
    stack.length = depth + 1;

    if (!codeRow) continue;
    if (code.length === 4) {
      stats.headings += 1;
      continue;
    }
    if (code.length === 6) {
      stats.subheadings += 1;
      continue;
    }
    if (code.length !== 8) continue;
    stats.rows += 1;

    const refs = [...new Set([...rawRate.matchAll(/\(\s*(\d+)\s*\)/g)].map((match) => match[1]))];
    const rateRaw = rawRate.replace(FOOTNOTE_REF, ' ').replace(/\s+/g, ' ').trim();
    const noteParts = [];
    for (const ref of refs) {
      const note = footnotes.get(ref);
      if (note) {
        if (!noteParts.includes(note)) noteParts.push(note);
      } else {
        missingFootnotes.add(ref);
      }
    }

    let units = rawUnit.replace(FOOTNOTE_REF, ' ').replace(/\s+/g, ' ').trim();
    if (/^[—–-]+$/.test(units)) units = '';

    const entry = [code, composeDescription(stack), rateRaw, units];
    if (noteParts.length > 0) entry.push(noteParts.join(' | '));
    entries.push(entry);
  }

  return { entries, footnotes, missingFootnotes, chapterTables, stats };
}

async function fetchDocument({ attempts = 4 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(FETCH_URL, {
        redirect: 'follow',
        headers: {
          accept: 'application/xhtml+xml,text/html;q=0.9,*/*;q=0.8',
          'accept-language': 'en',
          'user-agent': USER_AGENT,
        },
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const html = await response.text();
      if (html.length < MIN_DOCUMENT_CHARS) throw new Error(`unexpectedly short document (${html.length} chars)`);
      if (html.length > MAX_DOCUMENT_CHARS) throw new Error(`document too large (${html.length} chars)`);
      return html;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await sleep(1500 * 2 ** (attempt - 1));
    }
  }
  throw new Error(`EUR-Lex fetch failed: ${lastError?.message}`);
}

export async function buildEuTariffs() {
  log(`fetching CELEX ${CELEX} from EUR-Lex Cellar`);
  const html = await fetchDocument();
  const { entries, missingFootnotes, chapterTables, stats } = parseEuSchedule(html);

  if (chapterTables < 90) throw new Error(`only ${chapterTables} CN chapter tables found`);
  if (missingFootnotes.size > 0) throw new Error(`unresolved footnotes: ${[...missingFootnotes].join(', ')}`);
  if (entries.length < 9000) throw new Error(`only ${entries.length} CN8 lines parsed`);

  const kinds = {};
  for (const entry of entries) {
    const parsed = parseEuDutyRate(entry[2]);
    const kind = entry[2] === '' && entry[4] ? 'note' : parsed.kind;
    kinds[kind] = (kinds[kind] ?? 0) + 1;
    if (kind === 'unparsed') log('unparsed rate:', entry[0], JSON.stringify(entry[2]));
  }

  const payload = {
    generatedAt: new Date().toISOString(),
    source: EU_SOURCE,
    entries,
  };
  await writeJsonAtomic(OUT_FILE, payload);
  log(
    `chapters ${chapterTables}, headings ${stats.headings}, subheadings ${stats.subheadings}, CN8 lines ${entries.length}`,
  );
  log('rate kinds:', JSON.stringify(kinds));
  log(`wrote ${entries.length} lines to public/data/euTariffs.json (${(JSON.stringify(payload).length / 1024 / 1024).toFixed(2)} MB)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { preserved } = await preserveOnFailure('EU CN 2026 tariffs', OUT_FILE, () => buildEuTariffs());
  if (preserved) log('keeping the previous euTariffs.json vintage; the refresh continues without new EU tariff lines');
}
