import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';

import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { createMemoryRepositories } from '../db/memory.js';
import type { GlobalRepo } from '../db/types.js';

const USER_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const USER_D = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
const USER_E = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
const SECRET = 'test-only-hs256-secret-at-least-32-chars';

const stubGlobal: GlobalRepo = {
  async listMarkets() { return []; },
  async getMarket() { return null; },
  async listDatasetVersions() { return []; },
  async getOutlook() { return null; },
  async latestOutlookValues() { return new Map(); },
  async getTrade() { return null; },
  async searchTariffs() { return []; },
};

async function signToken(userId: string, email: string, secret = SECRET, expired = false) {
  const builder = new SignJWT({ email })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setAudience('authenticated')
    .setIssuedAt();
  builder.setExpirationTime(expired ? Math.floor(Date.now() / 1000) - 60 : Math.floor(Date.now() / 1000) + 3600);
  return builder.sign(new TextEncoder().encode(secret));
}

describe('supabase JWT verification', () => {
  const config = loadConfig({ NODE_ENV: 'test', SUPABASE_JWT_SECRET: SECRET });
  const app = createApp({ config, repos: createMemoryRepositories(stubGlobal) });

  it('dev auth is forced off in production config', () => {
    const prod = loadConfig({ NODE_ENV: 'production', ALLOW_DEV_AUTH: '1' });
    expect(prod.allowDevAuth).toBe(false);
  });

  it('accepts a valid HS256 Supabase-style token on /v1/me', async () => {
    const token = await signToken(USER_A, 'owner@example.com');
    const res = await app.request('/v1/me', { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: { id: string; email: string } };
    expect(body.user.id).toBe(USER_A);
    expect(body.user.email).toBe('owner@example.com');
  });

  it('rejects tampered and expired tokens with 401', async () => {
    const tampered = await signToken(USER_A, 'owner@example.com', 'a-different-secret-that-is-also-long-enough');
    const tamperedRes = await app.request('/v1/me', { headers: { authorization: `Bearer ${tampered}` } });
    expect(tamperedRes.status).toBe(401);

    const expired = await signToken(USER_A, 'owner@example.com', SECRET, true);
    const expiredRes = await app.request('/v1/me', { headers: { authorization: `Bearer ${expired}` } });
    expect(expiredRes.status).toBe(401);
  });

  it('ignores dev headers when dev auth is disabled', async () => {
    const res = await app.request('/v1/orgs', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dev-user-id': USER_A, 'x-dev-role': 'owner' },
      body: JSON.stringify({ name: 'Sneaky Org' }),
    });
    expect(res.status).toBe(401);
  });

  it('allows configured browser origins and denies others with CORS headers', async () => {
    const corsConfig = loadConfig({ NODE_ENV: 'test', CORS_ORIGINS: 'https://app.example.test/' });
    const corsApp = createApp({ config: corsConfig, repos: createMemoryRepositories(stubGlobal) });
    const preflight = await corsApp.request('/v1/me', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://app.example.test',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'authorization,content-type',
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('https://app.example.test');
    expect(preflight.headers.get('access-control-allow-headers')?.toLowerCase()).toContain('authorization');

    const denied = await corsApp.request('/health', { headers: { origin: 'https://evil.example.test' } });
    expect(denied.status).toBe(200);
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('organization invitations', () => {
  const config = loadConfig({ NODE_ENV: 'test', ALLOW_DEV_AUTH: '1', AI_PROVIDER: 'fake' });
  const repos = createMemoryRepositories(stubGlobal);
  const app = createApp({ config, repos });

  const headersFor = (userId: string, email?: string, orgId?: string, role?: string) => {
    const headers: Record<string, string> = { 'x-dev-user-id': userId };
    if (email) headers['x-dev-email'] = email;
    if (orgId) headers['x-dev-org-id'] = orgId;
    if (role) headers['x-dev-role'] = role;
    return headers;
  };

  let orgId = '';

  async function setupOrg() {
    const created = await app.request('/v1/orgs', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headersFor(USER_A, 'owner@example.com') },
      body: JSON.stringify({ name: 'Invite Co' }),
    });
    orgId = ((await created.json()) as { org: { id: string } }).org.id;
    for (const [userId, role] of [[USER_B, 'analyst'], [USER_D, 'viewer']] as const) {
      const res = await app.request(`/v1/orgs/${orgId}/members`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headersFor(USER_A, 'owner@example.com', orgId, 'owner') },
        body: JSON.stringify({ userId, role }),
      });
      expect(res.status).toBe(201);
    }
  }

  it('full invite → accept flow with role checks', async () => {
    await setupOrg();

    const invite = await app.request(`/v1/orgs/${orgId}/invitations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headersFor(USER_A, 'owner@example.com', orgId, 'owner') },
      body: JSON.stringify({ email: 'invitee@example.com', role: 'analyst' }),
    });
    expect(invite.status).toBe(201);
    const inviteBody = (await invite.json()) as { invitation: Record<string, unknown>; token: string };
    expect(inviteBody.token.length).toBeGreaterThan(20);
    expect(inviteBody.invitation).not.toHaveProperty('tokenHash');

    // duplicate pending invitation conflicts
    const dup = await app.request(`/v1/orgs/${orgId}/invitations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headersFor(USER_A, 'owner@example.com', orgId, 'owner') },
      body: JSON.stringify({ email: 'invitee@example.com', role: 'viewer' }),
    });
    expect(dup.status).toBe(409);

    // analyst may not invite
    const analystInvite = await app.request(`/v1/orgs/${orgId}/invitations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headersFor(USER_B, 'analyst@example.com', orgId, 'analyst') },
      body: JSON.stringify({ email: 'other@example.com', role: 'viewer' }),
    });
    expect(analystInvite.status).toBe(403);

    // wrong email cannot accept
    const wrongEmail = await app.request('/v1/invitations/accept', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headersFor(USER_E, 'wrong@example.com') },
      body: JSON.stringify({ token: inviteBody.token }),
    });
    expect(wrongEmail.status).toBe(403);

    // correct email accepts and gains the invited role
    const accept = await app.request('/v1/invitations/accept', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headersFor(USER_E, 'invitee@example.com') },
      body: JSON.stringify({ token: inviteBody.token }),
    });
    expect(accept.status).toBe(200);
    const accepted = (await accept.json()) as { membership: { role: string; orgId: string } };
    expect(accepted.membership.role).toBe('analyst');
    expect(accepted.membership.orgId).toBe(orgId);

    // token is single-use
    const replay = await app.request('/v1/invitations/accept', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headersFor(USER_E, 'invitee@example.com') },
      body: JSON.stringify({ token: inviteBody.token }),
    });
    expect(replay.status).toBe(422);
  });

  it('expired and revoked invitations are rejected', async () => {
    const invite = await app.request(`/v1/orgs/${orgId}/invitations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headersFor(USER_A, 'owner@example.com', orgId, 'owner') },
      body: JSON.stringify({ email: 'late@example.com', role: 'viewer' }),
    });
    const { invitation, token } = (await invite.json()) as { invitation: { id: string }; token: string };
    const stored = await repos.invitations.listByOrg(orgId);
    const record = stored.find((i) => i.id === invitation.id);
    if (record) record.expiresAt = new Date(Date.now() - 1000).toISOString();

    const expired = await app.request('/v1/invitations/accept', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headersFor(USER_E, 'late@example.com') },
      body: JSON.stringify({ token }),
    });
    expect(expired.status).toBe(422);

    const invite2 = await app.request(`/v1/orgs/${orgId}/invitations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headersFor(USER_A, 'owner@example.com', orgId, 'owner') },
      body: JSON.stringify({ email: 'revoked@example.com', role: 'viewer' }),
    });
    const second = (await invite2.json()) as { invitation: { id: string }; token: string };
    const revoke = await app.request(`/v1/orgs/${orgId}/invitations/${second.invitation.id}`, {
      method: 'DELETE',
      headers: headersFor(USER_A, 'owner@example.com', orgId, 'owner'),
    });
    expect(revoke.status).toBe(204);
    const acceptRevoked = await app.request('/v1/invitations/accept', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headersFor(USER_E, 'revoked@example.com') },
      body: JSON.stringify({ token: second.token }),
    });
    expect(acceptRevoked.status).toBe(422);
  });
});
