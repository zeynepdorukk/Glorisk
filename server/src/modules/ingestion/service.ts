/**
 * CSV ingestion orchestration: parse -> map columns -> validate ->
 * resolve references -> detect duplicates -> preview -> confirm.
 *
 * Nothing is written during preview. Confirmation recomputes the
 * preview server-side and verifies the previewId (a hash of org,
 * dataset, file content and resolved mapping), so what the user
 * confirmed is exactly what gets written. Invalid rows are always
 * reported back to the caller — in strict mode they block the whole
 * import, in partial mode they are returned in `errors` alongside
 * the import result. They are never silently discarded.
 */

import type { Repositories } from '../../db/types.js';
import { unprocessable, validationError } from '../../errors.js';
import { parseCsv } from './csv.js';
import {
  DATASETS,
  duplicateKey,
  suggestMapping,
  validateRow,
  type CostRow,
  type DatasetKind,
  type InventoryRow,
  type NormalizedRow,
  type ProductRow,
  type SalesRow,
  type VariantRow,
} from './datasets.js';

const MAX_ROWS = 5000;
const PREVIEW_ROW_CAP = 100;

export interface RowIssue {
  rowNumber: number;
  errors: string[];
  row: Record<string, string>;
}

export interface DuplicateIssue {
  rowNumber: number;
  reason: 'duplicate_in_file' | 'exists_in_database';
  key: string;
}

interface PreparedRow {
  rowNumber: number;
  value: NormalizedRow;
  raw: Record<string, string>;
  productId?: string;
  variantId?: string;
}

interface PreparedImport {
  dataset: DatasetKind;
  previewId: string;
  mapping: Record<string, string | null>;
  headers: string[];
  totalRows: number;
  candidates: PreparedRow[];
  errors: RowIssue[];
  duplicates: DuplicateIssue[];
}

export interface ImportPreview {
  dataset: DatasetKind;
  previewId: string;
  mapping: Record<string, string | null>;
  detectedHeaders: string[];
  totalRows: number;
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
  rows: NormalizedRow[];
  rowsTruncated: boolean;
  errors: RowIssue[];
  duplicates: DuplicateIssue[];
}

function resolveMapping(
  kind: DatasetKind,
  headers: string[],
  userMapping: Record<string, string | null> | undefined,
): Record<string, string | null> {
  const mapping = suggestMapping(headers, kind);
  const problems: string[] = [];
  if (userMapping) {
    for (const [field, header] of Object.entries(userMapping)) {
      if (!DATASETS[kind].fields.some((f) => f.name === field)) {
        problems.push(`unknown canonical field "${field}" for dataset ${kind}`);
        continue;
      }
      if (header !== null && !headers.includes(header)) {
        problems.push(`mapped header "${header}" for field "${field}" is not present in the file`);
        continue;
      }
      mapping[field] = header;
    }
  }
  const missing = DATASETS[kind].fields
    .filter((f) => f.required && !mapping[f.name])
    .map((f) => f.name);
  if (missing.length > 0) problems.push(`required columns not mapped: ${missing.join(', ')}`);
  if (problems.length > 0) {
    throw validationError('Column mapping is incomplete or invalid', { mappingProblems: problems, detectedHeaders: headers });
  }
  return mapping;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function prepareImport(
  repos: Repositories,
  orgId: string,
  kind: DatasetKind,
  csvText: string,
  userMapping: Record<string, string | null> | undefined,
): Promise<PreparedImport> {
  let parsed;
  try {
    parsed = parseCsv(csvText);
  } catch (error) {
    throw validationError(`CSV parse error: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (parsed.rows.length > MAX_ROWS) {
    throw validationError(`CSV has ${parsed.rows.length} data rows; the limit is ${MAX_ROWS} per import`);
  }
  const mapping = resolveMapping(kind, parsed.headers, userMapping);
  const headerIndex = new Map(parsed.headers.map((header, index) => [header, index]));

  const errors: RowIssue[] = [];
  const duplicates: DuplicateIssue[] = [];
  const candidates: PreparedRow[] = [];
  const seenInFile = new Map<string, number>();

  for (const row of parsed.rows) {
    const raw: Record<string, string> = {};
    for (const field of DATASETS[kind].fields) {
      const header = mapping[field.name];
      const index = header ? headerIndex.get(header) : undefined;
      raw[field.name] = index === undefined ? '' : (row.cells[index] ?? '').trim();
    }
    const rowErrors: string[] = [];
    if (row.cells.length !== parsed.headers.length) {
      rowErrors.push(`expected ${parsed.headers.length} columns, found ${row.cells.length}`);
    }
    const { errors: fieldErrors, value } = validateRow(kind, raw);
    rowErrors.push(...fieldErrors);
    if (value === null || rowErrors.length > 0) {
      errors.push({ rowNumber: row.lineNumber, errors: rowErrors, row: raw });
      continue;
    }
    const key = duplicateKey(kind, value);
    if (seenInFile.has(key)) {
      duplicates.push({ rowNumber: row.lineNumber, reason: 'duplicate_in_file', key });
      continue;
    }
    seenInFile.set(key, row.lineNumber);
    candidates.push({ rowNumber: row.lineNumber, value, raw });
  }

  // Reference resolution + against-database duplicate detection.
  const surviving: PreparedRow[] = [];
  for (const candidate of candidates) {
    const resolved = await resolveReferences(repos, orgId, kind, candidate);
    if ('error' in resolved) {
      errors.push({ rowNumber: candidate.rowNumber, errors: [resolved.error], row: candidate.raw });
      continue;
    }
    if ('duplicateKey' in resolved) {
      duplicates.push({ rowNumber: candidate.rowNumber, reason: 'exists_in_database', key: resolved.duplicateKey });
      continue;
    }
    surviving.push(resolved.prepared);
  }

  const previewId = await sha256Hex(`${orgId}|${kind}|${csvText}|${JSON.stringify(mapping)}`);
  errors.sort((a, b) => a.rowNumber - b.rowNumber);
  duplicates.sort((a, b) => a.rowNumber - b.rowNumber);
  return {
    dataset: kind,
    previewId,
    mapping,
    headers: parsed.headers,
    totalRows: parsed.rows.length,
    candidates: surviving,
    errors,
    duplicates,
  };
}

async function resolveReferences(
  repos: Repositories,
  orgId: string,
  kind: DatasetKind,
  candidate: PreparedRow,
): Promise<{ prepared: PreparedRow } | { error: string } | { duplicateKey: string }> {
  const catalog = repos.catalog;
  switch (kind) {
    case 'products': {
      const row = candidate.value as ProductRow;
      const existing = await catalog.findProductBySku(orgId, row.sku);
      if (existing) return { duplicateKey: duplicateKey(kind, row) };
      return { prepared: candidate };
    }
    case 'variants': {
      const row = candidate.value as VariantRow;
      const product = await catalog.findProductBySku(orgId, row.productSku);
      if (!product) return { error: `product_sku "${row.productSku}" not found — import products first` };
      const existing = await catalog.findVariantBySku(orgId, row.sku);
      if (existing) return { duplicateKey: duplicateKey(kind, row) };
      return { prepared: { ...candidate, productId: product.id } };
    }
    case 'costs': {
      const row = candidate.value as CostRow;
      const product = await catalog.findProductBySku(orgId, row.productSku);
      if (!product) return { error: `product_sku "${row.productSku}" not found — import products first` };
      let variantId: string | undefined;
      if (row.variantSku) {
        const variant = await catalog.findVariantBySku(orgId, row.variantSku);
        if (!variant || variant.productId !== product.id) {
          return { error: `variant_sku "${row.variantSku}" not found for product "${row.productSku}"` };
        }
        variantId = variant.id;
      }
      const existing = await catalog.listCostComponents(orgId, product.id);
      const dup = existing.some(
        (c) =>
          (c.variantId ?? null) === (variantId ?? null) &&
          c.kind === row.kind &&
          c.basis === row.basis &&
          c.effectiveFrom === row.effectiveFrom,
      );
      if (dup) return { duplicateKey: duplicateKey(kind, row) };
      return { prepared: { ...candidate, productId: product.id, variantId } };
    }
    case 'inventory': {
      const row = candidate.value as InventoryRow;
      const variant = await catalog.findVariantBySku(orgId, row.variantSku);
      if (!variant) return { error: `variant_sku "${row.variantSku}" not found — import products and variants first` };
      if (row.capturedAt) {
        const existing = await catalog.listInventorySnapshots(orgId, variant.id);
        if (existing.some((s) => s.capturedAt === row.capturedAt)) return { duplicateKey: duplicateKey(kind, row) };
      }
      return { prepared: { ...candidate, variantId: variant.id, productId: variant.productId } };
    }
    case 'sales': {
      const row = candidate.value as SalesRow;
      const product = await catalog.findProductBySku(orgId, row.productSku);
      if (!product) return { error: `product_sku "${row.productSku}" not found — import products first` };
      let variantId: string | undefined;
      if (row.variantSku) {
        const variant = await catalog.findVariantBySku(orgId, row.variantSku);
        if (!variant || variant.productId !== product.id) {
          return { error: `variant_sku "${row.variantSku}" not found for product "${row.productSku}"` };
        }
        variantId = variant.id;
      }
      const existingOrder = await catalog.findOrderByExternalId(orgId, row.externalOrderId);
      if (existingOrder) {
        const lines = await catalog.listOrderLines(orgId, existingOrder.id);
        const dup = lines.some(
          (l) => l.productId === product.id && (l.variantId ?? null) === (variantId ?? null) && l.quantity === row.quantity && l.unitPrice === row.unitPrice,
        );
        if (dup) return { duplicateKey: duplicateKey(kind, row) };
      }
      return { prepared: { ...candidate, productId: product.id, variantId } };
    }
  }
}

export async function previewImport(
  repos: Repositories,
  orgId: string,
  kind: DatasetKind,
  csvText: string,
  userMapping?: Record<string, string | null>,
): Promise<ImportPreview> {
  const prepared = await prepareImport(repos, orgId, kind, csvText, userMapping);
  const rows = prepared.candidates.map((c) => c.value);
  return {
    dataset: kind,
    previewId: prepared.previewId,
    mapping: prepared.mapping,
    detectedHeaders: prepared.headers,
    totalRows: prepared.totalRows,
    validCount: prepared.candidates.length,
    invalidCount: prepared.errors.length,
    duplicateCount: prepared.duplicates.length,
    rows: rows.slice(0, PREVIEW_ROW_CAP),
    rowsTruncated: rows.length > PREVIEW_ROW_CAP,
    errors: prepared.errors,
    duplicates: prepared.duplicates,
  };
}

export interface ImportResult {
  previewId: string;
  mode: 'strict' | 'partial';
  totalRows: number;
  imported: Record<string, number>;
  errors: RowIssue[];
  duplicates: DuplicateIssue[];
}

export async function confirmImport(
  repos: Repositories,
  actorUserId: string,
  orgId: string,
  kind: DatasetKind,
  csvText: string,
  userMapping: Record<string, string | null> | undefined,
  previewId: string,
  mode: 'strict' | 'partial',
): Promise<ImportResult> {
  const prepared = await prepareImport(repos, orgId, kind, csvText, userMapping);
  if (prepared.previewId !== previewId) {
    throw unprocessable('Preview has changed or expired; re-run preview before confirming', {
      expectedPreviewId: prepared.previewId,
    });
  }
  const importMeta = {
    orgId,
    createdBy: actorUserId,
    dataset: kind,
    mode,
    previewId: prepared.previewId,
    mapping: prepared.mapping,
    totalRows: prepared.totalRows,
    validCount: prepared.candidates.length,
    invalidCount: prepared.errors.length,
    duplicateCount: prepared.duplicates.length,
  };

  if (mode === 'strict' && prepared.errors.length > 0) {
    // Persist the rejected attempt (with every invalid row) before
    // refusing, in its own transaction so the record survives.
    await repos.imports.recordFailed({
      ...importMeta,
      errors: prepared.errors as unknown[],
      duplicates: prepared.duplicates as unknown[],
    });
    throw unprocessable('Import contains invalid rows; fix them or confirm with mode=partial', {
      errors: prepared.errors,
      duplicates: prepared.duplicates,
    });
  }

  const imported: Record<string, number> = {};
  const bump = (key: string) => {
    imported[key] = (imported[key] ?? 0) + 1;
  };

  // All writes plus the import-history completion run in ONE
  // transaction. The claim locks the import row (Postgres) so a
  // concurrent confirm of the same preview cannot double-import:
  // the loser blocks, then sees the completed status and conflicts.
  await repos.transaction(async (txRepos) => {
    const catalog = txRepos.catalog;
    const importRow = await txRepos.imports.claim(importMeta);

  switch (kind) {
    case 'products': {
      for (const candidate of prepared.candidates) {
        const row = candidate.value as ProductRow;
        await catalog.createProduct({
          orgId,
          name: row.name,
          sku: row.sku,
          productType: row.productType,
          description: row.description,
          hsCode: row.hsCode,
          status: 'active',
        });
        bump('products');
      }
      break;
    }
    case 'variants': {
      for (const candidate of prepared.candidates) {
        const row = candidate.value as VariantRow;
        await catalog.createVariant({
          orgId,
          productId: candidate.productId as string,
          sku: row.sku,
          name: row.name,
          attributes: row.attributes,
        });
        bump('variants');
      }
      break;
    }
    case 'costs': {
      for (const candidate of prepared.candidates) {
        const row = candidate.value as CostRow;
        await catalog.createCostComponent({
          orgId,
          productId: candidate.productId as string,
          variantId: candidate.variantId ?? null,
          kind: row.kind,
          basis: row.basis,
          amount: row.amount,
          basisValue: row.basisValue,
          currency: row.currency,
          effectiveFrom: row.effectiveFrom,
          effectiveTo: row.effectiveTo,
        });
        bump('cost_components');
      }
      break;
    }
    case 'inventory': {
      const capturedAt = new Date().toISOString();
      for (const candidate of prepared.candidates) {
        const row = candidate.value as InventoryRow;
        await catalog.createInventorySnapshot({
          orgId,
          variantId: candidate.variantId as string,
          quantityOnHand: row.quantityOnHand,
          unitCostSnapshot: row.unitCost,
          capturedAt: row.capturedAt || capturedAt,
        });
        bump('inventory_snapshots');
      }
      break;
    }
    case 'sales': {
      const groups = new Map<string, PreparedRow[]>();
      for (const candidate of prepared.candidates) {
        const row = candidate.value as SalesRow;
        const existing = groups.get(row.externalOrderId) ?? [];
        existing.push(candidate);
        groups.set(row.externalOrderId, existing);
      }
      for (const [externalOrderId, group] of groups) {
        const first = group[0] as PreparedRow;
        const firstRow = first.value as SalesRow;
        const lines = group.map((candidate, index) => {
          const row = candidate.value as SalesRow;
          return {
            id: `line-${index}`,
            orderId: '',
            productId: candidate.productId ?? null,
            variantId: candidate.variantId ?? null,
            externalSku: row.variantSku ?? row.productSku,
            quantity: row.quantity,
            unitPrice: row.unitPrice,
          };
        });
        const financials = group.flatMap((candidate, index) => {
          const row = candidate.value as SalesRow;
          const out: { orderLineId: string; type: 'commission' | 'shipping' | 'refund'; amount: number; currency: string; occurredAt: string }[] = [];
          if (row.commissionAmount !== null) out.push({ orderLineId: `line-${index}`, type: 'commission', amount: row.commissionAmount, currency: row.currency, occurredAt: row.orderedAt });
          if (row.shippingAmount !== null) out.push({ orderLineId: `line-${index}`, type: 'shipping', amount: row.shippingAmount, currency: row.currency, occurredAt: row.orderedAt });
          if (row.refundAmount !== null) out.push({ orderLineId: `line-${index}`, type: 'refund', amount: row.refundAmount, currency: row.currency, occurredAt: row.orderedAt });
          return out;
        });
        const totalAmount = group.reduce((sum, c) => sum + (c.value as SalesRow).quantity * (c.value as SalesRow).unitPrice, 0);
        const existingOrder = await catalog.findOrderByExternalId(orgId, externalOrderId);
        if (existingOrder) {
          await catalog.appendOrderLines(orgId, existingOrder.id, lines, financials);
        } else {
          await catalog.createOrderWithLines(
            {
              orgId,
              channelId: null,
              channelKind: firstRow.channelKind,
              externalOrderId,
              orderedAt: firstRow.orderedAt,
              currency: firstRow.currency,
              totalAmount,
            },
            lines,
            financials,
          );
          bump('orders');
        }
        imported['order_lines'] = (imported['order_lines'] ?? 0) + group.length;
        for (const fin of financials) bump('financial_lines');
      }
      break;
    }
  }

    await txRepos.imports.markCompleted(orgId, importRow.id, {
      importedCounts: imported,
      errors: prepared.errors,
      duplicates: prepared.duplicates,
    });
    await txRepos.audit.append({
      orgId,
      actorUserId,
      action: 'import.completed',
      entityType: 'imports',
      entityId: importRow.id,
    });
  });

  return {
    previewId: prepared.previewId,
    mode,
    totalRows: prepared.totalRows,
    imported,
    errors: prepared.errors,
    duplicates: prepared.duplicates,
  };
}
