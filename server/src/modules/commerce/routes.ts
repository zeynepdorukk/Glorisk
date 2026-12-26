import { Hono } from 'hono';
import { z } from 'zod';

import { assertOrgRole, requireAuth } from '../../auth/middleware.js';
import type { AppVariables } from '../../context.js';
import { notFound } from '../../errors.js';
import { parseBody, requirePrincipal } from '../../http.js';
import { createChannel, createCostComponent, createListing, createProduct, createVariant, sanitizeChannel, shopifyConnect } from './service.js';

const createProductSchema = z.object({
  name: z.string().trim().min(1).max(200),
  sku: z.string().trim().min(1).max(100).nullish(),
  productType: z.string().trim().max(200).nullish(),
  description: z.string().max(5000).nullish(),
  hsCode: z.string().trim().max(20).nullish(),
});

const updateProductSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  sku: z.string().trim().min(1).max(100).nullable().optional(),
  productType: z.string().trim().max(200).nullable().optional(),
  description: z.string().max(5000).nullable().optional(),
  hsCode: z.string().trim().max(20).nullable().optional(),
  status: z.enum(['active', 'archived']).optional(),
});

const createVariantSchema = z.object({
  sku: z.string().trim().min(1).max(100).nullish(),
  name: z.string().trim().max(200).nullish(),
  attributes: z.record(z.string(), z.unknown()).optional(),
});

const createCostSchema = z.object({
  variantId: z.string().nullish(),
  kind: z.enum(['unit_cost', 'freight', 'packaging', 'other']),
  basis: z.enum(['per_unit', 'per_kg', 'per_order', 'percent_revenue']),
  amount: z.number().min(0),
  basisValue: z.number().min(0).nullish(),
  currency: z.string().length(3).optional(),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  effectiveTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
});

const channelKindSchema = z.enum([
  'shopify', 'woocommerce', 'amazon', 'ebay', 'etsy', 'trendyol', 'hepsiburada', 'csv', 'manual', 'other',
]);

const createChannelSchema = z.object({
  kind: channelKindSchema,
  name: z.string().trim().min(1).max(120),
  externalShopId: z.string().trim().max(200).nullish(),
  accessToken: z.string().min(1).max(4000).optional(),
});

const createListingSchema = z.object({
  productId: z.string().min(1),
  variantId: z.string().nullish(),
  channelId: z.string().min(1),
  externalId: z.string().trim().max(200).nullish(),
  externalUrl: z.string().url().nullish(),
  listedPrice: z.number().min(0).nullish(),
  currency: z.string().length(3).optional(),
});

const updateListingSchema = z.object({
  status: z.enum(['draft', 'active', 'paused', 'archived']).optional(),
  listedPrice: z.number().min(0).nullable().optional(),
  externalId: z.string().trim().max(200).nullable().optional(),
  externalUrl: z.string().url().nullable().optional(),
});

export function commerceRoutes(): Hono<{ Variables: AppVariables }> {
  const app = new Hono<{ Variables: AppVariables }>();

  app.get('/orgs/:orgId/products', async (c) => {
    assertOrgRole(c, 'viewer');
    const products = await c.var.repos.catalog.listProducts(c.req.param('orgId'));
    return c.json({ products });
  });

  app.post('/orgs/:orgId/products', requireAuth, async (c) => {
    assertOrgRole(c, 'analyst');
    const principal = requirePrincipal(c);
    const body = await parseBody(c, createProductSchema);
    const product = await createProduct(c.var.repos, principal.userId, c.req.param('orgId'), body);
    return c.json({ product }, 201);
  });

  app.get('/orgs/:orgId/products/:productId', async (c) => {
    assertOrgRole(c, 'viewer');
    const product = await c.var.repos.catalog.getProduct(c.req.param('orgId'), c.req.param('productId'));
    if (!product) throw notFound('Product');
    return c.json({ product });
  });

  app.patch('/orgs/:orgId/products/:productId', requireAuth, async (c) => {
    assertOrgRole(c, 'analyst');
    const body = await parseBody(c, updateProductSchema);
    const product = await c.var.repos.catalog.updateProduct(c.req.param('orgId'), c.req.param('productId'), body);
    if (!product) throw notFound('Product');
    return c.json({ product });
  });

  app.delete('/orgs/:orgId/products/:productId', requireAuth, async (c) => {
    assertOrgRole(c, 'admin');
    const removed = await c.var.repos.catalog.deleteProduct(c.req.param('orgId'), c.req.param('productId'));
    if (!removed) throw notFound('Product');
    return c.body(null, 204);
  });

  app.post('/orgs/:orgId/products/:productId/variants', requireAuth, async (c) => {
    assertOrgRole(c, 'analyst');
    const principal = requirePrincipal(c);
    const body = await parseBody(c, createVariantSchema);
    const variant = await createVariant(c.var.repos, principal.userId, c.req.param('orgId'), c.req.param('productId'), body);
    return c.json({ variant }, 201);
  });

  app.get('/orgs/:orgId/products/:productId/variants', async (c) => {
    assertOrgRole(c, 'viewer');
    const product = await c.var.repos.catalog.getProduct(c.req.param('orgId'), c.req.param('productId'));
    if (!product) throw notFound('Product');
    const variants = await c.var.repos.catalog.listVariants(c.req.param('orgId'), c.req.param('productId'));
    return c.json({ variants });
  });

  app.post('/orgs/:orgId/products/:productId/costs', requireAuth, async (c) => {
    assertOrgRole(c, 'analyst');
    const principal = requirePrincipal(c);
    const body = await parseBody(c, createCostSchema);
    const cost = await createCostComponent(c.var.repos, principal.userId, c.req.param('orgId'), c.req.param('productId'), body);
    return c.json({ cost }, 201);
  });

  app.get('/orgs/:orgId/products/:productId/costs', async (c) => {
    assertOrgRole(c, 'viewer');
    const product = await c.var.repos.catalog.getProduct(c.req.param('orgId'), c.req.param('productId'));
    if (!product) throw notFound('Product');
    const costs = await c.var.repos.catalog.listCostComponents(c.req.param('orgId'), c.req.param('productId'));
    return c.json({ costs });
  });

  app.get('/orgs/:orgId/channels', async (c) => {
    assertOrgRole(c, 'viewer');
    const channels = await c.var.repos.catalog.listChannels(c.req.param('orgId'));
    return c.json({ channels: channels.map(sanitizeChannel) });
  });

  app.post('/orgs/:orgId/channels', requireAuth, async (c) => {
    assertOrgRole(c, 'admin');
    const principal = requirePrincipal(c);
    const body = await parseBody(c, createChannelSchema);
    const channel = await createChannel(c.var.repos, principal.userId, c.req.param('orgId'), c.var.config.encryptionKey, body);
    return c.json({ channel: sanitizeChannel(channel) }, 201);
  });

  app.post('/orgs/:orgId/channels/shopify/connect', requireAuth, async (c) => {
    assertOrgRole(c, 'admin');
    shopifyConnect();
  });

  app.get('/orgs/:orgId/listings', async (c) => {
    assertOrgRole(c, 'viewer');
    const listings = await c.var.repos.catalog.listListings(c.req.param('orgId'));
    return c.json({ listings });
  });

  app.post('/orgs/:orgId/listings', requireAuth, async (c) => {
    assertOrgRole(c, 'analyst');
    const principal = requirePrincipal(c);
    const body = await parseBody(c, createListingSchema);
    const listing = await createListing(c.var.repos, principal.userId, c.req.param('orgId'), body);
    return c.json({ listing }, 201);
  });

  app.patch('/orgs/:orgId/listings/:listingId', requireAuth, async (c) => {
    assertOrgRole(c, 'analyst');
    const body = await parseBody(c, updateListingSchema);
    const listing = await c.var.repos.catalog.updateListing(c.req.param('orgId'), c.req.param('listingId'), body);
    if (!listing) throw notFound('Listing');
    return c.json({ listing });
  });

  return app;
}
