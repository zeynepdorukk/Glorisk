/**
 * Postgres-backed repositories (Supabase in production).
 *
 * Isolation model: every operation runs inside a transaction that
 * sets `request.jwt.claims` to the bound user's id and switches to
 * the `authenticated` role, so Postgres RLS — not application code
 * alone — enforces organization boundaries. org_id filters remain
 * in every query as defense in depth. Writes that must be atomic
 * (confirmed imports) join the ambient transaction via
 * AsyncLocalStorage: nested repository calls reuse the outer tx.
 *
 * The service-role key is never used here; the connection itself
 * arrives via DATABASE_URL (pooler) server-side only.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import { AppError, conflict, unprocessable } from '../errors.js';
import type {
  ActionRepo,
  AnalysisRepo,
  AuditEntry,
  AuditRepo,
  CatalogRepo,
  CostComponent,
  DatasetVersionInfo,
  FinancialLineRecord,
  GlobalRepo,
  ImportClaimInput,
  ImportRecord,
  Invitation,
  InvitationsRepo,
  ImportsRepo,
  InventorySnapshot,
  Listing,
  MarketSummary,
  Membership,
  OrgRepo,
  OrgRole,
  Organization,
  OutlookData,
  Product,
  ProductVariant,
  Repositories,
  ReportRepo,
  SalesChannel,
  TariffLineResult,
  TradeData,
} from './types.js';

// Internal transaction client (postgres.js TxSql). Kept loose: the
// public repository contracts above are the typed surface.
type PgTx = any;

function mapPgError(error: unknown): never {
  const code = (error as { code?: string })?.code;
  const message = error instanceof Error ? error.message : String(error);
  if (code === '23505') throw conflict(`Duplicate value violates a unique constraint: ${message}`);
  if (code === '23514') throw unprocessable(`Value violates a database constraint: ${message}`);
  if (code === '42501') throw new AppError(403, 'forbidden', 'Database permission denied');
  throw error;
}

export class PgExecutor {
  private als = new AsyncLocalStorage<PgTx>();

  constructor(
    private readonly sql: PgTx,
    private readonly userId: string | null,
  ) {}

  /** Current ambient transaction client, or the pool client. */
  get current(): PgTx {
    return this.als.getStore() ?? this.sql;
  }

  async tx<T>(fn: (tx: PgTx) => Promise<T>): Promise<T> {
    const existing = this.als.getStore();
    if (existing) return fn(existing);
    try {
      return await this.sql.begin(async (tx: PgTx) => {
        if (this.userId) {
          await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: this.userId, role: 'authenticated' })}, true)`;
          await tx.unsafe('set local role authenticated');
        }
        return this.als.run(tx, () => fn(tx));
      });
    } catch (error) {
      mapPgError(error);
    }
  }

  /**
   * Trusted transaction on the owner connection (no SET ROLE, RLS
   * bypassed as table owner). Reserved for invitation acceptance and
   * organization bootstrap, where service code has already verified
   * the caller — never for ordinary user operations.
   */
  async trusted<T>(fn: (tx: PgTx) => Promise<T>): Promise<T> {
    const existing = this.als.getStore();
    if (existing) return fn(existing);
    try {
      return await this.sql.begin(async (tx: PgTx) => this.als.run(tx, () => fn(tx)));
    } catch (error) {
      mapPgError(error);
    }
  }
}

const iso = (value: unknown): string =>
  value instanceof Date ? value.toISOString() : String(value);

function mapOrg(r: any): Organization {
  return { id: r.id, name: r.name, slug: r.slug, archivedAt: r.archived_at ? iso(r.archived_at) : null, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at) };
}
function mapMembership(r: any): Membership {
  return { orgId: r.org_id, userId: r.user_id, role: r.role, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at) };
}
function mapProduct(r: any): Product {
  return {
    id: r.id, orgId: r.org_id, name: r.name, sku: r.sku ?? null,
    productType: r.product_type ?? null, description: r.description ?? null,
    hsCode: r.hs_code_id ? String(r.hs_code_id) : null, status: r.status,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function mapVariant(r: any): ProductVariant {
  return { id: r.id, orgId: r.org_id, productId: r.product_id, sku: r.sku ?? null, name: r.name ?? null, attributes: r.attributes ?? {}, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at) };
}
function mapCost(r: any): CostComponent {
  return {
    id: r.id, orgId: r.org_id, productId: r.product_id, variantId: r.variant_id ?? null,
    kind: r.kind, basis: r.basis, amount: Number(r.amount), basisValue: r.basis_value == null ? null : Number(r.basis_value),
    currency: r.currency, effectiveFrom: String(r.effective_from).slice(0, 10),
    effectiveTo: r.effective_to ? String(r.effective_to).slice(0, 10) : null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function mapChannel(r: any): SalesChannel {
  return {
    id: r.id, orgId: r.org_id, kind: r.kind, name: r.name,
    externalShopId: r.external_shop_id ?? null,
    credentialsEncrypted: r.credentials_encrypted ?? null,
    credentialsKeyId: r.credentials_key_id ?? null,
    status: r.status, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function mapListing(r: any): Listing {
  return {
    id: r.id, orgId: r.org_id, productId: r.product_id, variantId: r.variant_id ?? null,
    channelId: r.channel_id, externalId: r.external_id ?? null, externalUrl: r.external_url ?? null,
    status: r.status, listedPrice: r.listed_price == null ? null : Number(r.listed_price),
    currency: r.currency, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function mapImport(r: any): ImportRecord {
  return {
    id: r.id, orgId: r.org_id, createdBy: r.created_by ?? null, dataset: r.dataset,
    mode: r.mode, previewId: r.preview_id, mapping: r.mapping ?? {},
    totalRows: r.total_rows, validCount: r.valid_count, invalidCount: r.invalid_count,
    duplicateCount: r.duplicate_count, importedCounts: r.imported_counts ?? {},
    errors: r.errors ?? [], duplicates: r.duplicates ?? [], status: r.status,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

class PgOrgs implements OrgRepo {
  constructor(private readonly exec: PgExecutor) {}
  async createOrgWithOwner(input: { name: string; slug: string }, ownerUserId: string) {
    // RLS intentionally forbids direct client organization inserts: a new
    // org must never exist without its first owner. The server path creates
    // both rows atomically on the trusted owner connection.
    return this.exec.trusted(async (tx) => {
      const [row] = await tx`insert into public.organizations (name, slug) values (${input.name}, ${input.slug}) returning *`;
      await tx`insert into public.memberships (org_id, user_id, role) values (${row.id}, ${ownerUserId}, 'owner')`;
      return mapOrg(row);
    });
  }
  async getOrg(orgId: string) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`select * from public.organizations where id = ${orgId}`;
      return row ? mapOrg(row) : null;
    });
  }
  async getOrgBySlug(slug: string) {
    // Used only by the service's uniqueness probe before creating an org;
    // RLS would otherwise hide existing slugs owned by other tenants.
    return this.exec.trusted(async (tx) => {
      const [row] = await tx`select * from public.organizations where slug = ${slug}`;
      return row ? mapOrg(row) : null;
    });
  }
  async findMembership(orgId: string, userId: string) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`select * from public.memberships where org_id = ${orgId} and user_id = ${userId}`;
      return row ? mapMembership(row) : null;
    });
  }
  async listMembershipsForUser(userId: string) {
    return this.exec.tx(async (tx) => {
      const rows = await tx`select * from public.memberships where user_id = ${userId} order by created_at`;
      return rows.map(mapMembership);
    });
  }
  async listMembers(orgId: string) {
    return this.exec.tx(async (tx) => {
      const rows = await tx`select * from public.memberships where org_id = ${orgId} order by created_at`;
      return rows.map(mapMembership);
    });
  }
  async addMembership(m: { orgId: string; userId: string; role: OrgRole }) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`insert into public.memberships (org_id, user_id, role) values (${m.orgId}, ${m.userId}, ${m.role}) returning *`;
      return mapMembership(row);
    });
  }
  async updateMembershipRole(orgId: string, userId: string, role: OrgRole) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`update public.memberships set role = ${role} where org_id = ${orgId} and user_id = ${userId} returning *`;
      return row ? mapMembership(row) : null;
    });
  }
  async removeMembership(orgId: string, userId: string) {
    return this.exec.tx(async (tx) => {
      const result = await tx`delete from public.memberships where org_id = ${orgId} and user_id = ${userId}`;
      return (result.count ?? 0) > 0;
    });
  }
  async countOwners(orgId: string) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`select count(*)::int as n from public.memberships where org_id = ${orgId} and role = 'owner'`;
      return Number(row?.n ?? 0);
    });
  }
}

class PgCatalog implements CatalogRepo {
  constructor(private readonly exec: PgExecutor) {}

  async createProduct(p: Omit<Product, 'id' | 'createdAt' | 'updatedAt'>) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`
        insert into public.products (org_id, name, sku, product_type, description, status)
        values (${p.orgId}, ${p.name}, ${p.sku}, ${p.productType}, ${p.description}, ${p.status})
        returning *`;
      return mapProduct(row);
    });
  }
  async getProduct(orgId: string, productId: string) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`select * from public.products where org_id = ${orgId} and id = ${productId}`;
      return row ? mapProduct(row) : null;
    });
  }
  async listProducts(orgId: string) {
    return this.exec.tx(async (tx) => {
      const rows = await tx`select * from public.products where org_id = ${orgId} order by created_at`;
      return rows.map(mapProduct);
    });
  }
  async updateProduct(orgId: string, productId: string, patch: Partial<Product>) {
    return this.exec.tx(async (tx) => {
      const current = await this.getProduct(orgId, productId);
      if (!current) return null;
      const merged = { ...current, ...patch, id: current.id, orgId: current.orgId };
      const [row] = await tx`
        update public.products
        set name = ${merged.name}, sku = ${merged.sku}, product_type = ${merged.productType},
            description = ${merged.description}, status = ${merged.status}
        where org_id = ${orgId} and id = ${productId} returning *`;
      return row ? mapProduct(row) : null;
    });
  }
  async deleteProduct(orgId: string, productId: string) {
    return this.exec.tx(async (tx) => {
      const result = await tx`delete from public.products where org_id = ${orgId} and id = ${productId}`;
      return (result.count ?? 0) > 0;
    });
  }
  async createVariant(v: Omit<ProductVariant, 'id' | 'createdAt' | 'updatedAt'>) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`
        insert into public.product_variants (org_id, product_id, sku, name, attributes)
        values (${v.orgId}, ${v.productId}, ${v.sku}, ${v.name}, ${tx.json(v.attributes)})
        returning *`;
      return mapVariant(row);
    });
  }
  async listVariants(orgId: string, productId: string) {
    return this.exec.tx(async (tx) => {
      const rows = await tx`select * from public.product_variants where org_id = ${orgId} and product_id = ${productId} order by created_at`;
      return rows.map(mapVariant);
    });
  }
  async createCostComponent(c: Omit<CostComponent, 'id' | 'createdAt' | 'updatedAt'>) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`
        insert into public.cost_components
          (org_id, product_id, variant_id, kind, basis, amount, basis_value, currency, effective_from, effective_to)
        values (${c.orgId}, ${c.productId}, ${c.variantId}, ${c.kind}, ${c.basis}, ${c.amount}, ${c.basisValue}, ${c.currency}, ${c.effectiveFrom}, ${c.effectiveTo})
        returning *`;
      return mapCost(row);
    });
  }
  async listCostComponents(orgId: string, productId: string) {
    return this.exec.tx(async (tx) => {
      const rows = await tx`select * from public.cost_components where org_id = ${orgId} and product_id = ${productId} order by created_at`;
      return rows.map(mapCost);
    });
  }
  async createChannel(ch: Omit<SalesChannel, 'id' | 'createdAt' | 'updatedAt'>) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`
        insert into public.sales_channels
          (org_id, kind, name, external_shop_id, credentials_encrypted, credentials_key_id, status)
        values (${ch.orgId}, ${ch.kind}, ${ch.name}, ${ch.externalShopId}, ${ch.credentialsEncrypted}, ${ch.credentialsKeyId}, ${ch.status})
        returning *`;
      return mapChannel(row);
    });
  }
  async getChannel(orgId: string, channelId: string) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`select * from public.sales_channels where org_id = ${orgId} and id = ${channelId}`;
      return row ? mapChannel(row) : null;
    });
  }
  async listChannels(orgId: string) {
    return this.exec.tx(async (tx) => {
      const rows = await tx`select * from public.sales_channels where org_id = ${orgId} order by created_at`;
      return rows.map(mapChannel);
    });
  }
  async createListing(l: Omit<Listing, 'id' | 'createdAt' | 'updatedAt'>) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`
        insert into public.listings
          (org_id, product_id, variant_id, channel_id, external_id, external_url, status, listed_price, currency)
        values (${l.orgId}, ${l.productId}, ${l.variantId}, ${l.channelId}, ${l.externalId}, ${l.externalUrl}, ${l.status}, ${l.listedPrice}, ${l.currency})
        returning *`;
      return mapListing(row);
    });
  }
  async getListing(orgId: string, listingId: string) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`select * from public.listings where org_id = ${orgId} and id = ${listingId}`;
      return row ? mapListing(row) : null;
    });
  }
  async listListings(orgId: string) {
    return this.exec.tx(async (tx) => {
      const rows = await tx`select * from public.listings where org_id = ${orgId} order by created_at`;
      return rows.map(mapListing);
    });
  }
  async updateListing(orgId: string, listingId: string, patch: Partial<Listing>) {
    return this.exec.tx(async (tx) => {
      const current = await this.getListing(orgId, listingId);
      if (!current) return null;
      const merged = { ...current, ...patch, id: current.id, orgId: current.orgId };
      const [row] = await tx`
        update public.listings
        set status = ${merged.status}, listed_price = ${merged.listedPrice},
            external_id = ${merged.externalId}, external_url = ${merged.externalUrl}
        where org_id = ${orgId} and id = ${listingId} returning *`;
      return row ? mapListing(row) : null;
    });
  }
  async findProductBySku(orgId: string, sku: string) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`select * from public.products where org_id = ${orgId} and sku = ${sku}`;
      return row ? mapProduct(row) : null;
    });
  }
  async findVariantBySku(orgId: string, sku: string) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`select * from public.product_variants where org_id = ${orgId} and sku = ${sku}`;
      return row ? mapVariant(row) : null;
    });
  }
  async createInventorySnapshot(s: Omit<InventorySnapshot, 'id'>) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`
        insert into public.inventory_snapshots (org_id, variant_id, quantity_on_hand, unit_cost_snapshot, captured_at)
        values (${s.orgId}, ${s.variantId}, ${s.quantityOnHand}, ${s.unitCostSnapshot}, ${s.capturedAt})
        returning *`;
      return { id: row.id, orgId: row.org_id, variantId: row.variant_id, quantityOnHand: Number(row.quantity_on_hand), unitCostSnapshot: row.unit_cost_snapshot == null ? null : Number(row.unit_cost_snapshot), capturedAt: iso(row.captured_at) };
    });
  }
  async listInventorySnapshots(orgId: string, variantId: string) {
    return this.exec.tx(async (tx) => {
      const rows = await tx`select * from public.inventory_snapshots where org_id = ${orgId} and variant_id = ${variantId} order by captured_at`;
      return rows.map((r: any) => ({ id: r.id, orgId: r.org_id, variantId: r.variant_id, quantityOnHand: Number(r.quantity_on_hand), unitCostSnapshot: r.unit_cost_snapshot == null ? null : Number(r.unit_cost_snapshot), capturedAt: iso(r.captured_at) }));
    });
  }
  async findOrderByExternalId(orgId: string, externalOrderId: string) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`select * from public.orders where org_id = ${orgId} and external_order_id = ${externalOrderId}`;
      return row ? { id: row.id, orgId: row.org_id, channelId: row.channel_id ?? null, channelKind: null, externalOrderId: row.external_order_id, orderedAt: iso(row.ordered_at), currency: row.currency, totalAmount: row.total_amount == null ? null : Number(row.total_amount), createdAt: iso(row.created_at) } : null;
    });
  }
  async createOrderWithLines(
    order: Omit<import('./types.js').OrderRecord, 'id' | 'createdAt'>,
    lines: Omit<import('./types.js').OrderLineRecord, 'orgId' | 'createdAt'>[],
    financials: Omit<FinancialLineRecord, 'id' | 'orgId'>[],
  ) {
    return this.exec.tx(async (tx) => {
      const [orderRow] = await tx`
        insert into public.orders (org_id, channel_id, external_order_id, ordered_at, currency, total_amount)
        values (${order.orgId}, ${order.channelId}, ${order.externalOrderId}, ${order.orderedAt}, ${order.currency}, ${order.totalAmount})
        returning *`;
      const tempToReal = new Map<string, string>();
      for (const line of lines) {
        const [lineRow] = await tx`
          insert into public.order_lines (org_id, order_id, product_id, variant_id, external_sku, quantity, unit_price)
          values (${order.orgId}, ${orderRow.id}, ${line.productId}, ${line.variantId}, ${line.externalSku}, ${line.quantity}, ${line.unitPrice})
          returning id`;
        tempToReal.set(line.id, lineRow.id);
      }
      for (const fin of financials) {
        const realLineId = tempToReal.get(fin.orderLineId);
        if (!realLineId) continue;
        await tx`
          insert into public.financial_lines (org_id, order_line_id, type, amount, currency, occurred_at)
          values (${order.orgId}, ${realLineId}, ${fin.type}, ${fin.amount}, ${fin.currency}, ${fin.occurredAt})`;
      }
      return { id: orderRow.id, orgId: orderRow.org_id, channelId: orderRow.channel_id ?? null, channelKind: order.channelKind, externalOrderId: orderRow.external_order_id, orderedAt: iso(orderRow.ordered_at), currency: orderRow.currency, totalAmount: orderRow.total_amount == null ? null : Number(orderRow.total_amount), createdAt: iso(orderRow.created_at) };
    });
  }
  async appendOrderLines(
    orgId: string,
    orderId: string,
    lines: Omit<import('./types.js').OrderLineRecord, 'orgId' | 'createdAt'>[],
    financials: Omit<FinancialLineRecord, 'id' | 'orgId'>[],
  ) {
    return this.exec.tx(async (tx) => {
      const tempToReal = new Map<string, string>();
      for (const line of lines) {
        const [lineRow] = await tx`
          insert into public.order_lines (org_id, order_id, product_id, variant_id, external_sku, quantity, unit_price)
          values (${orgId}, ${orderId}, ${line.productId}, ${line.variantId}, ${line.externalSku}, ${line.quantity}, ${line.unitPrice})
          returning id`;
        tempToReal.set(line.id, lineRow.id);
      }
      for (const fin of financials) {
        const realLineId = tempToReal.get(fin.orderLineId);
        if (!realLineId) continue;
        await tx`
          insert into public.financial_lines (org_id, order_line_id, type, amount, currency, occurred_at)
          values (${orgId}, ${realLineId}, ${fin.type}, ${fin.amount}, ${fin.currency}, ${fin.occurredAt})`;
      }
    });
  }
  async listOrderLines(orgId: string, orderId: string) {
    return this.exec.tx(async (tx) => {
      const rows = await tx`select * from public.order_lines where org_id = ${orgId} and order_id = ${orderId} order by created_at`;
      return rows.map((r: any) => ({ id: r.id, orgId: r.org_id, orderId: r.order_id, productId: r.product_id ?? null, variantId: r.variant_id ?? null, externalSku: r.external_sku ?? null, quantity: r.quantity, unitPrice: Number(r.unit_price), createdAt: iso(r.created_at) }));
    });
  }
  async listFinancialLines(orgId: string, orderLineId: string) {
    return this.exec.tx(async (tx) => {
      const rows = await tx`select * from public.financial_lines where org_id = ${orgId} and order_line_id = ${orderLineId} order by created_at`;
      return rows.map((r: any) => ({ id: r.id, orgId: r.org_id, orderLineId: r.order_line_id, type: r.type, amount: Number(r.amount), currency: r.currency, occurredAt: iso(r.occurred_at) }));
    });
  }
}

class PgAudit implements AuditRepo {
  constructor(private readonly exec: PgExecutor) {}
  async append(entry: Omit<import('./types.js').AuditEntry, 'id' | 'createdAt'>) {
    await this.exec.tx(async (tx) => {
      await tx`
        insert into public.audit_log (org_id, actor_user_id, action, entity_type, entity_id)
        values (${entry.orgId}, ${entry.actorUserId}, ${entry.action}, ${entry.entityType}, ${entry.entityId})`;
    });
  }
  async listByOrg(orgId: string, limit = 100) {
    return this.exec.tx(async (tx) => {
      const rows = await tx`select * from public.audit_log where org_id = ${orgId} order by created_at desc limit ${limit}`;
      return rows.map((r: any) => ({ id: r.id, orgId: r.org_id ?? null, actorUserId: r.actor_user_id ?? null, action: r.action, entityType: r.entity_type, entityId: r.entity_id ?? null, createdAt: iso(r.created_at) }));
    });
  }
}

class PgImports implements ImportsRepo {
  constructor(private readonly exec: PgExecutor) {}

  async claim(input: ImportClaimInput): Promise<ImportRecord> {
    return this.exec.tx(async (tx) => {
      const inserted = await tx`
        insert into public.imports
          (org_id, created_by, dataset, mode, preview_id, mapping, total_rows, valid_count, invalid_count, duplicate_count, status)
        values (${input.orgId}, ${input.createdBy}, ${input.dataset}, ${input.mode}, ${input.previewId},
                ${tx.json(input.mapping)}, ${input.totalRows}, ${input.validCount}, ${input.invalidCount}, ${input.duplicateCount}, 'previewed')
        on conflict (org_id, preview_id) do nothing
        returning *`;
      if (inserted.length > 0) return mapImport(inserted[0]);
      const [row] = await tx`
        select * from public.imports where org_id = ${input.orgId} and preview_id = ${input.previewId} for update`;
      if (!row) throw conflict('Import preview disappeared; re-run preview before confirming');
      if (row.status === 'completed') throw conflict('Import preview already confirmed');
      const [updated] = await tx`
        update public.imports
        set status = 'previewed', dataset = ${input.dataset}, mode = ${input.mode},
            mapping = ${tx.json(input.mapping)}, total_rows = ${input.totalRows},
            valid_count = ${input.validCount}, invalid_count = ${input.invalidCount},
            duplicate_count = ${input.duplicateCount}, errors = '[]'::jsonb, duplicates = '[]'::jsonb,
            imported_counts = '{}'::jsonb
        where id = ${row.id} returning *`;
      return mapImport(updated);
    });
  }

  async recordFailed(input: ImportClaimInput & { errors: unknown[]; duplicates: unknown[] }): Promise<ImportRecord> {
    return this.exec.tx(async (tx) => {
      const inserted = await tx`
        insert into public.imports
          (org_id, created_by, dataset, mode, preview_id, mapping, total_rows, valid_count, invalid_count, duplicate_count, errors, duplicates, status)
        values (${input.orgId}, ${input.createdBy}, ${input.dataset}, ${input.mode}, ${input.previewId},
                ${tx.json(input.mapping)}, ${input.totalRows}, ${input.validCount}, ${input.invalidCount}, ${input.duplicateCount},
                ${tx.json(input.errors)}, ${tx.json(input.duplicates)}, 'failed')
        on conflict (org_id, preview_id) do nothing
        returning *`;
      if (inserted.length > 0) return mapImport(inserted[0]);
      const [row] = await tx`
        select * from public.imports where org_id = ${input.orgId} and preview_id = ${input.previewId} for update`;
      if (!row) throw conflict('Import preview disappeared; re-run preview before confirming');
      if (row.status === 'completed') throw conflict('Import preview already confirmed');
      const [updated] = await tx`
        update public.imports
        set status = 'failed', errors = ${tx.json(input.errors)}, duplicates = ${tx.json(input.duplicates)},
            total_rows = ${input.totalRows}, valid_count = ${input.validCount},
            invalid_count = ${input.invalidCount}, duplicate_count = ${input.duplicateCount}
        where id = ${row.id} returning *`;
      return mapImport(updated);
    });
  }

  async markCompleted(
    orgId: string,
    importId: string,
    result: { importedCounts: Record<string, number>; errors: unknown[]; duplicates: unknown[] },
  ) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`
        update public.imports
        set status = 'completed', imported_counts = ${tx.json(result.importedCounts)},
            errors = ${tx.json(result.errors)}, duplicates = ${tx.json(result.duplicates)}
        where org_id = ${orgId} and id = ${importId} returning *`;
      return row ? mapImport(row) : null;
    });
  }

  async getByPreviewId(orgId: string, previewId: string) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`select * from public.imports where org_id = ${orgId} and preview_id = ${previewId}`;
      return row ? mapImport(row) : null;
    });
  }

  async listByOrg(orgId: string, limit = 100) {
    return this.exec.tx(async (tx) => {
      const rows = await tx`select * from public.imports where org_id = ${orgId} order by created_at desc limit ${limit}`;
      return rows.map(mapImport);
    });
  }
}

function mapInvitation(r: any): import('./types.js').Invitation {
  return {
    id: r.id, orgId: r.org_id, email: r.email, role: r.role, tokenHash: r.token_hash,
    invitedBy: r.invited_by ?? null, expiresAt: iso(r.expires_at),
    acceptedAt: r.accepted_at ? iso(r.accepted_at) : null,
    acceptedBy: r.accepted_by ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

class PgInvitations implements InvitationsRepo {
  constructor(private readonly exec: PgExecutor) {}

  async create(input: { orgId: string; email: string; role: OrgRole; tokenHash: string; expiresAt: string; invitedBy: string | null }) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`
        insert into public.invitations (org_id, email, role, token_hash, expires_at, invited_by)
        values (${input.orgId}, ${input.email}, ${input.role}, ${input.tokenHash}, ${input.expiresAt}, ${input.invitedBy})
        returning *`;
      return mapInvitation(row);
    });
  }

  async listByOrg(orgId: string) {
    return this.exec.tx(async (tx) => {
      const rows = await tx`select * from public.invitations where org_id = ${orgId} order by created_at desc`;
      return rows.map(mapInvitation);
    });
  }

  async findPendingByEmail(orgId: string, email: string) {
    return this.exec.tx(async (tx) => {
      const [row] = await tx`
        select * from public.invitations
        where org_id = ${orgId} and lower(email) = lower(${email}) and accepted_at is null`;
      return row ? mapInvitation(row) : null;
    });
  }

  async delete(orgId: string, invitationId: string) {
    return this.exec.tx(async (tx) => {
      const result = await tx`delete from public.invitations where org_id = ${orgId} and id = ${invitationId}`;
      return (result.count ?? 0) > 0;
    });
  }

  async findByTokenHash(tokenHash: string) {
    return this.exec.trusted(async (tx) => {
      const [row] = await tx`select * from public.invitations where token_hash = ${tokenHash}`;
      return row ? mapInvitation(row) : null;
    });
  }

  async acceptInvitation(invitationId: string, userId: string) {
    return this.exec.trusted(async (tx) => {
      const [invitation] = await tx`
        update public.invitations
        set accepted_at = now(), accepted_by = ${userId}
        where id = ${invitationId} and accepted_at is null
        returning *`;
      if (!invitation) throw conflict('Invitation already accepted');
      const [membership] = await tx`
        insert into public.memberships (org_id, user_id, role)
        values (${invitation.org_id}, ${userId}, ${invitation.role})
        returning *`;
      return { invitation: mapInvitation(invitation), membership: mapMembership(membership) };
    });
  }
}

class PgGlobal implements GlobalRepo {
  constructor(private readonly exec: PgExecutor) {}

  private async latestVersionId(tx: PgTx, source: string): Promise<string | null> {
    const [row] = await tx`
      select id from public.dataset_versions
      where source = ${source} and status = 'published'
      order by retrieved_at desc limit 1`;
    return row?.id ?? null;
  }

  async listMarkets(input: { region?: string; query?: string }): Promise<MarketSummary[]> {
    return this.exec.tx(async (tx) => {
      const versionId = await this.latestVersionId(tx, 'world-bank-wdi+wgi');
      const rows = versionId
        ? await tx`
            select m.*, s.composite, s.band, s.grade, s.rank, s.percentile, s.confidence, s.trajectory
            from public.markets m
            left join public.risk_scores s on s.market_id = m.id and s.dataset_version_id = ${versionId}
            order by m.name`
        : await tx`select * from public.markets order by name`;
      let markets: MarketSummary[] = rows.map((r: any) => ({
        iso3: r.iso3, iso2: r.iso2 ?? null, name: r.name, region: r.region ?? null,
        incomeLevel: r.income_level ?? null,
        score: r.composite == null ? null : Number(r.composite),
        band: r.band ?? null, grade: r.grade ?? null,
        rank: r.rank ?? null, percentile: r.percentile == null ? null : Number(r.percentile),
        confidence: r.confidence ?? null, trajectory: r.trajectory ?? [],
      }));
      if (input.region) markets = markets.filter((m) => m.region === input.region);
      if (input.query) {
        const q = input.query.toLowerCase();
        markets = markets.filter((m) => m.name.toLowerCase().includes(q) || m.iso3.toLowerCase().includes(q));
      }
      return markets;
    });
  }

  async getMarket(iso3: string) {
    const markets = await this.listMarkets({});
    return markets.find((m) => m.iso3 === iso3.toUpperCase()) ?? null;
  }

  async listDatasetVersions(): Promise<DatasetVersionInfo[]> {
    return this.exec.tx(async (tx) => {
      const rows = await tx`select * from public.dataset_versions order by retrieved_at desc`;
      return rows.map((r: any) => ({
        source: r.source,
        vintage: r.vintage,
        retrievedAt: r.retrieved_at ? iso(r.retrieved_at) : null,
        generatedAt: r.retrieved_at ? iso(r.retrieved_at) : null,
      }));
    });
  }

  async getOutlook(iso3: string): Promise<OutlookData | null> {
    return this.exec.tx(async (tx) => {
      const versionId = await this.latestVersionId(tx, 'imf-weo');
      if (!versionId) return null;
      const [version] = await tx`select * from public.dataset_versions where id = ${versionId}`;
      const rows = await tx`
        select oi.key, oi.label, oi.unit, oi.kind, s.year, s.value
        from public.outlook_series s
        join public.outlook_indicators oi on oi.key = s.indicator_key
        join public.markets m on m.id = s.market_id
        where s.dataset_version_id = ${versionId} and m.iso3 = ${iso3.toUpperCase()}
        order by oi.key, s.year`;
      if (rows.length === 0) return null;
      const byKey = new Map<string, OutlookData['indicators'][number]>();
      for (const r of rows) {
        const existing = byKey.get(r.key) ?? { key: r.key, label: r.label, unit: r.unit, kind: r.kind, points: [] as [number, number][] };
        existing.points.push([r.year, Number(r.value)]);
        byKey.set(r.key, existing);
      }
      return {
        iso3: iso3.toUpperCase(),
        edition: version?.vintage ?? null,
        baseYear: null,
        forecastFrom: null,
        indicators: [...byKey.values()],
      };
    });
  }

  async latestOutlookValues(indicatorKey: string): Promise<Map<string, number>> {
    return this.exec.tx(async (tx) => {
      const result = new Map<string, number>();
      const versionId = await this.latestVersionId(tx, 'imf-weo');
      if (!versionId) return result;
      const rows = await tx`
        select m.iso3, s.year, s.value
        from public.outlook_series s
        join public.markets m on m.id = s.market_id
        where s.dataset_version_id = ${versionId} and s.indicator_key = ${indicatorKey}
        order by m.iso3, s.year`;
      for (const r of rows) result.set(r.iso3, Number(r.value));
      return result;
    });
  }

  async getTrade(iso3: string): Promise<TradeData | null> {
    return this.exec.tx(async (tx) => {
      const versionId = await this.latestVersionId(tx, 'un-comtrade');
      if (!versionId) return null;
      const rows = await tx`
        select p.iso3 as partner_iso3, f.flow, f.value_usd, f.year
        from public.trade_flows f
        join public.markets reporter on reporter.id = f.reporter_id
        join public.markets p on p.id = f.partner_id
        where f.dataset_version_id = ${versionId} and reporter.iso3 = ${iso3.toUpperCase()}
          and f.hs_code_id is null
        order by f.flow, f.value_usd desc`;
      if (rows.length === 0) return null;
      const year = Math.max(...rows.map((r: any) => r.year));
      const worldOf = (flow: string) => rows.filter((r: any) => r.flow === flow).reduce((s: number, r: any) => s + Number(r.value_usd), 0);
      const topOf = (flow: string) => {
        const total = worldOf(flow);
        return rows
          .filter((r: any) => r.flow === flow)
          .slice(0, 6)
          .map((r: any) => ({
            partnerIso3: r.partner_iso3,
            valueUsd: Number(r.value_usd),
            sharePct: total > 0 ? (Number(r.value_usd) / total) * 100 : null,
          }));
      };
      return {
        iso3: iso3.toUpperCase(),
        year,
        worldExports: worldOf('exports') || null,
        worldImports: worldOf('imports') || null,
        topExports: topOf('exports'),
        topImports: topOf('imports'),
      };
    });
  }

  async searchTariffs(input: { regime: 'hts' | 'eu'; query: string; limit: number }): Promise<TariffLineResult[]> {
    return this.exec.tx(async (tx) => {
      const versionId = await this.latestVersionId(tx, input.regime === 'hts' ? 'usitc-hts' : 'eur-lex-cn');
      if (!versionId) return [];
      const regime = input.regime === 'hts' ? 'US_HTS' : 'EU_CN';
      const pattern = `%${input.query}%`;
      const rows = await tx`
        select h.code, h.description, t.rate_text, t.ad_valorem_rate, t.units
        from public.tariffs t
        join public.hs_codes h on h.id = t.hs_code_id
        where t.dataset_version_id = ${versionId} and t.regime = ${regime}
          and (h.code ilike ${pattern} or coalesce(h.description, '') ilike ${pattern})
        order by h.code
        limit ${input.limit}`;
      return rows.map((r: any) => ({
        code: r.code,
        description: r.description ?? '',
        rateText: r.rate_text ?? '',
        adValoremRate: r.ad_valorem_rate == null ? null : Number(r.ad_valorem_rate),
        units: r.units ?? '',
      }));
    });
  }
}

/**
 * Builds the full repository set on Postgres for one bound user.
 * Analyses/reports/actions/storage fall back to the supplied base
 * repositories until their own Postgres adapters land (Phase 2);
 * orgs/catalog/audit/imports/global are always Postgres-backed.
 */
export function createPgRepositories(sql: PgTx, userId: string | null, base: Repositories): Repositories {
  const exec = new PgExecutor(sql, userId);
  const repos: Repositories = {
    ...base,
    orgs: new PgOrgs(exec),
    catalog: new PgCatalog(exec),
    audit: new PgAudit(exec),
    invitations: new PgInvitations(exec),
    imports: new PgImports(exec),
    global: new PgGlobal(exec),
    transaction: async (fn) => exec.tx(async () => fn(repos)),
  };
  return repos;
}
