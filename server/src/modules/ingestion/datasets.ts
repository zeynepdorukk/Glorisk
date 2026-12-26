/**
 * Dataset definitions for CSV ingestion: canonical fields with
 * header aliases (for auto column-mapping), required fields, and
 * per-row validation/normalization. Validation produces typed rows
 * plus human-readable errors per field — invalid rows are reported,
 * never silently dropped (the service surfaces every one of them).
 */

import { normalizeHeader } from './csv.js';

export type DatasetKind = 'products' | 'variants' | 'costs' | 'inventory' | 'sales';

export interface FieldDef {
  name: string;
  required: boolean;
  aliases: string[];
}

export const DATASETS: Record<DatasetKind, { label: string; fields: FieldDef[] }> = {
  products: {
    label: 'Products',
    fields: [
      { name: 'sku', required: true, aliases: ['sku', 'product_sku', 'productsku', 'code', 'item_code'] },
      { name: 'name', required: true, aliases: ['name', 'product_name', 'productname', 'product', 'title', 'item_name'] },
      { name: 'product_type', required: false, aliases: ['product_type', 'type', 'category', 'product_category'] },
      { name: 'hs_code', required: false, aliases: ['hs_code', 'hs', 'gtip'] },
      { name: 'description', required: false, aliases: ['description', 'desc'] },
    ],
  },
  variants: {
    label: 'Variants',
    fields: [
      { name: 'product_sku', required: true, aliases: ['product_sku', 'productsku', 'parent_sku', 'product'] },
      { name: 'sku', required: true, aliases: ['sku', 'variant_sku', 'variantsku'] },
      { name: 'name', required: false, aliases: ['name', 'variant_name'] },
      { name: 'attributes', required: false, aliases: ['attributes', 'options'] },
    ],
  },
  costs: {
    label: 'Cost components',
    fields: [
      { name: 'product_sku', required: true, aliases: ['product_sku', 'productsku', 'product'] },
      { name: 'variant_sku', required: false, aliases: ['variant_sku', 'variantsku'] },
      { name: 'kind', required: true, aliases: ['kind', 'cost_type', 'type'] },
      { name: 'basis', required: true, aliases: ['basis', 'cost_basis'] },
      { name: 'amount', required: true, aliases: ['amount', 'cost', 'value'] },
      { name: 'basis_value', required: false, aliases: ['basis_value'] },
      { name: 'currency', required: false, aliases: ['currency'] },
      { name: 'effective_from', required: false, aliases: ['effective_from', 'from', 'date', 'effectivefrom'] },
      { name: 'effective_to', required: false, aliases: ['effective_to', 'to', 'effectiveto'] },
    ],
  },
  inventory: {
    label: 'Inventory snapshots',
    fields: [
      { name: 'variant_sku', required: true, aliases: ['variant_sku', 'variantsku', 'sku'] },
      { name: 'quantity_on_hand', required: true, aliases: ['quantity_on_hand', 'quantity', 'qty', 'stock', 'on_hand'] },
      { name: 'unit_cost', required: false, aliases: ['unit_cost', 'cost', 'unitcost'] },
      { name: 'captured_at', required: false, aliases: ['captured_at', 'date', 'timestamp'] },
    ],
  },
  sales: {
    label: 'Sales lines',
    fields: [
      { name: 'external_order_id', required: true, aliases: ['external_order_id', 'order_id', 'orderid', 'order'] },
      { name: 'ordered_at', required: true, aliases: ['ordered_at', 'order_date', 'date'] },
      { name: 'channel_kind', required: false, aliases: ['channel_kind', 'channel', 'marketplace'] },
      { name: 'product_sku', required: true, aliases: ['product_sku', 'productsku', 'product'] },
      { name: 'variant_sku', required: false, aliases: ['variant_sku', 'variantsku'] },
      { name: 'quantity', required: true, aliases: ['quantity', 'qty'] },
      { name: 'unit_price', required: true, aliases: ['unit_price', 'price'] },
      { name: 'currency', required: false, aliases: ['currency'] },
      { name: 'commission_amount', required: false, aliases: ['commission_amount', 'commission'] },
      { name: 'shipping_amount', required: false, aliases: ['shipping_amount', 'shipping'] },
      { name: 'refund_amount', required: false, aliases: ['refund_amount', 'refund'] },
    ],
  },
};

export interface ProductRow {
  dataset: 'products';
  sku: string;
  name: string;
  productType: string | null;
  hsCode: string | null;
  description: string | null;
}
export interface VariantRow {
  dataset: 'variants';
  productSku: string;
  sku: string;
  name: string | null;
  attributes: Record<string, unknown>;
}
export interface CostRow {
  dataset: 'costs';
  productSku: string;
  variantSku: string | null;
  kind: 'unit_cost' | 'freight' | 'packaging' | 'other';
  basis: 'per_unit' | 'per_kg' | 'per_order' | 'percent_revenue';
  amount: number;
  basisValue: number | null;
  currency: string;
  effectiveFrom: string;
  effectiveTo: string | null;
}
export interface InventoryRow {
  dataset: 'inventory';
  variantSku: string;
  quantityOnHand: number;
  unitCost: number | null;
  /** ISO timestamp, or '' when the file carries none (stamped at write time). */
  capturedAt: string;
}
export interface SalesRow {
  dataset: 'sales';
  externalOrderId: string;
  orderedAt: string;
  channelKind: string | null;
  productSku: string;
  variantSku: string | null;
  quantity: number;
  unitPrice: number;
  currency: string;
  commissionAmount: number | null;
  shippingAmount: number | null;
  refundAmount: number | null;
}
export type NormalizedRow = ProductRow | VariantRow | CostRow | InventoryRow | SalesRow;

/** Suggests a column mapping by normalized header aliases. */
export function suggestMapping(headers: string[], kind: DatasetKind): Record<string, string | null> {
  const byNormalized = new Map(headers.map((h) => [normalizeHeader(h), h]));
  const mapping: Record<string, string | null> = {};
  for (const field of DATASETS[kind].fields) {
    const candidates = [normalizeHeader(field.name), ...field.aliases.map(normalizeHeader)];
    mapping[field.name] = candidates.map((c) => byNormalized.get(c)).find((h) => h !== undefined) ?? null;
  }
  return mapping;
}

const COST_KINDS = ['unit_cost', 'freight', 'packaging', 'other'] as const;
const COST_BASES = ['per_unit', 'per_kg', 'per_order', 'percent_revenue'] as const;

function parseMoney(raw: string, field: string, errors: string[], opts: { required: boolean }): number | null {
  const value = raw.trim();
  if (value === '') {
    if (opts.required) errors.push(`${field} is required`);
    return null;
  }
  if (!/^\d+(\.\d+)?$/.test(value)) {
    errors.push(`${field} must be a non-negative number (got "${raw}")`);
    return null;
  }
  return Number(value);
}

function parsePositiveInt(raw: string, field: string, errors: string[]): number | null {
  const value = raw.trim();
  if (!/^\d+$/.test(value) || Number(value) <= 0) {
    errors.push(`${field} must be a positive integer (got "${raw}")`);
    return null;
  }
  return Number(value);
}

function parseDate(raw: string, field: string, errors: string[], required: boolean): string | null {
  const value = raw.trim();
  if (value === '') {
    if (required) errors.push(`${field} is required`);
    return null;
  }
  const time = Date.parse(value);
  if (!Number.isFinite(time)) {
    errors.push(`${field} must be a valid date (got "${raw}")`);
    return null;
  }
  return new Date(time).toISOString();
}

function requiredText(raw: Record<string, string>, field: string, errors: string[]): string {
  const value = (raw[field] ?? '').trim();
  if (value === '') errors.push(`${field} is required`);
  return value;
}

function optionalText(raw: Record<string, string>, field: string): string | null {
  const value = (raw[field] ?? '').trim();
  return value === '' ? null : value;
}

function parseCurrency(raw: Record<string, string>, errors: string[]): string {
  const value = (raw.currency ?? '').trim().toUpperCase();
  if (value === '') return 'USD';
  if (!/^[A-Z]{3}$/.test(value)) {
    errors.push(`currency must be a 3-letter ISO code (got "${raw.currency}")`);
    return 'USD';
  }
  return value;
}

export function validateRow(kind: DatasetKind, raw: Record<string, string>): { errors: string[]; value: NormalizedRow | null } {
  const errors: string[] = [];
  switch (kind) {
    case 'products': {
      const value: ProductRow = {
        dataset: 'products',
        sku: requiredText(raw, 'sku', errors),
        name: requiredText(raw, 'name', errors),
        productType: optionalText(raw, 'product_type'),
        hsCode: optionalText(raw, 'hs_code'),
        description: optionalText(raw, 'description'),
      };
      return { errors, value: errors.length === 0 ? value : null };
    }
    case 'variants': {
      let attributes: Record<string, unknown> = {};
      const rawAttributes = (raw.attributes ?? '').trim();
      if (rawAttributes !== '') {
        try {
          const parsed: unknown = JSON.parse(rawAttributes);
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object');
          attributes = parsed as Record<string, unknown>;
        } catch {
          errors.push('attributes must be a JSON object (e.g. {"color":"red"})');
        }
      }
      const value: VariantRow = {
        dataset: 'variants',
        productSku: requiredText(raw, 'product_sku', errors),
        sku: requiredText(raw, 'sku', errors),
        name: optionalText(raw, 'name'),
        attributes,
      };
      return { errors, value: errors.length === 0 ? value : null };
    }
    case 'costs': {
      const kindRaw = (raw.kind ?? '').trim();
      const basisRaw = (raw.basis ?? '').trim();
      if (!(COST_KINDS as readonly string[]).includes(kindRaw)) errors.push(`kind must be one of ${COST_KINDS.join(', ')} (got "${kindRaw}")`);
      if (!(COST_BASES as readonly string[]).includes(basisRaw)) errors.push(`basis must be one of ${COST_BASES.join(', ')} (got "${basisRaw}")`);
      const effectiveFrom = parseDate(raw.effective_from ?? '', 'effective_from', errors, false) ?? new Date().toISOString().slice(0, 10);
      const effectiveTo = parseDate(raw.effective_to ?? '', 'effective_to', errors, false);
      const value: CostRow = {
        dataset: 'costs',
        productSku: requiredText(raw, 'product_sku', errors),
        variantSku: optionalText(raw, 'variant_sku'),
        kind: kindRaw as CostRow['kind'],
        basis: basisRaw as CostRow['basis'],
        amount: parseMoney(raw.amount ?? '', 'amount', errors, { required: true }) ?? 0,
        basisValue: parseMoney(raw.basis_value ?? '', 'basis_value', errors, { required: false }),
        currency: parseCurrency(raw, errors),
        effectiveFrom,
        effectiveTo,
      };
      return { errors, value: errors.length === 0 ? value : null };
    }
    case 'inventory': {
      const quantityRaw = (raw.quantity_on_hand ?? '').trim();
      let quantity: number | null = null;
      if (!/^\d+(\.\d+)?$/.test(quantityRaw)) errors.push(`quantity_on_hand must be a non-negative number (got "${raw.quantity_on_hand ?? ''}")`);
      else quantity = Number(quantityRaw);
      const value: InventoryRow = {
        dataset: 'inventory',
        variantSku: requiredText(raw, 'variant_sku', errors),
        quantityOnHand: quantity ?? 0,
        unitCost: parseMoney(raw.unit_cost ?? '', 'unit_cost', errors, { required: false }),
        capturedAt: parseDate(raw.captured_at ?? '', 'captured_at', errors, false) ?? '',
      };
      return { errors, value: errors.length === 0 ? value : null };
    }
    case 'sales': {
      const value: SalesRow = {
        dataset: 'sales',
        externalOrderId: requiredText(raw, 'external_order_id', errors),
        orderedAt: parseDate(raw.ordered_at ?? '', 'ordered_at', errors, true) ?? '',
        channelKind: optionalText(raw, 'channel_kind'),
        productSku: requiredText(raw, 'product_sku', errors),
        variantSku: optionalText(raw, 'variant_sku'),
        quantity: parsePositiveInt(raw.quantity ?? '', 'quantity', errors) ?? 0,
        unitPrice: parseMoney(raw.unit_price ?? '', 'unit_price', errors, { required: true }) ?? 0,
        currency: parseCurrency(raw, errors),
        commissionAmount: parseMoney(raw.commission_amount ?? '', 'commission_amount', errors, { required: false }),
        shippingAmount: parseMoney(raw.shipping_amount ?? '', 'shipping_amount', errors, { required: false }),
        refundAmount: parseMoney(raw.refund_amount ?? '', 'refund_amount', errors, { required: false }),
      };
      return { errors, value: errors.length === 0 ? value : null };
    }
  }
}

/** Business key used for in-file and against-database duplicate detection. */
export function duplicateKey(kind: DatasetKind, row: NormalizedRow): string {
  switch (kind) {
    case 'products':
      return `sku:${(row as ProductRow).sku}`;
    case 'variants':
      return `sku:${(row as VariantRow).sku}`;
    case 'costs': {
      const r = row as CostRow;
      return `cost:${r.productSku}|${r.variantSku ?? ''}|${r.kind}|${r.basis}|${r.effectiveFrom}`;
    }
    case 'inventory': {
      const r = row as InventoryRow;
      return `inv:${r.variantSku}|${r.capturedAt}`;
    }
    case 'sales': {
      const r = row as SalesRow;
      return `sale:${r.externalOrderId}|${r.productSku}|${r.variantSku ?? ''}|${r.quantity}|${r.unitPrice}`;
    }
  }
}
