import { beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../app.js';
import { loadConfig } from '../../config.js';
import { createMemoryRepositories } from '../../db/memory.js';
import type { GlobalRepo } from '../../db/types.js';
import { parseCsv } from './csv.js';

const USER_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const USER_D = 'dddddddd-dddd-dddd-dddd-dddddddddddd';

const stubGlobal: GlobalRepo = {
  async listMarkets() { return []; },
  async getMarket() { return null; },
  async listDatasetVersions() { return []; },
  async getOutlook() { return null; },
  async latestOutlookValues() { return new Map(); },
  async getTrade() { return null; },
  async searchTariffs() { return []; },
};

const config = loadConfig({ NODE_ENV: 'test', ALLOW_DEV_AUTH: '1', AI_PROVIDER: 'fake' });
const repos = createMemoryRepositories(stubGlobal);
const app = createApp({ config, repos });

let orgId = '';

async function req(path: string, init: { method?: string; user?: string; role?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (init.user) {
    headers['x-dev-user-id'] = init.user;
    if (orgId) headers['x-dev-org-id'] = orgId;
    if (init.role) headers['x-dev-role'] = init.role;
  }
  let body: string | undefined;
  if (init.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(init.body);
  }
  return app.request(path, { method: init.method ?? (body ? 'POST' : 'GET'), headers, body });
}

const asAnalyst = { user: USER_B, role: 'analyst' };

beforeAll(async () => {
  const created = await req('/v1/orgs', { user: USER_A, role: 'owner', body: { name: 'Import Co' } });
  orgId = ((await created.json()) as { org: { id: string } }).org.id;
  await req(`/v1/orgs/${orgId}/members`, { user: USER_A, role: 'owner', body: { userId: USER_B, role: 'analyst' } });
  await req(`/v1/orgs/${orgId}/members`, { user: USER_A, role: 'owner', body: { userId: USER_D, role: 'viewer' } });
});

const PRODUCTS_CSV = [
  'SKU,Product Name,Type',
  'W-1,Widget,Tools',
  'W-1,Widget Duplicate,Tools',
  'W-2,,Tools',
  'W-3,"Gadget, Deluxe",Tools',
].join('\n');

describe('csv parser', () => {
  it('handles quoted commas and embedded newlines with physical line numbers', () => {
    const parsed = parseCsv('a,b\n"x\ny",2\n3,4');
    expect(parsed.headers).toEqual(['a', 'b']);
    expect(parsed.rows[0]?.cells[0]).toContain('\n');
    expect(parsed.rows[1]?.lineNumber).toBe(4);
  });
});

describe('products import', () => {
  let previewId = '';

  it('previews with auto-mapping, per-row errors and duplicate detection, writing nothing', async () => {
    const res = await req(`/v1/orgs/${orgId}/imports/preview`, {
      ...asAnalyst,
      body: { dataset: 'products', csvText: PRODUCTS_CSV },
    });
    expect(res.status).toBe(200);
    const { preview } = (await res.json()) as {
      preview: {
        previewId: string; totalRows: number; validCount: number; invalidCount: number; duplicateCount: number;
        map: unknown; mapping: Record<string, string | null>;
        errors: { rowNumber: number; errors: string[] }[]; duplicates: { rowNumber: number; reason: string }[];
        rows: { sku: string }[];
      };
    };
    previewId = preview.previewId;
    expect(preview.totalRows).toBe(4);
    expect(preview.validCount).toBe(2);
    expect(preview.invalidCount).toBe(1);
    expect(preview.errors[0]?.rowNumber).toBe(4);
    expect(preview.errors[0]?.errors.join(' ')).toMatch(/name is required/);
    expect(preview.duplicates).toEqual([expect.objectContaining({ rowNumber: 3, reason: 'duplicate_in_file' })]);
    expect(preview.mapping['sku']).toBe('SKU');

    const products = await repos.catalog.listProducts(orgId);
    expect(products).toHaveLength(0);
  });

  it('strict confirm refuses while invalid rows exist and writes nothing', async () => {
    const res = await req(`/v1/orgs/${orgId}/imports/confirm`, {
      ...asAnalyst,
      body: { dataset: 'products', csvText: PRODUCTS_CSV, previewId, mode: 'strict' },
    });
    expect(res.status).toBe(422);
    expect(await repos.catalog.listProducts(orgId)).toHaveLength(0);
  });

  it('confirm rejects a tampered file (preview mismatch)', async () => {
    const res = await req(`/v1/orgs/${orgId}/imports/confirm`, {
      ...asAnalyst,
      body: { dataset: 'products', csvText: PRODUCTS_CSV.replace('Widget', 'Tampered'), previewId, mode: 'partial' },
    });
    expect(res.status).toBe(422);
  });

  it('partial confirm imports valid rows and reports errors + duplicates', async () => {
    const res = await req(`/v1/orgs/${orgId}/imports/confirm`, {
      ...asAnalyst,
      body: { dataset: 'products', csvText: PRODUCTS_CSV, previewId, mode: 'partial' },
    });
    expect(res.status).toBe(200);
    const { result } = (await res.json()) as { result: { imported: Record<string, number>; errors: unknown[]; duplicates: unknown[] } };
    expect(result.imported['products']).toBe(2);
    expect(result.errors).toHaveLength(1);
    expect(result.duplicates).toHaveLength(1);
    expect(await repos.catalog.listProducts(orgId)).toHaveLength(2);
  });

  it('re-preview after import reports database duplicates', async () => {
    const res = await req(`/v1/orgs/${orgId}/imports/preview`, {
      ...asAnalyst,
      body: { dataset: 'products', csvText: PRODUCTS_CSV },
    });
    const { preview } = (await res.json()) as { preview: { validCount: number; duplicates: { reason: string }[] } };
    expect(preview.validCount).toBe(0);
    expect(preview.duplicates.filter((d) => d.reason === 'exists_in_database')).toHaveLength(2);
  });

  it('viewer cannot preview imports', async () => {
    const res = await req(`/v1/orgs/${orgId}/imports/preview`, {
      user: USER_D, role: 'viewer', body: { dataset: 'products', csvText: PRODUCTS_CSV },
    });
    expect(res.status).toBe(403);
  });

  it('explicit column mapping overrides suggestions; unknown headers are rejected', async () => {
    const csv = 'ref,title\nX-1,Thing';
    const ok = await req(`/v1/orgs/${orgId}/imports/preview`, {
      ...asAnalyst,
      body: { dataset: 'products', csvText: csv, mapping: { sku: 'ref', name: 'title' } },
    });
    expect(ok.status).toBe(200);
    const bad = await req(`/v1/orgs/${orgId}/imports/preview`, {
      ...asAnalyst,
      body: { dataset: 'products', csvText: csv, mapping: { sku: 'nope', name: 'title' } },
    });
    expect(bad.status).toBe(400);
    const unmapped = await req(`/v1/orgs/${orgId}/imports/preview`, {
      ...asAnalyst,
      body: { dataset: 'products', csvText: 'foo,bar\n1,2' },
    });
    expect(unmapped.status).toBe(400);
  });
});

describe('variants, costs, inventory and sales imports', () => {
  it('imports variants referencing existing products and rejects bad JSON attributes per-row', async () => {
    const csv = [
      'product_sku,sku,name,attributes',
      'W-1,V-1,Red,{"color":"red"}',
      'W-1,V-2,Blue,{not json}',
      'W-9,V-3,Ghost,{}',
    ].join('\n');
    const previewRes = await req(`/v1/orgs/${orgId}/imports/preview`, { ...asAnalyst, body: { dataset: 'variants', csvText: csv } });
    const { preview } = (await previewRes.json()) as { preview: { previewId: string; validCount: number; errors: { rowNumber: number; errors: string[] }[] } };
    expect(preview.validCount).toBe(1);
    expect(preview.errors).toHaveLength(2);

    const confirm = await req(`/v1/orgs/${orgId}/imports/confirm`, {
      ...asAnalyst,
      body: { dataset: 'variants', csvText: csv, previewId: preview.previewId, mode: 'partial' },
    });
    expect(confirm.status).toBe(200);
    const w1 = await repos.catalog.findProductBySku(orgId, 'W-1');
    const variants = await repos.catalog.listVariants(orgId, w1?.id as string);
    expect(variants).toHaveLength(1);
    expect(variants[0]?.attributes).toEqual({ color: 'red' });
  });

  it('imports costs and detects database duplicates on re-import', async () => {
    const csv = 'product_sku,kind,basis,amount\nW-1,unit_cost,per_unit,12.50';
    const previewRes = await req(`/v1/orgs/${orgId}/imports/preview`, { ...asAnalyst, body: { dataset: 'costs', csvText: csv } });
    const { preview } = (await previewRes.json()) as { preview: { previewId: string; validCount: number } };
    expect(preview.validCount).toBe(1);
    const confirm = await req(`/v1/orgs/${orgId}/imports/confirm`, {
      ...asAnalyst, body: { dataset: 'costs', csvText: csv, previewId: preview.previewId, mode: 'strict' },
    });
    expect(confirm.status).toBe(200);

    const again = await req(`/v1/orgs/${orgId}/imports/preview`, { ...asAnalyst, body: { dataset: 'costs', csvText: csv } });
    const againBody = (await again.json()) as { preview: { validCount: number; duplicateCount: number } };
    expect(againBody.preview.validCount).toBe(0);
    expect(againBody.preview.duplicateCount).toBe(1);
  });

  it('imports inventory snapshots and sales orders with fee financial lines', async () => {
    const invCsv = 'variant_sku,quantity_on_hand,unit_cost,captured_at\nV-1,100,12.50,2026-01-01T00:00:00Z';
    const invPreview = await (await req(`/v1/orgs/${orgId}/imports/preview`, { ...asAnalyst, body: { dataset: 'inventory', csvText: invCsv } })).json() as { preview: { previewId: string } };
    const invConfirm = await req(`/v1/orgs/${orgId}/imports/confirm`, {
      ...asAnalyst, body: { dataset: 'inventory', csvText: invCsv, previewId: invPreview.preview.previewId, mode: 'strict' },
    });
    expect(invConfirm.status).toBe(200);

    const salesCsv = [
      'external_order_id,ordered_at,channel_kind,product_sku,variant_sku,quantity,unit_price,commission_amount,shipping_amount',
      'ORD-1,2026-01-02T10:00:00Z,manual,W-1,V-1,2,30,3,4',
      'ORD-1,2026-01-02T10:00:00Z,manual,W-3,,1,50,,',
    ].join('\n');
    const salesPreview = await (await req(`/v1/orgs/${orgId}/imports/preview`, { ...asAnalyst, body: { dataset: 'sales', csvText: salesCsv } })).json() as { preview: { previewId: string; validCount: number } };
    expect(salesPreview.preview.validCount).toBe(2);
    const salesConfirm = await req(`/v1/orgs/${orgId}/imports/confirm`, {
      ...asAnalyst, body: { dataset: 'sales', csvText: salesCsv, previewId: salesPreview.preview.previewId, mode: 'strict' },
    });
    expect(salesConfirm.status).toBe(200);
    const { result } = (await salesConfirm.json()) as { result: { imported: Record<string, number> } };
    expect(result.imported['orders']).toBe(1);
    expect(result.imported['order_lines']).toBe(2);
    expect(result.imported['financial_lines']).toBe(2);

    const order = await repos.catalog.findOrderByExternalId(orgId, 'ORD-1');
    expect(order?.channelKind).toBe('manual');
    const lines = await repos.catalog.listOrderLines(orgId, order?.id as string);
    expect(lines).toHaveLength(2);
    const fins = await repos.catalog.listFinancialLines(orgId, lines[0]?.id as string);
    expect(fins.map((f) => f.type).sort()).toEqual(['commission', 'shipping']);

    const again = await req(`/v1/orgs/${orgId}/imports/preview`, { ...asAnalyst, body: { dataset: 'sales', csvText: salesCsv } });
    const againBody = (await again.json()) as { preview: { validCount: number } };
    expect(againBody.preview.validCount).toBe(0);
  });
});
