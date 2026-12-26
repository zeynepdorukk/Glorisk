import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiError, apiRequest } from './apiClient.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('apiClient', () => {
  it('parses successful JSON responses (no auth configured in tests)', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ markets: [] }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await apiRequest('/v1/markets');
    expect(result).toEqual({ markets: [] });
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers.authorization).toBeUndefined();
  });

  it('normalizes server errors into ApiError with code and details', async () => {
    vi.stubGlobal('fetch', async () => ({
      ok: false,
      status: 409,
      json: async () => ({ error: { code: 'conflict', message: 'SKU exists', details: { sku: 'W-1' } } }),
    }));
    await expect(apiRequest('/v1/orgs/o1/products', { method: 'POST', body: {} })).rejects.toMatchObject({
      name: 'ApiError',
      status: 409,
      code: 'conflict',
      details: { sku: 'W-1' },
    });
    await expect(apiRequest('/x')).rejects.toBeInstanceOf(ApiError);
  });
});
