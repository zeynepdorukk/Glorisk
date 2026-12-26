/**
 * Minimal RFC 4180 CSV parser: quoted fields, escaped quotes,
 * embedded commas/newlines, CRLF, BOM. Row numbers in errors refer
 * to physical lines in the original text (header is line 1).
 */

export interface ParsedCsv {
  headers: string[];
  /** Data rows with 1-based physical line numbers (first data row = 2). */
  rows: { lineNumber: number; cells: string[] }[];
}

export function parseCsv(text: string): ParsedCsv {
  const input = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const records: { cells: string[]; startLine: number }[] = [];
  let field = '';
  let record: string[] = [];
  let inQuotes = false;
  let line = 1;
  let recordStartLine = 1;
  let recordHasContent = false;

  const endField = () => {
    record.push(field);
    field = '';
  };
  const endRecord = () => {
    endField();
    if (recordHasContent || record.some((cell) => cell !== '')) {
      records.push({ cells: record, startLine: recordStartLine });
    }
    record = [];
    recordHasContent = false;
    recordStartLine = line;
  };

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i] as string;
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
        if (ch === '\n') line += 1;
      }
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
      recordHasContent = true;
    } else if (ch === ',') {
      endField();
      recordHasContent = true;
    } else if (ch === '\r') {
      // handled with the following \n (or alone)
      if (input[i + 1] !== '\n') {
        line += 1;
        endRecord();
      }
    } else if (ch === '\n') {
      line += 1;
      endRecord();
    } else {
      field += ch;
      recordHasContent = true;
    }
  }
  if (inQuotes) throw new Error(`unterminated quoted field starting near line ${recordStartLine}`);
  if (field !== '' || record.length > 0) endRecord();

  if (records.length === 0) throw new Error('CSV file is empty');
  const [first, ...rest] = records;
  const headers = (first?.cells ?? []).map((h) => h.trim());
  return {
    headers,
    rows: rest.map((record) => ({ lineNumber: record.startLine, cells: record.cells })),
  };
}

/** Normalizes a header for alias matching: lowercase alphanumerics only. */
export function normalizeHeader(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, '');
}
