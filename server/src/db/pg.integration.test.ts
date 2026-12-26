/**
 * Integration tests for the Postgres repositories against a real
 * PostgreSQL wire protocol (PGlite over a TCP socket, dataDir on
 * disk). Gated by GLORISK_INTEGRATION_PG=1 so the default unit suite
 * stays fast; run with `npm run test:integration`.
 *
 * Covers: confirmed-import persistence, strict-failure history,
 * duplicate-import races, cross-organization isolation under RLS,
 * and restart persistence (full engine stop/start on the same dataDir).
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { confirmImport, previewImport } from '../modules/ingestion/service.js';
import { createMemoryRepositories } from './memory.js';
import { createPgRepositories } from './pg.js';
import type { GlobalRepo } from './types.js';

const USER_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const USER_C = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const ORG1 = '11111111-1111-1111-1111-111111111111';
const ORG2 = '22222222-2222-2222-2222-222222222222';

const describePg =
  process.env.GLORISK_INTEGRATION_PG || process.argv.some((arg) => arg.includes('pg.integration'))
    ? describe
    : describe.skip;

const stubGlobal: GlobalRepo = {
  async listMarkets() { return []; },
  async getMarket() { return null; },
  async listDatasetVersions() { return []; },
  async getOutlook() { return null; },
  async latestOutlookValues() { return new Map(); },
  async getTrade() { return null; },
  async searchTariffs() { return []; },
};

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const readRepo = (rel: string) => readFile(path.join(rootDir, rel), 'utf8');

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

interface Engine {
  db: PGlite;
  socket: PGLiteSocketServer;
  port: number;
}

async function bootEngine(dataDir: string, applySchema: boolean): Promise<Engine> {
  const db = new PGlite({ dataDir });
  await db.waitReady;
  if (applySchema) {
    await db.exec(await readRepo('supabase/tests/_local_stubs.sql'));
    await db.exec(await readRepo('supabase/migrations/20261226120000_core_schema.sql'));
    await db.exec(await readRepo('supabase/migrations/20261226120100_rls_policies.sql'));
    await db.exec(await readRepo('supabase/migrations/20261226120200_imports_and_constraints.sql'));
    await db.exec(`
      insert into auth.users (id, raw_user_meta_data) values
        ('${USER_A}', '{"name":"Owner A"}'),
        ('${USER_B}', '{"name":"Analyst B"}'),
        ('${USER_C}', '{"name":"Owner C"}');
      insert into public.organizations (id, name, slug) values
        ('${ORG1}', 'Acme Export', 'acme-export'),
        ('${ORG2}', 'Beta Distribution', 'beta');
      insert into public.memberships (org_id, user_id, role) values
        ('${ORG1}', '${USER_A}', 'owner'),
        ('${ORG1}', '${USER_B}', 'analyst'),
        ('${ORG2}', '${USER_C}', 'owner');
      insert into public.markets (iso3, iso2, name, region) values
        ('TUR', 'TR', 'Türkiye', 'Europe & Central Asia'),
        ('DEU', 'DE', 'Germany', 'Europe & Central Asia');
    `);
  }
  const port = await freePort();
  const socket = new PGLiteSocketServer({ db, port, host: '127.0.0.1', maxConnections: 10 });
  await socket.start();
  return { db, socket, port };
}

describePg('postgres repositories (integration)', () => {
  let dataDir: string;
  let engine: Engine;
  let client: ReturnType<typeof postgres>;
  const base = createMemoryRepositories(stubGlobal);
  const reposFor = (userId: string) => createPgRepositories(client, userId, base);
  let firstPreviewId = '';
  const firstCsv = 'sku,name\nW-1,Widget\nW-2,,NoName\nW-1,Widget Again';

  beforeAll(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'glorisk-pgtest-'));
    engine = await bootEngine(dataDir, true);
    client = postgres(`postgres://postgres@127.0.0.1:${engine.port}/postgres`, { max: 5, idle_timeout: 2 });
  }, 180_000);

  afterAll(async () => {
    await client?.end().catch(() => {});
    await engine?.socket.stop().catch(() => {});
    await engine?.db.close().catch(() => {});
    if (dataDir) await rm(dataDir, { recursive: true, force: true }).catch(() => {});
  }, 120_000);

  it('confirmed product import persists and records history', async () => {
    const reposB = reposFor(USER_B);
    const csv = firstCsv;
    const preview = await previewImport(reposB, ORG1, 'products', csv);
    expect(preview.validCount).toBe(1);
    expect(preview.invalidCount).toBe(1);
    firstPreviewId = preview.previewId;

    const result = await confirmImport(reposB, USER_B, ORG1, 'products', csv, undefined, preview.previewId, 'partial');
    expect(result.imported['products']).toBe(1);
    expect(result.errors).toHaveLength(1);

    const reposA = reposFor(USER_A);
    const products = await reposA.catalog.listProducts(ORG1);
    expect(products.map((p) => p.sku)).toEqual(['W-1']);

    const history = await reposA.imports.listByOrg(ORG1);
    const row = history.find((i) => i.previewId === firstPreviewId);
    expect(row?.status).toBe('completed');
    expect(row?.importedCounts['products']).toBe(1);
    expect(row?.errors).toHaveLength(1);
  }, 120_000);

  it('cross-org reads are empty and raw RLS hides org1 rows from org2 user', async () => {
    const reposC = reposFor(USER_C);
    expect(await reposC.catalog.listProducts(ORG1)).toHaveLength(0);

    const count = await client.begin(async (tx) => {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: USER_C, role: 'authenticated' })}, true)`;
      await tx.unsafe('set local role authenticated');
      const [row] = await tx`select count(*)::int as n from public.products`;
      return Number(row?.n ?? 0);
    });
    expect(count).toBe(0);
  }, 120_000);

  it('strict failure is persisted with its invalid rows and writes nothing', async () => {
    const reposB = reposFor(USER_B);
    const csv = 'sku,name\nW-BAD,';
    const preview = await previewImport(reposB, ORG1, 'products', csv);
    await expect(
      confirmImport(reposB, USER_B, ORG1, 'products', csv, undefined, preview.previewId, 'strict'),
    ).rejects.toMatchObject({ status: 422 });

    const record = await reposB.imports.getByPreviewId(ORG1, preview.previewId);
    expect(record?.status).toBe('failed');
    expect(record?.errors).toHaveLength(1);
    expect(await reposB.catalog.findProductBySku(ORG1, 'W-BAD')).toBeNull();
  }, 120_000);

  it('concurrent confirmation of the same preview cannot duplicate products', async () => {
    const reposB = reposFor(USER_B);
    const csv = 'sku,name\nC-1,Concurrent One\nC-2,Concurrent Two';
    const preview = await previewImport(reposB, ORG1, 'products', csv);
    const outcomes = await Promise.allSettled([
      confirmImport(reposB, USER_B, ORG1, 'products', csv, undefined, preview.previewId, 'strict'),
      confirmImport(reposB, USER_B, ORG1, 'products', csv, undefined, preview.previewId, 'strict'),
    ]);
    const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
    expect(fulfilled.length).toBe(1);
    const c1 = await reposB.catalog.findProductBySku(ORG1, 'C-1');
    const all = await reposB.catalog.listProducts(ORG1);
    expect(c1).not.toBeNull();
    expect(all.filter((p) => p.sku === 'C-1')).toHaveLength(1);
    expect(all.filter((p) => p.sku === 'C-2')).toHaveLength(1);
  }, 120_000);

  it('re-confirming a completed preview conflicts instead of duplicating', async () => {
    const reposB = reposFor(USER_B);
    await expect(
      confirmImport(reposB, USER_B, ORG1, 'products', firstCsv, undefined, firstPreviewId, 'partial'),
    ).rejects.toMatchObject({ status: 409 });
    const products = await reposB.catalog.listProducts(ORG1);
    expect(products.filter((p) => p.sku === 'W-1')).toHaveLength(1);
  }, 120_000);

  it('data survives a full engine restart on the same dataDir', async () => {
    await client.end();
    await engine.socket.stop();
    await engine.db.close();

    engine = await bootEngine(dataDir, false);
    client = postgres(`postgres://postgres@127.0.0.1:${engine.port}/postgres`, { max: 5, idle_timeout: 2 });
    const reposA = reposFor(USER_A);
    const skus = (await reposA.catalog.listProducts(ORG1)).map((p) => p.sku).sort();
    expect(skus).toContain('W-1');
    const history = await reposA.imports.listByOrg(ORG1);
    expect(history.some((i) => i.previewId === firstPreviewId && i.status === 'completed')).toBe(true);
  }, 180_000);
});
