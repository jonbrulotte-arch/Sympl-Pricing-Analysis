/**
 * Database backup & restore.
 *
 * A backup is a gzipped text file, one JSON value per line:
 *   #{"type":"header", ...}                       format, version, when, by whom, every table's columns
 *   #{"type":"table","name":"Product","columns":[...]}
 *   {"id":"...","sku":"..."}                      one line per row, exactly as Postgres's row_to_json wrote it
 *   ...
 *   #{"type":"end","rows":{"Product":123, ...}}   present only when the backup finished
 * Control lines start with "#", so a row can never be mistaken for one.
 *
 * Rows are never parsed in JavaScript: they're written as Postgres produced them and restored with
 * json_populate_recordset, so decimals, dates and binary values (the logo) round-trip exactly.
 * Tables are read and restored in chunks, so the file size isn't limited by memory.
 */
import { createReadStream, createWriteStream } from "fs";
import { createGunzip, createGzip } from "zlib";
import { createInterface } from "readline";
import { once } from "events";
import { prisma } from "@/lib/prisma";

export const BACKUP_FORMAT = "sympl-pricing-backup";
export const BACKUP_VERSION = 1;
const READ_CHUNK = 2000;
const WRITE_CHUNK_ROWS = 1000;
const WRITE_CHUNK_CHARS = 8 * 1024 * 1024;

export interface TableInfo {
  name: string;
  columns: string[];
  primaryKey: string[];
}

export interface BackupHeader {
  type: "header";
  format: string;
  version: number;
  createdAt: string;
  createdBy: string | null;
  note: string | null;
  tables: { name: string; columns: string[] }[];
}

/** The app's tables (Prisma's bookkeeping tables excluded), parents before children. */
export async function loadTableCatalog(): Promise<TableInfo[]> {
  const [tables, columns, pks, fks] = await Promise.all([
    prisma.$queryRawUnsafe<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name NOT LIKE '\\_prisma%'`,
    ),
    prisma.$queryRawUnsafe<{ table_name: string; column_name: string }[]>(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND (is_generated = 'NEVER' OR is_generated IS NULL)
       ORDER BY table_name, ordinal_position`,
    ),
    prisma.$queryRawUnsafe<{ table_name: string; column_name: string }[]>(
      `SELECT kcu.table_name, kcu.column_name
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu
         ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
       WHERE tc.table_schema = 'public' AND tc.constraint_type = 'PRIMARY KEY'
       ORDER BY kcu.table_name, kcu.ordinal_position`,
    ),
    prisma.$queryRawUnsafe<{ child: string; parent: string }[]>(
      `SELECT DISTINCT tc.table_name AS child, ccu.table_name AS parent
       FROM information_schema.table_constraints tc
       JOIN information_schema.constraint_column_usage ccu
         ON tc.constraint_name = ccu.constraint_name AND tc.table_schema = ccu.table_schema
       WHERE tc.table_schema = 'public' AND tc.constraint_type = 'FOREIGN KEY'`,
    ),
  ]);

  const names = tables.map((t) => t.table_name).sort();
  const colsBy = new Map<string, string[]>();
  for (const c of columns) colsBy.set(c.table_name, [...(colsBy.get(c.table_name) ?? []), c.column_name]);
  const pkBy = new Map<string, string[]>();
  for (const k of pks) pkBy.set(k.table_name, [...(pkBy.get(k.table_name) ?? []), k.column_name]);

  // Topological order: a table comes after every table it references (self-references ignored).
  const parents = new Map(names.map((n) => [n, new Set<string>()]));
  for (const fk of fks) if (fk.child !== fk.parent && parents.has(fk.child) && parents.has(fk.parent)) parents.get(fk.child)!.add(fk.parent);
  const ordered: string[] = [];
  const placed = new Set<string>();
  while (ordered.length < names.length) {
    const next = names.filter((n) => !placed.has(n) && [...parents.get(n)!].every((p) => placed.has(p)));
    if (next.length === 0) {
      // A reference cycle: place the rest alphabetically (restore reports any FK error and rolls back).
      ordered.push(...names.filter((n) => !placed.has(n)));
      break;
    }
    for (const n of next) {
      ordered.push(n);
      placed.add(n);
    }
  }
  return ordered.map((name) => ({ name, columns: colsBy.get(name) ?? [], primaryKey: pkBy.get(name) ?? [] }));
}

const q = (ident: string) => `"${ident.replace(/"/g, '""')}"`;

/** Writes a complete backup to `filePath`. Returns the row count per table. */
export async function writeBackup(
  filePath: string,
  meta: { createdBy: string | null; note: string | null },
): Promise<{ rows: Record<string, number>; totalRows: number; createdAt: string }> {
  const catalog = await loadTableCatalog();
  const createdAt = new Date().toISOString();
  const gzip = createGzip({ level: 6 });
  const out = createWriteStream(filePath);
  gzip.pipe(out);
  const write = async (line: string) => {
    if (!gzip.write(line + "\n")) await once(gzip, "drain");
  };

  const rows: Record<string, number> = {};
  try {
    const header: BackupHeader = {
      type: "header",
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      createdAt,
      createdBy: meta.createdBy,
      note: meta.note,
      tables: catalog.map((t) => ({ name: t.name, columns: t.columns })),
    };
    await write("#" + JSON.stringify(header));

    // One read-only snapshot, so the backup is consistent even while people keep working.
    await prisma.$transaction(
      async (tx) => {
        for (const t of catalog) {
          await write("#" + JSON.stringify({ type: "table", name: t.name, columns: t.columns }));
          // A cursor reads the table once, in order, a chunk at a time (OFFSET paging re-reads earlier rows).
          const order = (t.primaryKey.length ? t.primaryKey : t.columns.slice(0, 1)).map(q).join(", ");
          await tx.$executeRawUnsafe(`DECLARE backup_rows NO SCROLL CURSOR FOR SELECT row_to_json(t)::text AS r FROM ${q(t.name)} t ORDER BY ${order}`);
          let count = 0;
          for (;;) {
            const chunk = await tx.$queryRawUnsafe<{ r: string }[]>(`FETCH ${READ_CHUNK} FROM backup_rows`);
            for (const { r } of chunk) await write(r);
            count += chunk.length;
            if (chunk.length < READ_CHUNK) break;
          }
          await tx.$executeRawUnsafe("CLOSE backup_rows");
          rows[t.name] = count;
        }
      },
      { timeout: 60 * 60_000, maxWait: 60_000, isolationLevel: "RepeatableRead" },
    );

    await write("#" + JSON.stringify({ type: "end", rows }));
  } finally {
    gzip.end();
    await once(out, "close");
  }
  return { rows, totalRows: Object.values(rows).reduce((a, b) => a + b, 0), createdAt };
}

/** Reads a backup's lines in order, handing control lines (parsed) and row lines (raw text) to the callbacks. */
async function readBackup(
  filePath: string,
  onControl: (c: Record<string, unknown>) => void | Promise<void>,
  onRow?: (line: string) => void | Promise<void>,
): Promise<void> {
  const input = createReadStream(filePath).pipe(createGunzip());
  const lines = createInterface({ input, crlfDelay: Infinity });
  let first = true;
  try {
    for await (const line of lines) {
      if (!line) continue;
      if (line.startsWith("#")) {
        let c: Record<string, unknown>;
        try {
          c = JSON.parse(line.slice(1));
        } catch {
          throw new Error("The file is damaged (an unreadable section marker).");
        }
        if (first && (c.type !== "header" || c.format !== BACKUP_FORMAT)) throw new Error("This isn't a Sympl Pricing backup file.");
        first = false;
        await onControl(c);
      } else {
        if (first) throw new Error("This isn't a Sympl Pricing backup file.");
        if (onRow) await onRow(line);
      }
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "Z_DATA_ERROR" || code === "Z_BUF_ERROR") throw new Error("The file isn't a valid backup (it isn't gzip data or it's cut short).");
    throw err;
  } finally {
    lines.close();
    input.destroy();
  }
  if (first) throw new Error("The backup file is empty.");
}

export interface BackupSummary {
  header: BackupHeader;
  rows: Record<string, number>;
  totalRows: number;
}

/** Reads a whole backup to check it's complete and to count its rows. Throws with a readable message when it isn't usable. */
export async function inspectBackupFile(filePath: string): Promise<BackupSummary> {
  let header: BackupHeader | null = null;
  let end: Record<string, number> | null = null;
  const counted: Record<string, number> = {};
  let current: string | null = null;
  await readBackup(
    filePath,
    (c) => {
      if (c.type === "header") {
        header = c as unknown as BackupHeader;
        if (typeof header.version !== "number" || header.version > BACKUP_VERSION)
          throw new Error(`This backup was made by a newer version of the app (format ${header.version}).`);
      } else if (c.type === "table") {
        current = String(c.name);
        counted[current] = 0;
      } else if (c.type === "end") {
        end = (c.rows ?? {}) as Record<string, number>;
      }
    },
    () => {
      if (current) counted[current]++;
    },
  );
  if (!header) throw new Error("This isn't a Sympl Pricing backup file.");
  if (!end) throw new Error("The backup is incomplete: it ends before the last table (the backup may have failed or the file is cut short).");
  for (const [t, n] of Object.entries(end as Record<string, number>)) {
    if ((counted[t] ?? 0) !== n) throw new Error(`The backup is damaged: table ${t} should have ${n} rows but has ${counted[t] ?? 0}.`);
  }
  return { header, rows: counted, totalRows: Object.values(counted).reduce((a, b) => a + b, 0) };
}

export interface CompatibilityReport {
  /** Tables in the backup that this database doesn't have (their rows are skipped). */
  missingTables: string[];
  /** Tables in this database that the backup doesn't have (left empty after restoring). */
  newTables: string[];
  /** Backup columns this database doesn't have (dropped), per table. */
  droppedColumns: Record<string, string[]>;
  /** Columns this database has that the backup doesn't (filled with their defaults), per table. */
  defaultedColumns: Record<string, string[]>;
}

export function compareWithDatabase(header: BackupHeader, catalog: TableInfo[]): CompatibilityReport {
  const current = new Map(catalog.map((t) => [t.name, new Set(t.columns)]));
  const inBackup = new Map(header.tables.map((t) => [t.name, new Set(t.columns)]));
  const report: CompatibilityReport = { missingTables: [], newTables: [], droppedColumns: {}, defaultedColumns: {} };
  for (const [name, cols] of inBackup) {
    const cur = current.get(name);
    if (!cur) {
      report.missingTables.push(name);
      continue;
    }
    const dropped = [...cols].filter((c) => !cur.has(c));
    const defaulted = [...cur].filter((c) => !cols.has(c));
    if (dropped.length) report.droppedColumns[name] = dropped;
    if (defaulted.length) report.defaultedColumns[name] = defaulted;
  }
  for (const name of current.keys()) if (!inBackup.has(name)) report.newTables.push(name);
  return report;
}

/** Current row count per table. */
export async function countCurrentRows(catalog: TableInfo[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of catalog) {
    const [r] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM ${q(t.name)}`);
    out[t.name] = Number(r.n);
  }
  return out;
}

/**
 * Replaces the whole database with the backup's contents, in one transaction: every table is
 * emptied and refilled, and any error rolls everything back so the database is left as it was.
 * The file must already have passed inspectBackupFile.
 */
export async function restoreBackup(filePath: string): Promise<{ rows: Record<string, number>; totalRows: number; report: CompatibilityReport }> {
  const catalog = await loadTableCatalog();
  const currentCols = new Map(catalog.map((t) => [t.name, new Set(t.columns)]));
  const restored: Record<string, number> = {};
  let report: CompatibilityReport | null = null;

  await prisma.$transaction(
    async (tx) => {
      if (catalog.length) await tx.$executeRawUnsafe(`TRUNCATE ${catalog.map((t) => q(t.name)).join(", ")} CASCADE`);

      let table: string | null = null;
      let cols: string[] = [];
      let buffer: string[] = [];
      let chars = 0;
      const flush = async () => {
        if (!table || buffer.length === 0) return;
        const list = cols.map(q).join(", ");
        try {
          await tx.$executeRawUnsafe(
            `INSERT INTO ${q(table)} (${list}) SELECT ${list} FROM json_populate_recordset(NULL::${q(table)}, $1::json)`,
            `[${buffer.join(",")}]`,
          );
        } catch (err) {
          const raw = err instanceof Error ? err.message : String(err);
          // Prisma wraps the database error in invocation details; keep Postgres's own message.
          const message = raw.match(/Message: `([^`]*)`/)?.[1] ?? raw.replace(/\s+/g, " ").trim();
          throw new Error(`Couldn't restore table ${table}, so nothing was changed: ${message}`, { cause: err });
        }
        restored[table] = (restored[table] ?? 0) + buffer.length;
        buffer = [];
        chars = 0;
      };

      await readBackup(
        filePath,
        async (c) => {
          if (c.type === "header") {
            report = compareWithDatabase(c as unknown as BackupHeader, catalog);
          } else if (c.type === "table") {
            await flush();
            const name = String(c.name);
            const have = currentCols.get(name);
            table = have ? name : null; // tables this database doesn't have are skipped
            cols = have ? (c.columns as string[]).filter((col) => have.has(col)) : [];
            if (table) restored[table] = 0;
          } else if (c.type === "end") {
            await flush();
            table = null;
          }
        },
        async (line) => {
          if (!table) return;
          buffer.push(line);
          chars += line.length;
          if (buffer.length >= WRITE_CHUNK_ROWS || chars >= WRITE_CHUNK_CHARS) await flush();
        },
      );
      await flush();
    },
    { timeout: 60 * 60_000, maxWait: 60_000 },
  );

  return { rows: restored, totalRows: Object.values(restored).reduce((a, b) => a + b, 0), report: report! };
}
