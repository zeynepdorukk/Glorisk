/**
 * Shared resilience helpers for the ETL pipeline.
 *
 * One failing upstream source must never abort the whole refresh or
 * destroy the last good dataset. These helpers provide: bounded
 * retries with exponential backoff and per-attempt timeouts, atomic
 * file writes (temp file + rename, so readers never see a truncated
 * dataset), and preserve-on-failure semantics for single-file
 * outputs.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);

async function backoffMs(response, attempt, baseDelayMs) {
  const retryAfter = Number(response?.headers?.get?.('retry-after'));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter * 1000, 120_000);
  return baseDelayMs * 2 ** (attempt - 1);
}

/**
 * Fetches a URL as text with a per-attempt timeout and bounded
 * retries on network errors, timeouts and retryable HTTP statuses.
 * Returns { status, text } for non-retryable responses so callers can
 * apply their own status handling; only exhausted retries throw.
 */
export async function fetchTextWithRetry(url, { attempts = 3, timeoutMs = 30_000, baseDelayMs = 1000, headers = {} } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { accept: 'application/json', ...headers },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (RETRYABLE_STATUS.has(response.status) && attempt < attempts) {
        await sleep(await backoffMs(response, attempt, baseDelayMs));
        continue;
      }
      return { status: response.status, text: await response.text() };
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await sleep(baseDelayMs * 2 ** (attempt - 1));
    }
  }
  throw new Error(`request failed after ${attempts} attempts: ${url}\n  ${lastError?.message ?? 'unknown error'}`);
}

/** Writes JSON atomically: temp file in the same directory, then rename. */
export async function writeJsonAtomic(filePath, payload) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    await fs.writeFile(tmpPath, JSON.stringify(payload));
    await fs.rename(tmpPath, filePath);
  } catch (error) {
    await fs.unlink(tmpPath).catch(() => {});
    throw error;
  }
}

export async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs `build` for a single-file dataset. If it fails and a previous
 * output exists on disk, the last good vintage is preserved and the
 * failure is downgraded to a warning (returns { preserved: true }).
 * With no previous output the error rethrows — there is nothing to
 * fall back to, and the job should fail loudly.
 */
export async function preserveOnFailure(label, outFile, build) {
  try {
    const result = await build();
    return { preserved: false, result };
  } catch (error) {
    if (await fileExists(outFile)) {
      console.warn(`[etl] ${label} failed; preserving last good dataset at ${outFile}\n  ${error.message}`);
      return { preserved: true, result: null, error };
    }
    throw error;
  }
}
