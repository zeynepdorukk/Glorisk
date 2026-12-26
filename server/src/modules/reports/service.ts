/**
 * Report generation service. Excel workbooks are built with the
 * shared dependency-free writer from the explorer
 * (src/lib/excelReport.js) and stored through the StorageAdapter
 * (R2 in production, memory in dev/tests). PDF rendering lands with
 * the Phase 2 PDF engine decision and fails honestly with 501.
 */

import { buildWorkbook } from '../../../../src/lib/excelReport.js';
import type { Analysis, Repositories } from '../../db/types.js';
import { AppError, notFound, notImplemented } from '../../errors.js';

function flattenRows(label: string, value: unknown, rows: [string, unknown][]): void {
  if (value === null || value === undefined) {
    rows.push([label, '']);
  } else if (Array.isArray(value)) {
    rows.push([label, value.map((entry) => (typeof entry === 'object' ? JSON.stringify(entry) : String(entry))).join('; ')]);
  } else if (typeof value === 'object') {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      flattenRows(`${label}.${key}`, nested, rows);
    }
  } else {
    rows.push([label, value]);
  }
}

function payloadRows(payload: Record<string, unknown>): [string, unknown][] {
  const rows: [string, unknown][] = [];
  for (const [key, value] of Object.entries(payload)) flattenRows(key, value, rows);
  return rows;
}

export function buildAnalysisSheets(analysis: Analysis, generatedAtIso: string) {
  return [
    {
      name: 'Summary',
      rows: [
        ['Glorisk report', analysis.title],
        ['Analysis ID', analysis.id],
        ['Generated', generatedAtIso],
        ['Market', analysis.marketIso3 ?? ''],
        ['Status', analysis.status],
      ],
      boldRows: [0],
    },
    {
      name: 'Inputs',
      rows: [['Item', 'Value'], ...payloadRows(analysis.inputPayload)],
      boldRows: [0],
    },
    {
      name: 'Results',
      rows: [['Item', 'Value'], ...payloadRows(analysis.resultPayload)],
      boldRows: [0],
    },
    {
      name: 'Assumptions & Sources',
      rows: [
        ['Assumptions & sources'],
        ['Duty/tariff values are inputs or sourced tariff lines (USITC HTS general rates; EU CN 2026 conventional rates); verify before committing.'],
        ['Income figures: IMF World Economic Outlook. Trade: UN Comtrade (TOTAL goods). Risk scores: World Bank WDI/WGI via the Glorisk model.'],
        [`https://zeynepdorukk.github.io/Glorisk/`],
      ],
      boldRows: [0],
    },
  ];
}

export async function createReport(
  repos: Repositories,
  actorUserId: string,
  orgId: string,
  input: { analysisId: string; kind: 'excel' | 'pdf' },
) {
  const analysis = await repos.analyses.get(orgId, input.analysisId);
  if (!analysis) throw notFound('Analysis');
  if (input.kind === 'pdf') {
    throw notImplemented('PDF rendering is not available in this build yet; request kind=excel', {
      error: 'pdf_engine_pending',
    });
  }

  const report = await repos.reports.create({
    orgId,
    analysisId: analysis.id,
    createdBy: actorUserId,
    kind: input.kind,
    status: 'generating',
    storageKey: null,
    errorMessage: null,
  });
  const storageKey = `orgs/${orgId}/reports/${report.id}.xlsx`;
  try {
    const sheets = buildAnalysisSheets(analysis, new Date().toISOString());
    const bytes = buildWorkbook(sheets);
    await repos.storage.put(storageKey, bytes);
    const ready = await repos.reports.update(orgId, report.id, { status: 'ready', storageKey });
    await repos.audit.append({
      orgId,
      actorUserId,
      action: 'report.generated',
      entityType: 'reports',
      entityId: report.id,
    });
    return ready ?? report;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await repos.reports.update(orgId, report.id, { status: 'failed', errorMessage: message });
    throw new AppError(500, 'report_generation_failed', `Report generation failed: ${message}`);
  }
}

export async function getReportBytes(repos: Repositories, orgId: string, reportId: string) {
  const report = await repos.reports.get(orgId, reportId);
  if (!report) throw notFound('Report');
  if (report.status !== 'ready' || !report.storageKey) throw notFound('Report file');
  const bytes = await repos.storage.get(report.storageKey);
  if (!bytes) throw notFound('Report file');
  return { report, bytes };
}
