import { Readable } from "stream";
import ExcelJS from "exceljs";

/**
 * Streaming reader for large export files (the Salsify channel export).
 *
 * `parseWorkbook` (SheetJS) inflates a whole sheet into one string before parsing it, so a large
 * export fails with "Cannot create a string longer than 0x1fffffe8 characters" (Node's ~512 MB
 * string limit), and holds every column of every row in memory. This reads the first sheet row by
 * row and keeps only the columns `pickColumns` asks for.
 */
export interface StreamedSheet {
  name: string;
  headers: string[];
  /** Field → column index in the original sheet (what `pickColumns` returned). */
  columnMap: Record<string, number>;
  /** Field → index into each row of `data`: rows keep only the picked columns. */
  compactMap: Record<string, number>;
  data: unknown[][];
  /** Data rows with at least one non-empty cell in any column, picked or not. */
  totalRows: number;
}

type PickColumns = (headers: string[]) => Record<string, number>;

const isZip = (buf: Buffer) => buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;

const isEmpty = (v: unknown) => v == null || v === "";

/** ExcelJS cell values can be rich text, hyperlinks, formulas or errors: reduce them to plain values. */
function plain(v: unknown): unknown {
  if (v == null || typeof v !== "object" || v instanceof Date) return v;
  const o = v as Record<string, unknown>;
  if (Array.isArray(o.richText)) return (o.richText as { text?: string }[]).map((r) => r.text ?? "").join("");
  if ("result" in o) return plain(o.result);
  if ("text" in o) return plain(o.text);
  if ("error" in o) return null;
  return String(v);
}

class Compactor {
  headers: string[] = [];
  columnMap: Record<string, number> = {};
  compactMap: Record<string, number> = {};
  data: unknown[][] = [];
  totalRows = 0;
  private keep: number[] = [];

  setHeaders(headers: string[], pick: PickColumns) {
    this.headers = headers;
    this.columnMap = pick(headers);
    this.keep = [...new Set(Object.values(this.columnMap))].sort((a, b) => a - b);
    const pos = new Map(this.keep.map((col, i) => [col, i]));
    this.compactMap = Object.fromEntries(Object.entries(this.columnMap).map(([k, col]) => [k, pos.get(col)!]));
  }

  /** `cell(i)` gives the value of 0-based column i; `anyValue` says whether the row has any non-empty cell. */
  add(cell: (i: number) => unknown, anyValue: boolean) {
    if (!anyValue) return;
    this.totalRows++;
    this.data.push(this.keep.map((col) => {
      const v = cell(col);
      return isEmpty(v) ? null : v;
    }));
  }

  result(name: string): StreamedSheet {
    return { name, headers: this.headers, columnMap: this.columnMap, compactMap: this.compactMap, data: this.data, totalRows: this.totalRows };
  }
}

async function readXlsx(buffer: Buffer, pick: PickColumns): Promise<StreamedSheet | null> {
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from(buffer), {
    entries: "emit",
    sharedStrings: "cache",
    hyperlinks: "ignore",
    styles: "ignore",
    worksheets: "emit",
  });
  for await (const ws of reader) {
    const out = new Compactor();
    let haveHeaders = false;
    for await (const row of ws as AsyncIterable<ExcelJS.Row>) {
      // row.values is 1-based (index 0 is unused) and sparse.
      const values = row.values as unknown[];
      if (!haveHeaders) {
        const headers: string[] = [];
        for (let i = 1; i < values.length; i++) {
          const h = plain(values[i]);
          headers[i - 1] = h != null ? String(h).trim() : "";
        }
        if (headers.every((h) => !h)) continue; // leading blank rows
        for (let i = 0; i < headers.length; i++) headers[i] ??= "";
        out.setHeaders(headers, pick);
        haveHeaders = true;
        continue;
      }
      let any = false;
      for (let i = 1; i < values.length && !any; i++) any = !isEmpty(plain(values[i]));
      out.add((col) => plain(values[col + 1]), any);
    }
    // Only the first sheet is imported (the same as the spreadsheet import).
    // `name` is read from the worksheet reader (ExcelJS sets it from workbook.xml).
    return out.result((ws as unknown as { name?: string }).name ?? "Sheet1");
  }
  return null;
}

/** Minimal streaming CSV reader (RFC 4180 quoting), for channels that export CSV. */
async function readCsv(buffer: Buffer, pick: PickColumns): Promise<StreamedSheet | null> {
  const out = new Compactor();
  let haveHeaders = false;
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  const endRow = () => {
    row.push(field);
    field = "";
    if (!haveHeaders) {
      if (row.some((h) => h.trim())) {
        out.setHeaders(row.map((h) => h.trim()), pick);
        haveHeaders = true;
      }
    } else {
      const r = row;
      out.add((col) => {
        const v = r[col];
        if (v == null || v === "") return null;
        const n = Number(v);
        return v.trim() !== "" && isFinite(n) && !/^0\d/.test(v.trim()) ? n : v;
      }, r.some((v) => v !== ""));
    }
    row = [];
  };

  // Decode in chunks so the file is never one string.
  const decoder = new TextDecoder("utf-8");
  const CHUNK = 8 * 1024 * 1024;
  let start = buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf ? 3 : 0; // BOM
  let prevCR = false;
  // A quote inside a quoted field, seen at the end of a chunk: `""` (escaped quote) or the closing quote.
  let quotePending = false;
  for (; start < buffer.length; start += CHUNK) {
    const text = decoder.decode(buffer.subarray(start, start + CHUNK), { stream: start + CHUNK < buffer.length });
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quotePending) {
        quotePending = false;
        if (c === '"') { field += '"'; continue; }
        inQuotes = false;
      }
      if (inQuotes) {
        if (c === '"') {
          if (i + 1 === text.length) quotePending = true;
          else if (text[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else field += c;
        continue;
      }
      if (c === "\n" && prevCR) { prevCR = false; continue; }
      prevCR = false;
      if (c === '"') inQuotes = true;
      else if (c === ",") { row.push(field); field = ""; }
      else if (c === "\r") { endRow(); prevCR = true; }
      else if (c === "\n") endRow();
      else field += c;
    }
  }
  if (field !== "" || row.length) endRow();
  return haveHeaders ? out.result("Sheet1") : null;
}

/** Reads the first sheet of an xlsx (or a CSV) export, keeping only the columns `pickColumns` maps. */
export async function readExportSheet(data: ArrayBuffer | Buffer, pickColumns: PickColumns): Promise<StreamedSheet | null> {
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
  return isZip(buffer) ? readXlsx(buffer, pickColumns) : readCsv(buffer, pickColumns);
}
