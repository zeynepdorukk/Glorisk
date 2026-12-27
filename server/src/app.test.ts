import { beforeAll, describe, expect, it } from 'vitest';

import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { decryptSecret } from './crypto.js';
import { createMemoryRepositories } from './db/memory.js';
import type { GlobalRepo, MarketSummary } from './db/types.js';
import type { AiProvider } from './modules/ai/provider.js';

const USER_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const USER_C = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const USER_D = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
const USER_E = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
const USER_F = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

const MARKETS: MarketSummary[] = [
  { iso3: 'TUR', iso2: 'TR', name: 'Türkiye', region: 'Europe & Central Asia', incomeLevel: 'Upper middle income', score: 61, band: 'high', grade: 'D', rank: 51, percentile: 76, confidence: 'high', trajectory: [[2015, 52.3], [2025, 65]] },
  { iso3: 'DEU', iso2: 'DE', name: 'Germany', region: 'Europe & Central Asia', incomeLevel: 'High income', score: 20, band: 'low', grade: 'B', rank: 180, percentile: 15, confidence: 'high', trajectory: [] },
  { iso3: 'FRA', iso2: 'FR', name: 'France', region: 'Europe & Central Asia', incomeLevel: 'High income', score: 25, band: 'low', grade: 'B', rank: 160, percentile: 24, confidence: 'high', trajectory: [] },
  { iso3: 'USA', iso2: 'US', name: 'United States', region: 'North America', incomeLevel: 'High income', score: 30, band: 'medium', grade: 'C', rank: 140, percentile: 33, confidence: 'high', trajectory: [] },
];

const GDP_PER_CAPITA: Record<string, number> = { TUR: 40000, DEU: 60000, FRA: 50000, USA: 70000 };
const POPULATION: Record<string, number> = { TUR: 85, DEU: 84, FRA: 68, USA: 335 };

const stubGlobal: GlobalRepo = {
  async listMarkets({ region, query }) {
    let out = MARKETS;
    if (region) out = out.filter((m) => m.region === region);
    if (query) out = out.filter((m) => m.name.toLowerCase().includes(query.toLowerCase()) || m.iso3.toLowerCase().includes(query.toLowerCase()));
    return out;
  },
  async getMarket(iso3) {
    return MARKETS.find((m) => m.iso3 === iso3.toUpperCase()) ?? null;
  },
  async listDatasetVersions() {
    return [{ source: 'imf-weo', vintage: 'October 2026', retrievedAt: '2026-12-26T00:00:00Z', generatedAt: '2026-12-26T00:00:00Z' }];
  },
  async getOutlook(iso3) {
    if (!MARKETS.some((m) => m.iso3 === iso3.toUpperCase())) return null;
    return {
      iso3: iso3.toUpperCase(),
      edition: 'October 2026',
      baseYear: 2025,
      forecastFrom: 2026,
      indicators: [{ key: 'growth', label: 'Real GDP growth', unit: '%', kind: 'flow', points: [[2025, 3.1], [2026, 3.4]] }],
    };
  },
  async latestOutlookValues(key) {
    if (key === 'gdpPerCapitaPpp') return new Map(Object.entries(GDP_PER_CAPITA));
    if (key === 'population') return new Map(Object.entries(POPULATION));
    return new Map();
  },
  async getTrade(iso3) {
    if (iso3.toUpperCase() !== 'TUR') return null;
    return {
      iso3: 'TUR',
      year: 2024,
      worldExports: 1000,
      worldImports: 2000,
      topExports: [{ partnerIso3: 'DEU', valueUsd: 300, sharePct: 30 }],
      topImports: [{ partnerIso3: 'USA', valueUsd: 500, sharePct: 25 }],
    };
  },
  async searchTariffs({ query, limit }) {
    return [{ code: '6109', description: `T-shirt ${query}`, rateText: '12%', adValoremRate: 0.12, units: 'kg' }].slice(0, limit);
  },
};

const config = loadConfig({
  NODE_ENV: 'test',
  ALLOW_DEV_AUTH: '1',
  AI_PROVIDER: 'fake',
  ENCRYPTION_KEY: Buffer.from('0123456789abcdef0123456789abcdef').toString('base64'),
});
const repos = createMemoryRepositories(stubGlobal);
const app = createApp({ config, repos });

const headersFor = (userId: string, orgId?: string, role?: string) => {
  const headers: Record<string, string> = { 'x-dev-user-id': userId };
  if (orgId) headers['x-dev-org-id'] = orgId;
  if (role) headers['x-dev-role'] = role;
  return headers;
};

async function req(path: string, init: { method?: string; user?: string; orgId?: string; role?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { ...(init.user ? headersFor(init.user, init.orgId, init.role) : {}) };
  let body: string | undefined;
  if (init.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(init.body);
  }
  return app.request(path, { method: init.method ?? (body ? 'POST' : 'GET'), headers, body });
}

let org1 = '';
let org2 = '';
let productId = '';
let analysisId = '';
let supplierActionId = '';

beforeAll(async () => {
  const created = await req('/v1/orgs', { user: USER_A, role: 'owner', body: { name: 'Acme Export' } });
  expect(created.status).toBe(201);
  org1 = ((await created.json()) as { org: { id: string } }).org.id;

  const created2 = await req('/v1/orgs', { user: USER_C, role: 'owner', body: { name: 'Beta Distribution' } });
  org2 = ((await created2.json()) as { org: { id: string } }).org.id;

  for (const [userId, role] of [[USER_B, 'analyst'], [USER_D, 'viewer'], [USER_E, 'admin'], [USER_F, 'viewer']] as const) {
    const res = await req(`/v1/orgs/${org1}/members`, { user: USER_A, orgId: org1, role: 'owner', body: { userId, role } });
    expect(res.status).toBe(201);
  }
});

describe('platform basics', () => {
  it('health endpoint reports ok without auth', async () => {
    const res = await req('/health');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { status: string }).status).toBe('ok');
  });

  it('unknown route returns the structured error shape', async () => {
    const res = await req('/v1/does-not-exist');
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: { code: string; requestId: string } };
    expect(body.error.code).toBe('not_found');
    expect(body.error.requestId).toBeTruthy();
  });

  it('rejects unauthenticated org creation', async () => {
    const res = await app.request('/v1/orgs', { method: 'POST', body: JSON.stringify({ name: 'Nope' }), headers: { 'content-type': 'application/json' } });
    expect(res.status).toBe(401);
  });

  it('validates request bodies with zod issues', async () => {
    const res = await req('/v1/orgs', { user: USER_A, role: 'owner', body: {} });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; details: { issues: unknown[] } } };
    expect(body.error.code).toBe('validation_error');
    expect(body.error.details.issues.length).toBeGreaterThan(0);
  });

  it('lists memberships on /me', async () => {
    const res = await req('/me'.replace('/me', '/v1/me'), { user: USER_B, orgId: org1, role: 'analyst' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { memberships: { orgId: string; role: string }[] };
    expect(body.memberships).toContainEqual(expect.objectContaining({ orgId: org1, role: 'analyst' }));
  });
});

describe('glo risk public endpoints', () => {
  it('serves markets and 404s unknown ISO codes', async () => {
    const ok = await req('/v1/markets/TUR');
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { market: { iso3: string; score: number } }).market.score).toBe(61);
    const missing = await req('/v1/markets/XXX');
    expect(missing.status).toBe(404);
    const bad = await req('/v1/markets/TURK');
    expect(bad.status).toBe(400);
  });

  it('serves tariffs with regime validation', async () => {
    const res = await req('/v1/tariffs?regime=hts&q=6109');
    expect(res.status).toBe(200);
    const bad = await req('/v1/tariffs?regime=moon&q=x');
    expect(bad.status).toBe(400);
  });
});

describe('authorization and tenant isolation', () => {
  it('viewer cannot create products, analyst can', async () => {
    const viewerRes = await req(`/v1/orgs/${org1}/products`, {
      user: USER_D, orgId: org1, role: 'viewer', body: { name: 'Viewer Widget', sku: 'W-V' },
    });
    expect(viewerRes.status).toBe(403);

    const analystRes = await req(`/v1/orgs/${org1}/products`, {
      user: USER_B, orgId: org1, role: 'analyst', body: { name: 'Analyst Widget', sku: 'W-1' },
    });
    expect(analystRes.status).toBe(201);
    productId = ((await analystRes.json()) as { product: { id: string } }).product.id;
  });

  it('duplicate SKU in the same org conflicts', async () => {
    const res = await req(`/v1/orgs/${org1}/products`, {
      user: USER_B, orgId: org1, role: 'analyst', body: { name: 'Dupe', sku: 'W-1' },
    });
    expect(res.status).toBe(409);
  });

  it('another org member cannot read this org', async () => {
    const res = await req(`/v1/orgs/${org1}/products`, { user: USER_C, orgId: org2, role: 'owner' });
    expect(res.status).toBe(403);
  });

  it('cross-org product id is not visible under own org path', async () => {
    const res = await req(`/v1/orgs/${org2}/products/${productId}`, { user: USER_C, orgId: org2, role: 'owner' });
    expect(res.status).toBe(404);
  });

  it('cost components can be recorded by analysts', async () => {
    const res = await req(`/v1/orgs/${org1}/products/${productId}/costs`, {
      user: USER_B, orgId: org1, role: 'analyst',
      body: { kind: 'unit_cost', basis: 'per_unit', amount: 12.5 },
    });
    expect(res.status).toBe(201);
  });

  it('admins cannot grant owner, alter an owner, or remove an owner', async () => {
    const escalate = await req(`/v1/orgs/${org1}/members/${USER_E}`, {
      method: 'PATCH', user: USER_E, orgId: org1, role: 'admin', body: { role: 'owner' },
    });
    expect(escalate.status).toBe(403);

    const demoteOwner = await req(`/v1/orgs/${org1}/members/${USER_A}`, {
      method: 'PATCH', user: USER_E, orgId: org1, role: 'admin', body: { role: 'admin' },
    });
    expect(demoteOwner.status).toBe(403);

    const removeOwner = await req(`/v1/orgs/${org1}/members/${USER_A}`, {
      method: 'DELETE', user: USER_E, orgId: org1, role: 'admin',
    });
    expect(removeOwner.status).toBe(403);

    const addOwner = await req(`/v1/orgs/${org1}/members`, {
      user: USER_E, orgId: org1, role: 'admin', body: { userId: USER_C, role: 'owner' },
    });
    expect(addOwner.status).toBe(403);

    const inviteOwner = await req(`/v1/orgs/${org1}/invitations`, {
      user: USER_E, orgId: org1, role: 'admin', body: { email: 'new-owner@example.com', role: 'owner' },
    });
    expect(inviteOwner.status).toBe(403);

    const addAnalyst = await req(`/v1/orgs/${org1}/members`, {
      user: USER_E, orgId: org1, role: 'admin', body: { userId: '99999999-9999-9999-9999-999999999999', role: 'analyst' },
    });
    expect(addAnalyst.status).toBe(201);
  });

  it('viewers may leave; the last owner may not', async () => {
    const lastOwner = await req(`/v1/orgs/${org1}/members/${USER_A}`, {
      method: 'DELETE', user: USER_A, orgId: org1, role: 'owner',
    });
    expect(lastOwner.status).toBe(409);

    const leave = await req(`/v1/orgs/${org1}/members/${USER_F}`, {
      method: 'DELETE', user: USER_F, orgId: org1, role: 'viewer',
    });
    expect(leave.status).toBe(204);
    expect(await repos.orgs.findMembership(org1, USER_F)).toBeNull();
  });
});

describe('profit ai', () => {
  const inputs = { productCost: 15, salePrice: 45, annualUnits: 10000, unitLogistics: 3, annualOperating: 60000, tariff: 0.15, investment: 0 };

  it('calculate matches the shared engine', async () => {
    const res = await req('/v1/profit/calculate', { body: { inputs } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: { entryUnitCost: number } };
    expect(body.result.entryUnitCost).toBeCloseTo(20.25);
  });

  it('market analysis joins income, population and pricing', async () => {
    const res = await req(`/v1/orgs/${org1}/analyses`, {
      user: USER_B, orgId: org1, role: 'analyst',
      body: { marketIso3: 'TUR', segment: 'mainstream', inputs },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { analysis: { id: string; resultPayload: { market: { iso3: string }; income: { tier: string; ratioToWorld: number }; populationSharePct: number } } };
    analysisId = body.analysis.id;
    expect(body.analysis.resultPayload.market.iso3).toBe('TUR');
    expect(body.analysis.resultPayload.income.tier).toBe('middle');
    expect(body.analysis.resultPayload.populationSharePct).toBeGreaterThan(30);
  });
});

describe('approvals workflow', () => {
  it('analyst cannot decide; admin can approve', async () => {
    const createRes = await req(`/v1/orgs/${org1}/actions`, {
      user: USER_B, orgId: org1, role: 'analyst',
      body: { kind: 'supplier_note', payload: { note: 'check alternate supplier' }, productId },
    });
    expect(createRes.status).toBe(201);
    supplierActionId = ((await createRes.json()) as { action: { id: string } }).action.id;

    const selfDecide = await req(`/v1/orgs/${org1}/actions/${supplierActionId}/decide`, {
      user: USER_B, orgId: org1, role: 'analyst', body: { decision: 'approved' },
    });
    expect(selfDecide.status).toBe(403);

    const submit = await req(`/v1/orgs/${org1}/actions/${supplierActionId}/submit`, {
      method: 'POST', user: USER_B, orgId: org1, role: 'analyst',
    });
    expect(submit.status).toBe(200);

    const decide = await req(`/v1/orgs/${org1}/actions/${supplierActionId}/decide`, {
      user: USER_A, orgId: org1, role: 'owner', body: { decision: 'approved' },
    });
    expect(decide.status).toBe(200);
    const decided = ((await decide.json()) as { action: { decidedBy: string | null } }).action;
    expect(decided.decidedBy).toBe(USER_A);
  });

  it('record-only actions execute; connector actions honestly 501', async () => {
    const exec = await req(`/v1/orgs/${org1}/actions/${supplierActionId}/execute`, {
      method: 'POST', user: USER_A, orgId: org1, role: 'owner',
    });
    expect(exec.status).toBe(200);
    expect(((await exec.json()) as { action: { status: string } }).action.status).toBe('executed');

    // reprice stays approved; execution is not available until Phase 3
    const createRes = await req(`/v1/orgs/${org1}/actions`, {
      user: USER_B, orgId: org1, role: 'analyst', body: { kind: 'reprice', payload: { price: 49 } },
    });
    const actionId = ((await createRes.json()) as { action: { id: string } }).action.id;
    await req(`/v1/orgs/${org1}/actions/${actionId}/submit`, { method: 'POST', user: USER_B, orgId: org1, role: 'analyst' });
    await req(`/v1/orgs/${org1}/actions/${actionId}/decide`, {
      user: USER_A, orgId: org1, role: 'owner', body: { decision: 'approved' },
    });
    const execReprice = await req(`/v1/orgs/${org1}/actions/${actionId}/execute`, {
      method: 'POST', user: USER_A, orgId: org1, role: 'owner',
    });
    expect(execReprice.status).toBe(501);
    const after = await req(`/v1/orgs/${org1}/actions/${actionId}`, { user: USER_A, orgId: org1, role: 'owner' });
    expect(((await after.json()) as { action: { status: string } }).action.status).toBe('approved');
  });
});

describe('ai orchestration', () => {
  it('fake provider narrative cites every fact', async () => {
    const res = await req(`/v1/orgs/${org1}/ai/narrative`, {
      user: USER_B, orgId: org1, role: 'analyst',
      body: { facts: [{ id: 'f1', label: 'GDP per capita', value: 40000, source: 'IMF WEO' }] },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: { text: string; provider: string } };
    expect(body.result.text).toContain('[f1]');
    expect(body.result.provider).toBe('fake');
  });

  it('rejects narratives that omit fact citations', async () => {
    const badProvider: AiProvider = {
      name: 'stub',
      model: 'stub-1',
      async complete() {
        return { text: 'No citations here.', citations: [], usage: { promptTokens: 1, completionTokens: 1 }, provider: 'stub', model: 'stub-1' };
      },
    };
    const badRepos = createMemoryRepositories(stubGlobal);
    const badOrg = await badRepos.orgs.createOrgWithOwner({ name: 'Citation Test Org', slug: 'citation-test-org' }, USER_B);
    const badApp = createApp({ config, repos: badRepos, ai: badProvider });
    const res = await badApp.request(`/v1/orgs/${badOrg.id}/ai/narrative`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headersFor(USER_B, badOrg.id, 'analyst') },
      body: JSON.stringify({ facts: [{ id: 'f1', label: 'GDP', value: 1 }] }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('unprocessable');
  });
});

describe('commerce channels and reports', () => {
  it('encrypts marketplace credentials and never returns them', async () => {
    const res = await req(`/v1/orgs/${org1}/channels`, {
      user: USER_A, orgId: org1, role: 'owner',
      body: { kind: 'manual', name: 'Warehouse', accessToken: 'super-secret-token' },
    });
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).not.toContain('super-secret-token');
    expect(text).not.toContain('credentialsEncrypted');

    const channels = await repos.catalog.listChannels(org1);
    const stored = channels.find((c) => c.name === 'Warehouse');
    expect(stored?.credentialsEncrypted).toBeTruthy();
    expect(stored?.credentialsEncrypted).not.toContain('super-secret');
    const decrypted = await decryptSecret(stored!.credentialsEncrypted as string, config.encryptionKey as string);
    expect(decrypted).toBe('super-secret-token');
  });

  it('shopify connect fails honestly with 501', async () => {
    const res = await req(`/v1/orgs/${org1}/channels/shopify/connect`, {
      user: USER_A, orgId: org1, role: 'owner', body: {},
    });
    expect(res.status).toBe(501);
  });

  it('rejects a listing whose variant does not belong to the product', async () => {
    const productRes = await req(`/v1/orgs/${org1}/products`, {
      user: USER_B, orgId: org1, role: 'analyst', body: { name: 'Listing Product', sku: 'LP-1' },
    });
    const product = ((await productRes.json()) as { product: { id: string } }).product;
    const channelRes = await req(`/v1/orgs/${org1}/channels`, {
      user: USER_A, orgId: org1, role: 'owner', body: { kind: 'manual', name: 'Listing Channel' },
    });
    const channel = ((await channelRes.json()) as { channel: { id: string } }).channel;
    const bad = await req(`/v1/orgs/${org1}/listings`, {
      user: USER_B,
      orgId: org1,
      role: 'analyst',
      body: { productId: product.id, variantId: '00000000-0000-0000-0000-000000000001', channelId: channel.id },
    });
    expect(bad.status).toBe(404);
  });

  it('generates and downloads a real Excel report', async () => {
    const create = await req(`/v1/orgs/${org1}/reports`, {
      user: USER_B, orgId: org1, role: 'analyst', body: { analysisId, kind: 'excel' },
    });
    expect(create.status).toBe(201);
    const reportId = ((await create.json()) as { report: { id: string; status: string } }).report.id;

    const download = await req(`/v1/orgs/${org1}/reports/${reportId}/download`, {
      user: USER_D, orgId: org1, role: 'viewer',
    });
    expect(download.status).toBe(200);
    const bytes = new Uint8Array(await download.arrayBuffer());
    expect(bytes[0]).toBe(0x50); // P
    expect(bytes[1]).toBe(0x4b); // K
  });

  it('pdf kind is honestly not implemented yet', async () => {
    const res = await req(`/v1/orgs/${org1}/reports`, {
      user: USER_B, orgId: org1, role: 'analyst', body: { analysisId, kind: 'pdf' },
    });
    expect(res.status).toBe(501);
  });
});
