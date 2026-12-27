/**
 * In-memory repository implementations for local development and
 * tests. They honour the same org-scoping contract as the Postgres
 * implementation (every read/write is filtered by orgId), so service
 * logic and authorization behaviour are identical in both worlds.
 * Production wiring swaps these for Supabase/Postgres adapters
 * behind the same interfaces (see db/types.ts).
 */

import { conflict } from '../errors.js';
import type {
  ActionRecord,
  ActionRepo,
  ActionStatus,
  Analysis,
  AnalysisRepo,
  AuditEntry,
  AuditRepo,
  CatalogRepo,
  CostComponent,
  FinancialLineRecord,
  GlobalRepo,
  ImportClaimInput,
  ImportRecord,
  ImportsRepo,
  Invitation,
  InvitationsRepo,
  InventorySnapshot,
  Listing,
  OrderLineRecord,
  OrderRecord,
  Membership,
  OrgRepo,
  OrgRole,
  Organization,
  Product,
  ProductVariant,
  Repositories,
  ReportRecord,
  ReportRepo,
  SalesChannel,
  StorageAdapter,
} from './types.js';

const nowIso = () => new Date().toISOString();
const newId = () => crypto.randomUUID();

export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'org';
}

class MemoryOrgs implements OrgRepo {
  orgs = new Map<string, Organization>();
  memberships: Membership[] = [];

  async createOrgRecord(input: { name: string; slug: string }): Promise<Organization> {
    const ts = nowIso();
    const org: Organization = { id: newId(), name: input.name, slug: input.slug, archivedAt: null, createdAt: ts, updatedAt: ts };
    this.orgs.set(org.id, org);
    return org;
  }
  async createOrgWithOwner(input: { name: string; slug: string }, ownerUserId: string): Promise<Organization> {
    const org = await this.createOrgRecord(input);
    await this.addMembership({ orgId: org.id, userId: ownerUserId, role: 'owner' });
    return org;
  }
  async getOrg(orgId: string) {
    return this.orgs.get(orgId) ?? null;
  }
  async getOrgBySlug(slug: string) {
    return [...this.orgs.values()].find((o) => o.slug === slug) ?? null;
  }
  async findMembership(orgId: string, userId: string) {
    return this.memberships.find((m) => m.orgId === orgId && m.userId === userId) ?? null;
  }
  async listMembershipsForUser(userId: string) {
    return this.memberships.filter((m) => m.userId === userId);
  }
  async listMembers(orgId: string) {
    return this.memberships.filter((m) => m.orgId === orgId);
  }
  async addMembership(m: { orgId: string; userId: string; role: OrgRole }): Promise<Membership> {
    const ts = nowIso();
    const membership: Membership = { ...m, createdAt: ts, updatedAt: ts };
    this.memberships.push(membership);
    return membership;
  }
  async updateMembershipRole(orgId: string, userId: string, role: OrgRole) {
    const found = this.memberships.find((m) => m.orgId === orgId && m.userId === userId);
    if (!found) return null;
    found.role = role;
    found.updatedAt = nowIso();
    return found;
  }
  async removeMembership(orgId: string, userId: string) {
    const before = this.memberships.length;
    this.memberships = this.memberships.filter((m) => !(m.orgId === orgId && m.userId === userId));
    return this.memberships.length < before;
  }
  async countOwners(orgId: string) {
    return this.memberships.filter((m) => m.orgId === orgId && m.role === 'owner').length;
  }
}

class MemoryCatalog implements CatalogRepo {
  products = new Map<string, Product>();
  variants = new Map<string, ProductVariant>();
  costs = new Map<string, CostComponent>();
  channels = new Map<string, SalesChannel>();
  listings = new Map<string, Listing>();
  inventory = new Map<string, InventorySnapshot>();
  orders = new Map<string, OrderRecord>();
  orderLines = new Map<string, OrderLineRecord>();
  financialLines = new Map<string, FinancialLineRecord>();

  async createProduct(p: Omit<Product, 'id' | 'createdAt' | 'updatedAt'>) {
    if (p.sku && [...this.products.values()].some((x) => x.orgId === p.orgId && x.sku === p.sku)) {
      throw conflict(`SKU ${p.sku} already exists in this organization`);
    }
    const ts = nowIso();
    const product: Product = { ...p, id: newId(), createdAt: ts, updatedAt: ts };
    this.products.set(product.id, product);
    return product;
  }
  async getProduct(orgId: string, productId: string) {
    const found = this.products.get(productId);
    return found && found.orgId === orgId ? found : null;
  }
  async listProducts(orgId: string) {
    return [...this.products.values()].filter((p) => p.orgId === orgId);
  }
  async updateProduct(orgId: string, productId: string, patch: Partial<Product>) {
    const found = await this.getProduct(orgId, productId);
    if (!found) return null;
    Object.assign(found, patch, { id: found.id, orgId: found.orgId, updatedAt: nowIso() });
    return found;
  }
  async deleteProduct(orgId: string, productId: string) {
    if (!(await this.getProduct(orgId, productId))) return false;
    this.products.delete(productId);
    for (const [id, v] of this.variants) if (v.productId === productId) this.variants.delete(id);
    for (const [id, c] of this.costs) if (c.productId === productId) this.costs.delete(id);
    for (const [id, l] of this.listings) if (l.productId === productId) this.listings.delete(id);
    return true;
  }
  async createVariant(v: Omit<ProductVariant, 'id' | 'createdAt' | 'updatedAt'>) {
    const ts = nowIso();
    const variant: ProductVariant = { ...v, id: newId(), createdAt: ts, updatedAt: ts };
    this.variants.set(variant.id, variant);
    return variant;
  }
  async listVariants(orgId: string, productId: string) {
    return [...this.variants.values()].filter((v) => v.orgId === orgId && v.productId === productId);
  }
  async createCostComponent(c: Omit<CostComponent, 'id' | 'createdAt' | 'updatedAt'>) {
    const ts = nowIso();
    const cost: CostComponent = { ...c, id: newId(), createdAt: ts, updatedAt: ts };
    this.costs.set(cost.id, cost);
    return cost;
  }
  async listCostComponents(orgId: string, productId: string) {
    return [...this.costs.values()].filter((c) => c.orgId === orgId && c.productId === productId);
  }
  async createChannel(ch: Omit<SalesChannel, 'id' | 'createdAt' | 'updatedAt'>) {
    const ts = nowIso();
    const channel: SalesChannel = { ...ch, id: newId(), createdAt: ts, updatedAt: ts };
    this.channels.set(channel.id, channel);
    return channel;
  }
  async getChannel(orgId: string, channelId: string) {
    const found = this.channels.get(channelId);
    return found && found.orgId === orgId ? found : null;
  }
  async listChannels(orgId: string) {
    return [...this.channels.values()].filter((c) => c.orgId === orgId);
  }
  async createListing(l: Omit<Listing, 'id' | 'createdAt' | 'updatedAt'>) {
    const ts = nowIso();
    const listing: Listing = { ...l, id: newId(), createdAt: ts, updatedAt: ts };
    this.listings.set(listing.id, listing);
    return listing;
  }
  async getListing(orgId: string, listingId: string) {
    const found = this.listings.get(listingId);
    return found && found.orgId === orgId ? found : null;
  }
  async listListings(orgId: string) {
    return [...this.listings.values()].filter((l) => l.orgId === orgId);
  }
  async updateListing(orgId: string, listingId: string, patch: Partial<Listing>) {
    const found = await this.getListing(orgId, listingId);
    if (!found) return null;
    Object.assign(found, patch, { id: found.id, orgId: found.orgId, updatedAt: nowIso() });
    return found;
  }
  async findProductBySku(orgId: string, sku: string) {
    return [...this.products.values()].find((p) => p.orgId === orgId && p.sku === sku) ?? null;
  }
  async findVariantBySku(orgId: string, sku: string) {
    return [...this.variants.values()].find((v) => v.orgId === orgId && v.sku === sku) ?? null;
  }
  async createInventorySnapshot(s: Omit<InventorySnapshot, 'id'>) {
    const snapshot: InventorySnapshot = { ...s, id: newId() };
    this.inventory.set(snapshot.id, snapshot);
    return snapshot;
  }
  async listInventorySnapshots(orgId: string, variantId: string) {
    return [...this.inventory.values()].filter((s) => s.orgId === orgId && s.variantId === variantId);
  }
  async findOrderByExternalId(orgId: string, externalOrderId: string) {
    return [...this.orders.values()].find((o) => o.orgId === orgId && o.externalOrderId === externalOrderId) ?? null;
  }
  async createOrderWithLines(
    order: Omit<OrderRecord, 'id' | 'createdAt'>,
    lines: Omit<OrderLineRecord, 'orgId' | 'createdAt'>[],
    financials: Omit<FinancialLineRecord, 'id' | 'orgId'>[],
  ) {
    const record: OrderRecord = { ...order, id: newId(), createdAt: nowIso() };
    this.orders.set(record.id, record);
    for (const line of lines) {
      const lineRecord: OrderLineRecord = { ...line, id: newId(), orgId: record.orgId, orderId: record.id, createdAt: nowIso() };
      this.orderLines.set(lineRecord.id, lineRecord);
      for (const fin of financials.filter((f) => f.orderLineId === line.id)) {
        const finRecord: FinancialLineRecord = { ...fin, id: newId(), orgId: record.orgId, orderLineId: lineRecord.id };
        this.financialLines.set(finRecord.id, finRecord);
      }
    }
    return record;
  }
  async appendOrderLines(
    orgId: string,
    orderId: string,
    lines: Omit<OrderLineRecord, 'orgId' | 'createdAt'>[],
    financials: Omit<FinancialLineRecord, 'id' | 'orgId'>[],
  ) {
    for (const line of lines) {
      const lineRecord: OrderLineRecord = { ...line, id: newId(), orgId, orderId, createdAt: nowIso() };
      this.orderLines.set(lineRecord.id, lineRecord);
      for (const fin of financials.filter((f) => f.orderLineId === line.id)) {
        const finRecord: FinancialLineRecord = { ...fin, id: newId(), orgId, orderLineId: lineRecord.id };
        this.financialLines.set(finRecord.id, finRecord);
      }
    }
  }
  async listOrderLines(orgId: string, orderId: string) {
    return [...this.orderLines.values()].filter((l) => l.orgId === orgId && l.orderId === orderId);
  }
  async listFinancialLines(orgId: string, orderLineId: string) {
    return [...this.financialLines.values()].filter((f) => f.orgId === orgId && f.orderLineId === orderLineId);
  }
}

class MemoryAnalyses implements AnalysisRepo {
  items = new Map<string, Analysis>();
  async create(a: Omit<Analysis, 'id' | 'createdAt' | 'updatedAt'>) {
    const ts = nowIso();
    const analysis: Analysis = { ...a, id: newId(), createdAt: ts, updatedAt: ts };
    this.items.set(analysis.id, analysis);
    return analysis;
  }
  async get(orgId: string, analysisId: string) {
    const found = this.items.get(analysisId);
    return found && found.orgId === orgId ? found : null;
  }
  async listByOrg(orgId: string) {
    return [...this.items.values()].filter((a) => a.orgId === orgId);
  }
  async updateStatus(orgId: string, analysisId: string, status: Analysis['status']) {
    const found = await this.get(orgId, analysisId);
    if (!found) return null;
    found.status = status;
    found.updatedAt = nowIso();
    return found;
  }
}

class MemoryReports implements ReportRepo {
  items = new Map<string, ReportRecord>();
  async create(r: Omit<ReportRecord, 'id' | 'createdAt' | 'updatedAt'>) {
    const ts = nowIso();
    const report: ReportRecord = { ...r, id: newId(), createdAt: ts, updatedAt: ts };
    this.items.set(report.id, report);
    return report;
  }
  async get(orgId: string, reportId: string) {
    const found = this.items.get(reportId);
    return found && found.orgId === orgId ? found : null;
  }
  async listByOrg(orgId: string) {
    return [...this.items.values()].filter((r) => r.orgId === orgId);
  }
  async update(orgId: string, reportId: string, patch: Partial<ReportRecord>) {
    const found = await this.get(orgId, reportId);
    if (!found) return null;
    Object.assign(found, patch, { id: found.id, orgId: found.orgId, updatedAt: nowIso() });
    return found;
  }
}

export class MemoryActions implements ActionRepo {
  items = new Map<string, ActionRecord>();
  async create(a: Omit<ActionRecord, 'id' | 'createdAt' | 'updatedAt'>) {
    const ts = nowIso();
    const action: ActionRecord = { ...a, id: newId(), createdAt: ts, updatedAt: ts };
    this.items.set(action.id, action);
    return action;
  }
  async get(orgId: string, actionId: string) {
    const found = this.items.get(actionId);
    return found && found.orgId === orgId ? found : null;
  }
  async listByOrg(orgId: string, status?: ActionStatus) {
    return [...this.items.values()].filter((a) => a.orgId === orgId && (!status || a.status === status));
  }
  async update(orgId: string, actionId: string, patch: Partial<ActionRecord>) {
    const found = await this.get(orgId, actionId);
    if (!found) return null;
    Object.assign(found, patch, { id: found.id, orgId: found.orgId, updatedAt: nowIso() });
    return found;
  }
}

class MemoryAudit implements AuditRepo {
  entries: AuditEntry[] = [];
  async append(entry: Omit<AuditEntry, 'id' | 'createdAt'>) {
    this.entries.push({ ...entry, id: newId(), createdAt: nowIso() });
  }
  async listByOrg(orgId: string, limit = 100) {
    return this.entries.filter((e) => e.orgId === orgId).slice(-limit).reverse();
  }
}

export class MemoryStorage implements StorageAdapter {
  objects = new Map<string, Uint8Array>();
  async put(key: string, bytes: Uint8Array) {
    this.objects.set(key, bytes);
  }
  async get(key: string) {
    return this.objects.get(key) ?? null;
  }
}

class MemoryImports implements ImportsRepo {
  items = new Map<string, ImportRecord>();

  private find(orgId: string, previewId: string) {
    return [...this.items.values()].find((i) => i.orgId === orgId && i.previewId === previewId) ?? null;
  }

  async claim(input: ImportClaimInput): Promise<ImportRecord> {
    const existing = this.find(input.orgId, input.previewId);
    if (existing) {
      if (existing.status === 'completed') throw conflict('Import preview already confirmed');
      Object.assign(existing, { ...input, status: 'previewed' as const, updatedAt: nowIso() });
      return existing;
    }
    const ts = nowIso();
    const record: ImportRecord = {
      ...input,
      id: newId(),
      status: 'previewed',
      importedCounts: {},
      errors: [],
      duplicates: [],
      createdAt: ts,
      updatedAt: ts,
    };
    this.items.set(record.id, record);
    return record;
  }

  async recordFailed(input: ImportClaimInput & { errors: unknown[]; duplicates: unknown[] }): Promise<ImportRecord> {
    const existing = this.find(input.orgId, input.previewId);
    if (existing?.status === 'completed') throw conflict('Import preview already confirmed');
    const ts = nowIso();
    if (existing) {
      Object.assign(existing, { ...input, status: 'failed' as const, updatedAt: ts });
      return existing;
    }
    const record: ImportRecord = {
      ...input,
      id: newId(),
      status: 'failed',
      importedCounts: {},
      createdAt: ts,
      updatedAt: ts,
    };
    this.items.set(record.id, record);
    return record;
  }

  async markCompleted(
    orgId: string,
    importId: string,
    result: { importedCounts: Record<string, number>; errors: unknown[]; duplicates: unknown[] },
  ) {
    const found = this.items.get(importId);
    if (!found || found.orgId !== orgId) return null;
    found.status = 'completed';
    found.importedCounts = result.importedCounts;
    found.errors = result.errors;
    found.duplicates = result.duplicates;
    found.updatedAt = nowIso();
    return found;
  }

  async getByPreviewId(orgId: string, previewId: string) {
    return this.find(orgId, previewId);
  }

  async listByOrg(orgId: string, limit = 100) {
    return [...this.items.values()]
      .filter((i) => i.orgId === orgId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }
}

class MemoryInvitations implements InvitationsRepo {
  items = new Map<string, Invitation>();

  constructor(private readonly orgs: MemoryOrgs) {}

  async create(input: {
    orgId: string;
    email: string;
    role: OrgRole;
    tokenHash: string;
    expiresAt: string;
    invitedBy: string | null;
  }): Promise<Invitation> {
    const ts = nowIso();
    const invitation: Invitation = {
      ...input,
      id: newId(),
      acceptedAt: null,
      acceptedBy: null,
      createdAt: ts,
      updatedAt: ts,
    };
    this.items.set(invitation.id, invitation);
    return invitation;
  }

  async listByOrg(orgId: string) {
    return [...this.items.values()].filter((i) => i.orgId === orgId);
  }

  async findPendingByEmail(orgId: string, email: string) {
    return (
      [...this.items.values()].find(
        (i) => i.orgId === orgId && i.email.toLowerCase() === email.toLowerCase() && i.acceptedAt === null,
      ) ?? null
    );
  }

  async delete(orgId: string, invitationId: string) {
    const found = this.items.get(invitationId);
    if (!found || found.orgId !== orgId) return false;
    this.items.delete(invitationId);
    return true;
  }

  async findByTokenHash(tokenHash: string) {
    return [...this.items.values()].find((i) => i.tokenHash === tokenHash) ?? null;
  }

  async acceptInvitation(invitationId: string, userId: string) {
    const invitation = this.items.get(invitationId);
    if (!invitation) throw conflict('Invitation not found');
    invitation.acceptedAt = nowIso();
    invitation.acceptedBy = userId;
    invitation.updatedAt = nowIso();
    const membership = await this.orgs.addMembership({ orgId: invitation.orgId, userId, role: invitation.role });
    return { invitation, membership };
  }
}

/** Bundle of in-memory repos used by tests and local development. */
export function createMemoryRepositories(global: GlobalRepo): Repositories {
  const orgs = new MemoryOrgs();
  const repos: Repositories = {
    orgs,
    catalog: new MemoryCatalog(),
    analyses: new MemoryAnalyses(),
    reports: new MemoryReports(),
    actions: new MemoryActions(),
    audit: new MemoryAudit(),
    invitations: new MemoryInvitations(orgs),
    imports: new MemoryImports(),
    global,
    storage: new MemoryStorage(),
    // In-memory adapter has no transaction log to roll back; the
    // callback receives the same repositories. Atomicity guarantees
    // apply to the Postgres adapter.
    transaction: async (fn) => fn(repos),
  };
  return repos;
}
