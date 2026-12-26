import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchTextWithRetry, preserveOnFailure, writeJsonAtomic } from './resilient.mjs';

const realFetch = global.fetch;
afterEach(() => {
  global.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('fetchTextWithRetry', () => {
  it('retries retryable statuses then succeeds', async () => {
    const responses = [
      new Response('busy', { status: 503 }),
      new Response('{"ok":true}', { status: 200 }),
    ];
    global.fetch = vi.fn(async () => responses.shift());
    const { status, text } = await fetchTextWithRetry('https://example.test/x', { baseDelayMs: 1 });
    expect(status).toBe(200);
    expect(text).toContain('"ok"');
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it('does not retry non-retryable statuses', async () => {
    global.fetch = vi.fn(async () => new Response('forbidden', { status: 403 }));
    const { status } = await fetchTextWithRetry('https://example.test/x', { baseDelayMs: 1 });
    expect(status).toBe(403);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('throws after exhausting attempts on network errors', async () => {
    global.fetch = vi.fn(async () => {
      throw new Error('socket reset');
    });
    await expect(fetchTextWithRetry('https://example.test/x', { attempts: 2, baseDelayMs: 1 })).rejects.toThrow(/after 2 attempts/);
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });
});

describe('writeJsonAtomic + preserveOnFailure', () => {
  it('writes parseable JSON and leaves no temp file behind', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'glorisk-etl-'));
    const file = path.join(dir, 'data.json');
    await writeJsonAtomic(file, { a: 1 });
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ a: 1 });
    expect(await fs.readdir(dir)).toEqual(['data.json']);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('preserves the previous file when the build fails', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'glorisk-etl-'));
    const file = path.join(dir, 'data.json');
    await writeJsonAtomic(file, { vintage: 1 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const outcome = await preserveOnFailure('test source', file, async () => {
      throw new Error('upstream down');
    });
    expect(outcome.preserved).toBe(true);
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ vintage: 1 });
    expect(warn).toHaveBeenCalled();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('rethrows when there is no previous file to preserve', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'glorisk-etl-'));
    await expect(
      preserveOnFailure('test source', path.join(dir, 'missing.json'), async () => {
        throw new Error('upstream down');
      }),
    ).rejects.toThrow('upstream down');
    await fs.rm(dir, { recursive: true, force: true });
  });
});
