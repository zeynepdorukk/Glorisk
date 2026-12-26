/**
 * Type declarations for the shared deterministic engines in
 * src/lib/*.js. Single source of truth stays in the frontend tree;
 * the backend imports the same modules so scoring, pricing and
 * workbook output can never drift between explorer and API.
 */

declare module '*/src/lib/profitModel.js' {
  export interface ProfitInputs {
    productCost: number;
    salePrice: number;
    annualUnits: number;
    unitLogistics: number;
    annualOperating: number;
    tariff: number;
    investment: number;
  }
  export interface ProfitResult {
    inputs: ProfitInputs;
    entryUnitCost: number;
    annualRevenue: number;
    annualLandedCost: number;
    annualCost: number;
    pretaxProfit: number;
    margin: number | null;
    unitProfit: number;
    breakEvenUnits: number | null;
    roi: number | null;
    paybackYears: number | null;
  }
  export const ENTRY_MODES: readonly { id: string; label: string }[];
  export const MAX_TARIFF: number;
  export const DEFAULT_INPUTS: Readonly<ProfitInputs>;
  export function normalizeInputs(raw?: Record<string, unknown>): ProfitInputs;
  export function validateInputs(raw?: Record<string, unknown>): string[];
  export function computeProfit(raw?: Record<string, unknown>): ProfitResult;
  export function compareScenarios(
    raw: Record<string, unknown>,
    scenarios: Record<string, Record<string, unknown>>,
  ): Record<string, ProfitResult>;
}

declare module '*/src/lib/marketAnalysis.js' {
  export type IncomeTier = 'low' | 'middle' | 'high' | null;
  export interface IncomeAssessment {
    regionalMedian: number | null;
    worldMedian: number | null;
    ratioToWorld: number | null;
    tier: IncomeTier;
  }
  export interface PriceScenario {
    id: string;
    price: number;
    floored: boolean;
    recommended: boolean;
    unitProfit: number;
    margin: number | null;
    pretaxProfit: number;
    breakEvenUnits: number | null;
  }
  export function median(values: number[]): number | null;
  export function incomeAssessment(
    targetGdpPerCapita: number | null | undefined,
    regionalValues: (number | null)[],
    worldValues: (number | null)[],
  ): IncomeAssessment;
  export function incomeAdjustment(ratioToWorld: number | null | undefined): number;
  export function priceScenarios(
    rawInputs: Record<string, unknown>,
    options?: { ratioToWorld?: number | null; segment?: string },
  ): { costFloor: number; adjustment: number; scenarios: PriceScenario[] };
}

declare module '*/src/lib/excelReport.js' {
  export interface SheetInput {
    name: string;
    rows: unknown[][];
    boldRows?: number[];
  }
  export function buildWorkbook(sheets: SheetInput[], date?: Date): Uint8Array;
}

declare module '*/src/lib/riskModel.js' {
  export interface RiskBand {
    id: string;
    label: string;
    color: string;
  }
  export const GRADE_BY_BAND: Record<string, string>;
  export function bandThresholds(scores: number[]): number[];
  export function bandFor(score: number | null | undefined, thresholds: number[]): RiskBand | null;
}
