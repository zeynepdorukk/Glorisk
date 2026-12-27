/** Domain types and repository contracts for the unified data layer. */

export type OrgRole = 'owner' | 'admin' | 'analyst' | 'viewer';

export const ROLE_RANK: Record<OrgRole, number> = { viewer: 0, analyst: 1, admin: 2, owner: 3 };

export interface Organization {
  id: string;
  name: string;
  slug: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Membership {
  orgId: string;
  userId: string;
  role: OrgRole;
  createdAt: string;
  updatedAt: string;
}

export interface Product {
  id: string;
  orgId: string;
  name: string;
  sku: string | null;
  productType: string | null;
  description: string | null;
  hsCode: string | null;
  status: 'active' | 'archived';
  createdAt: string;
  updatedAt: string;
}

export interface ProductVariant {
  id: string;
  orgId: string;
  productId: string;
  sku: string | null;
  name: string | null;
  attributes: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export type CostKind = 'unit_cost' | 'freight' | 'packaging' | 'other';
export type CostBasis = 'per_unit' | 'per_kg' | 'per_order' | 'percent_revenue';

export interface CostComponent {
  id: string;
  orgId: string;
  productId: string;
  variantId: string | null;
  kind: CostKind;
  basis: CostBasis;
  amount: number;
  basisValue: number | null;
  currency: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ChannelKind =
  | 'shopify' | 'woocommerce' | 'amazon' | 'ebay' | 'etsy'
  | 'trendyol' | 'hepsiburada' | 'csv' | 'manual' | 'other';

export interface SalesChannel {
  id: string;
  orgId: string;
  kind: ChannelKind;
  name: string;
  externalShopId: string | null;
  /** Ciphertext only; plaintext tokens never reach storage or responses. */
  credentialsEncrypted: string | null;
  credentialsKeyId: string | null;
  status: 'connected' | 'disconnected' | 'error';
  createdAt: string;
  updatedAt: string;
}

export interface Listing {
  id: string;
  orgId: string;
  productId: string;
  variantId: string | null;
  channelId: string;
  externalId: string | null;
  externalUrl: string | null;
  status: 'draft' | 'active' | 'paused' | 'archived';
  listedPrice: number | null;
  currency: string;
  createdAt: string;
  updatedAt: string;
}

export interface InventorySnapshot {
  id: string;
  orgId: string;
  variantId: string;
  quantityOnHand: number;
  unitCostSnapshot: number | null;
  capturedAt: string;
}

export interface OrderRecord {
  id: string;
  orgId: string;
  channelId: string | null;
  /** Provenance for CSV-ingested sales without a connected channel. */
  channelKind: string | null;
  externalOrderId: string;
  orderedAt: string;
  currency: string;
  totalAmount: number | null;
  createdAt: string;
}

export interface OrderLineRecord {
  id: string;
  orgId: string;
  orderId: string;
  productId: string | null;
  variantId: string | null;
  externalSku: string | null;
  quantity: number;
  unitPrice: number;
  createdAt: string;
}

export interface FinancialLineRecord {
  id: string;
  orgId: string;
  orderLineId: string;
  type: 'commission' | 'payment_fee' | 'shipping' | 'refund' | 'discount' | 'other';
  amount: number;
  currency: string;
  occurredAt: string;
}

export type AnalysisStatus = 'draft' | 'finalized' | 'archived';

export interface Analysis {
  id: string;
  orgId: string;
  createdBy: string | null;
  title: string;
  status: AnalysisStatus;
  marketIso3: string | null;
  productId: string | null;
  inputPayload: Record<string, unknown>;
  resultPayload: Record<string, unknown>;
  currency: string;
  createdAt: string;
  updatedAt: string;
}

export type ReportKind = 'excel' | 'pdf';
export type ReportStatus = 'generating' | 'ready' | 'failed';

export interface ReportRecord {
  id: string;
  orgId: string;
  analysisId: string | null;
  createdBy: string | null;
  kind: ReportKind;
  status: ReportStatus;
  storageKey: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ActionStatus =
  | 'draft' | 'pending_approval' | 'approved' | 'rejected'
  | 'executing' | 'executed' | 'failed' | 'cancelled';

export type ActionKind =
  | 'reprice' | 'pause_listing' | 'resume_listing' | 'update_listing' | 'supplier_note' | 'custom';

export interface ActionRecord {
  id: string;
  orgId: string;
  createdBy: string | null;
  kind: ActionKind;
  status: ActionStatus;
  productId: string | null;
  listingId: string | null;
  payload: Record<string, unknown>;
  resultPayload: Record<string, unknown>;
  decidedBy: string | null;
  decidedAt: string | null;
  executedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ImportStatus = 'previewed' | 'completed' | 'failed';

export interface ImportRecord {
  id: string;
  orgId: string;
  createdBy: string | null;
  dataset: string;
  mode: 'strict' | 'partial';
  previewId: string;
  mapping: Record<string, unknown>;
  totalRows: number;
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
  importedCounts: Record<string, number>;
  errors: unknown[];
  duplicates: unknown[];
  status: ImportStatus;
  createdAt: string;
  updatedAt: string;
}

export interface Invitation {
  id: string;
  orgId: string;
  email: string;
  role: OrgRole;
  /** SHA-256 of the raw token. The raw token is never stored. */
  tokenHash: string;
  invitedBy: string | null;
  expiresAt: string;
  acceptedAt: string | null;
  acceptedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuditEntry {
  id: string;
  orgId: string | null;
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  createdAt: string;
}

/* ---------------------------------------------------------- global data */

export interface MarketSummary {
  iso3: string;
  iso2: string | null;
  name: string;
  region: string | null;
  incomeLevel: string | null;
  score: number | null;
  band: string | null;
  grade: string | null;
  rank: number | null;
  percentile: number | null;
  confidence: string | null;
  trajectory: [number, number][];
}

export interface DatasetVersionInfo {
  source: string;
  vintage: string;
  retrievedAt: string | null;
  generatedAt: string | null;
}

export interface OutlookIndicatorData {
  key: string;
  label: string;
  unit: string;
  kind: string;
  points: [number, number][];
}

export interface OutlookData {
  iso3: string;
  edition: string | null;
  baseYear: number | null;
  forecastFrom: number | null;
  indicators: OutlookIndicatorData[];
}

export interface TradePartnerEntry {
  partnerIso3: string;
  valueUsd: number;
  sharePct: number | null;
}

export interface TradeData {
  iso3: string;
  year: number | null;
  worldExports: number | null;
  worldImports: number | null;
  topExports: TradePartnerEntry[];
  topImports: TradePartnerEntry[];
}

export interface TariffLineResult {
  code: string;
  description: string;
  rateText: string;
  adValoremRate: number | null;
  units: string;
}

/* ---------------------------------------------------------- repositories */

export interface OrgRepo {
  /** Atomically creates an organization and its first owner membership. */
  createOrgWithOwner(input: { name: string; slug: string }, ownerUserId: string): Promise<Organization>;
  getOrg(orgId: string): Promise<Organization | null>;
  getOrgBySlug(slug: string): Promise<Organization | null>;
  findMembership(orgId: string, userId: string): Promise<Membership | null>;
  listMembershipsForUser(userId: string): Promise<Membership[]>;
  listMembers(orgId: string): Promise<Membership[]>;
  addMembership(m: { orgId: string; userId: string; role: OrgRole }): Promise<Membership>;
  updateMembershipRole(orgId: string, userId: string, role: OrgRole): Promise<Membership | null>;
  removeMembership(orgId: string, userId: string): Promise<boolean>;
  countOwners(orgId: string): Promise<number>;
}

export interface CatalogRepo {
  createProduct(p: Omit<Product, 'id' | 'createdAt' | 'updatedAt'>): Promise<Product>;
  getProduct(orgId: string, productId: string): Promise<Product | null>;
  listProducts(orgId: string): Promise<Product[]>;
  updateProduct(orgId: string, productId: string, patch: Partial<Product>): Promise<Product | null>;
  deleteProduct(orgId: string, productId: string): Promise<boolean>;
  createVariant(v: Omit<ProductVariant, 'id' | 'createdAt' | 'updatedAt'>): Promise<ProductVariant>;
  listVariants(orgId: string, productId: string): Promise<ProductVariant[]>;
  createCostComponent(c: Omit<CostComponent, 'id' | 'createdAt' | 'updatedAt'>): Promise<CostComponent>;
  listCostComponents(orgId: string, productId: string): Promise<CostComponent[]>;
  createChannel(ch: Omit<SalesChannel, 'id' | 'createdAt' | 'updatedAt'>): Promise<SalesChannel>;
  getChannel(orgId: string, channelId: string): Promise<SalesChannel | null>;
  listChannels(orgId: string): Promise<SalesChannel[]>;
  createListing(l: Omit<Listing, 'id' | 'createdAt' | 'updatedAt'>): Promise<Listing>;
  getListing(orgId: string, listingId: string): Promise<Listing | null>;
  listListings(orgId: string): Promise<Listing[]>;
  updateListing(orgId: string, listingId: string, patch: Partial<Listing>): Promise<Listing | null>;
  findProductBySku(orgId: string, sku: string): Promise<Product | null>;
  findVariantBySku(orgId: string, sku: string): Promise<ProductVariant | null>;
  createInventorySnapshot(s: Omit<InventorySnapshot, 'id'>): Promise<InventorySnapshot>;
  listInventorySnapshots(orgId: string, variantId: string): Promise<InventorySnapshot[]>;
  findOrderByExternalId(orgId: string, externalOrderId: string): Promise<OrderRecord | null>;
  /**
   * Lines carry a caller-chosen temporary `id`; financial rows refer
   * to it via orderLineId and repositories replace it with the real
   * generated id on write.
   */
  createOrderWithLines(
    order: Omit<OrderRecord, 'id' | 'createdAt'>,
    lines: (Omit<OrderLineRecord, 'orgId' | 'createdAt'>)[],
    financials: Omit<FinancialLineRecord, 'id' | 'orgId'>[],
  ): Promise<OrderRecord>;
  appendOrderLines(
    orgId: string,
    orderId: string,
    lines: (Omit<OrderLineRecord, 'orgId' | 'createdAt'>)[],
    financials: Omit<FinancialLineRecord, 'id' | 'orgId'>[],
  ): Promise<void>;
  listOrderLines(orgId: string, orderId: string): Promise<OrderLineRecord[]>;
  listFinancialLines(orgId: string, orderLineId: string): Promise<FinancialLineRecord[]>;
}

export interface AnalysisRepo {
  create(a: Omit<Analysis, 'id' | 'createdAt' | 'updatedAt'>): Promise<Analysis>;
  get(orgId: string, analysisId: string): Promise<Analysis | null>;
  listByOrg(orgId: string): Promise<Analysis[]>;
  updateStatus(orgId: string, analysisId: string, status: AnalysisStatus): Promise<Analysis | null>;
}

export interface ReportRepo {
  create(r: Omit<ReportRecord, 'id' | 'createdAt' | 'updatedAt'>): Promise<ReportRecord>;
  get(orgId: string, reportId: string): Promise<ReportRecord | null>;
  listByOrg(orgId: string): Promise<ReportRecord[]>;
  update(orgId: string, reportId: string, patch: Partial<ReportRecord>): Promise<ReportRecord | null>;
}

export interface ActionRepo {
  create(a: Omit<ActionRecord, 'id' | 'createdAt' | 'updatedAt'>): Promise<ActionRecord>;
  get(orgId: string, actionId: string): Promise<ActionRecord | null>;
  listByOrg(orgId: string, status?: ActionStatus): Promise<ActionRecord[]>;
  update(orgId: string, actionId: string, patch: Partial<ActionRecord>): Promise<ActionRecord | null>;
}

export interface AuditRepo {
  append(entry: Omit<AuditEntry, 'id' | 'createdAt'>): Promise<void>;
  listByOrg(orgId: string, limit?: number): Promise<AuditEntry[]>;
}

export interface GlobalRepo {
  listMarkets(input: { region?: string; query?: string }): Promise<MarketSummary[]>;
  getMarket(iso3: string): Promise<MarketSummary | null>;
  listDatasetVersions(): Promise<DatasetVersionInfo[]>;
  getOutlook(iso3: string): Promise<OutlookData | null>;
  /** Latest published value per market for one WEO indicator key. */
  latestOutlookValues(indicatorKey: string): Promise<Map<string, number>>;
  getTrade(iso3: string): Promise<TradeData | null>;
  searchTariffs(input: { regime: 'hts' | 'eu'; query: string; limit: number }): Promise<TariffLineResult[]>;
}

export interface ImportClaimInput {
  orgId: string;
  createdBy: string | null;
  dataset: string;
  mode: 'strict' | 'partial';
  previewId: string;
  mapping: Record<string, unknown>;
  totalRows: number;
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
}

export interface ImportsRepo {
  /**
   * Claims a preview for confirmation: inserts the import-history row
   * or, when the row exists, locks/reuses it. Throws conflict when
   * the preview was already completed. Safe to call inside the
   * surrounding transaction (Postgres locks the row FOR UPDATE).
   */
  claim(input: ImportClaimInput): Promise<ImportRecord>;
  /** Records a rejected confirmation (strict-mode failures) durably. */
  recordFailed(input: ImportClaimInput & { errors: unknown[]; duplicates: unknown[] }): Promise<ImportRecord>;
  markCompleted(
    orgId: string,
    importId: string,
    result: { importedCounts: Record<string, number>; errors: unknown[]; duplicates: unknown[] },
  ): Promise<ImportRecord | null>;
  getByPreviewId(orgId: string, previewId: string): Promise<ImportRecord | null>;
  listByOrg(orgId: string, limit?: number): Promise<ImportRecord[]>;
}

export interface InvitationsRepo {
  create(input: {
    orgId: string;
    email: string;
    role: OrgRole;
    tokenHash: string;
    expiresAt: string;
    invitedBy: string | null;
  }): Promise<Invitation>;
  listByOrg(orgId: string): Promise<Invitation[]>;
  findPendingByEmail(orgId: string, email: string): Promise<Invitation | null>;
  delete(orgId: string, invitationId: string): Promise<boolean>;
  /** Trusted lookup by token hash (owner connection in Postgres). */
  findByTokenHash(tokenHash: string): Promise<Invitation | null>;
  /**
   * Atomically marks the invitation accepted and inserts the
   * membership. Trusted operation: callers must have already
   * verified token hash, expiry and email match.
   */
  acceptInvitation(invitationId: string, userId: string): Promise<{ invitation: Invitation; membership: Membership }>;
}

export interface StorageAdapter {
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
}

export interface Repositories {
  orgs: OrgRepo;
  catalog: CatalogRepo;
  analyses: AnalysisRepo;
  reports: ReportRepo;
  actions: ActionRepo;
  audit: AuditRepo;
  invitations: InvitationsRepo;
  imports: ImportsRepo;
  global: GlobalRepo;
  storage: StorageAdapter;
  /**
   * Runs fn with repositories bound to one atomic transaction.
   * Postgres joins the ambient transaction; memory is a pass-through
   * (no rollback — documented limitation of the in-memory adapter).
   */
  transaction<T>(fn: (repos: Repositories) => Promise<T>): Promise<T>;
}
