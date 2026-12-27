/**
 * Commerce AI business logic: catalog, costs, channels and listings.
 * Credential handling: plaintext marketplace tokens are encrypted
 * with AES-GCM (WebCrypto) before storage and never returned by any
 * read path. Without ENCRYPTION_KEY configured, credential-bearing
 * channel creation is refused rather than storing secrets in clear.
 */

import { encryptSecret } from '../../crypto.js';
import type { Repositories, SalesChannel } from '../../db/types.js';
import { conflict, notFound, notImplemented, unprocessable } from '../../errors.js';

export function sanitizeChannel(channel: SalesChannel) {
  const { credentialsEncrypted: _secret, ...safe } = channel;
  return safe;
}

export async function createProduct(
  repos: Repositories,
  actorUserId: string,
  orgId: string,
  input: { name: string; sku?: string | null; productType?: string | null; description?: string | null; hsCode?: string | null },
) {
  if (input.sku) {
    const existing = await repos.catalog.listProducts(orgId);
    if (existing.some((p) => p.sku === input.sku)) throw conflict(`SKU ${input.sku} already exists in this organization`);
  }
  const product = await repos.catalog.createProduct({
    orgId,
    name: input.name,
    sku: input.sku ?? null,
    productType: input.productType ?? null,
    description: input.description ?? null,
    hsCode: input.hsCode ?? null,
    status: 'active',
  });
  await repos.audit.append({ orgId, actorUserId, action: 'product.created', entityType: 'products', entityId: product.id });
  return product;
}

export async function createVariant(
  repos: Repositories,
  actorUserId: string,
  orgId: string,
  productId: string,
  input: { sku?: string | null; name?: string | null; attributes?: Record<string, unknown> },
) {
  const product = await repos.catalog.getProduct(orgId, productId);
  if (!product) throw notFound('Product');
  const variant = await repos.catalog.createVariant({
    orgId,
    productId,
    sku: input.sku ?? null,
    name: input.name ?? null,
    attributes: input.attributes ?? {},
  });
  await repos.audit.append({ orgId, actorUserId, action: 'variant.created', entityType: 'product_variants', entityId: variant.id });
  return variant;
}

export async function createCostComponent(
  repos: Repositories,
  actorUserId: string,
  orgId: string,
  productId: string,
  input: {
    variantId?: string | null;
    kind: 'unit_cost' | 'freight' | 'packaging' | 'other';
    basis: 'per_unit' | 'per_kg' | 'per_order' | 'percent_revenue';
    amount: number;
    basisValue?: number | null;
    currency?: string;
    effectiveFrom?: string;
    effectiveTo?: string | null;
  },
) {
  const product = await repos.catalog.getProduct(orgId, productId);
  if (!product) throw notFound('Product');
  if (input.variantId) {
    const variants = await repos.catalog.listVariants(orgId, productId);
    if (!variants.some((v) => v.id === input.variantId)) throw notFound('Variant');
  }
  const cost = await repos.catalog.createCostComponent({
    orgId,
    productId,
    variantId: input.variantId ?? null,
    kind: input.kind,
    basis: input.basis,
    amount: input.amount,
    basisValue: input.basisValue ?? null,
    currency: input.currency ?? 'USD',
    effectiveFrom: input.effectiveFrom ?? new Date().toISOString().slice(0, 10),
    effectiveTo: input.effectiveTo ?? null,
  });
  await repos.audit.append({ orgId, actorUserId, action: 'cost_component.created', entityType: 'cost_components', entityId: cost.id });
  return cost;
}

export async function createChannel(
  repos: Repositories,
  actorUserId: string,
  orgId: string,
  encryptionKey: string | undefined,
  input: { kind: SalesChannel['kind']; name: string; externalShopId?: string | null; accessToken?: string | null },
) {
  let credentialsEncrypted: string | null = null;
  let credentialsKeyId: string | null = null;
  if (input.accessToken) {
    if (!encryptionKey) {
      throw unprocessable('ENCRYPTION_KEY is not configured; marketplace credentials cannot be stored safely');
    }
    const encrypted = await encryptSecret(input.accessToken, encryptionKey);
    credentialsEncrypted = encrypted.ciphertext;
    credentialsKeyId = encrypted.keyId;
  }
  const channel = await repos.catalog.createChannel({
    orgId,
    kind: input.kind,
    name: input.name,
    externalShopId: input.externalShopId ?? null,
    credentialsEncrypted,
    credentialsKeyId,
    status: input.accessToken ? 'connected' : 'disconnected',
  });
  await repos.audit.append({ orgId, actorUserId, action: 'channel.created', entityType: 'sales_channels', entityId: channel.id });
  return channel;
}

export async function createListing(
  repos: Repositories,
  actorUserId: string,
  orgId: string,
  input: {
    productId: string;
    variantId?: string | null;
    channelId: string;
    externalId?: string | null;
    externalUrl?: string | null;
    listedPrice?: number | null;
    currency?: string;
  },
) {
  const product = await repos.catalog.getProduct(orgId, input.productId);
  if (!product) throw notFound('Product');
  if (input.variantId) {
    const variants = await repos.catalog.listVariants(orgId, input.productId);
    if (!variants.some((variant) => variant.id === input.variantId)) throw notFound('Variant');
  }
  const channel = await repos.catalog.getChannel(orgId, input.channelId);
  if (!channel) throw notFound('Sales channel');
  const listing = await repos.catalog.createListing({
    orgId,
    productId: input.productId,
    variantId: input.variantId ?? null,
    channelId: input.channelId,
    externalId: input.externalId ?? null,
    externalUrl: input.externalUrl ?? null,
    status: 'draft',
    listedPrice: input.listedPrice ?? null,
    currency: input.currency ?? 'USD',
  });
  await repos.audit.append({ orgId, actorUserId, action: 'listing.created', entityType: 'listings', entityId: listing.id });
  return listing;
}

/**
 * Shopify OAuth lands with the connector build (Phase 3): it needs a
 * registered Shopify app (client id/secret + redirect URI) that does
 * not exist in this deployment yet. Failing honestly with 501 beats
 * a fake "connected" state.
 */
export function shopifyConnect(): never {
  throw notImplemented('Shopify OAuth is not configured in this deployment yet (Phase 3 connector)', {
    error: 'shopify_not_configured',
  });
}
