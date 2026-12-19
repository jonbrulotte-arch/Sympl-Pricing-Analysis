import { NextRequest, NextResponse } from "next/server";
import { backupPath, getBackup } from "@/lib/backup/store";
import { compareWithDatabase, countCurrentRows, inspectBackupFile, loadTableCatalog } from "@/lib/backup/engine";
import { errorResponse, requireBackupAdmin } from "@/lib/backup/guard";

/** GET: checks the backup is complete and compares it with the current database, before a restore. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ name: string }> }) {
  const gate = await requireBackupAdmin();
  if ("error" in gate) return gate.error;
  const { name } = await params;
  const file = backupPath(name);
  const meta = file ? await getBackup(name) : null;
  if (!file || !meta) return NextResponse.json({ error: "Backup not found" }, { status: 404 });
  try {
    const summary = await inspectBackupFile(file);
    const catalog = await loadTableCatalog();
    const current = await countCurrentRows(catalog);
    const report = compareWithDatabase(summary.header, catalog);
    const tables = [...new Set([...catalog.map((t) => t.name), ...Object.keys(summary.rows)])]
      .sort()
      .map((t) => ({ name: t, backup: summary.rows[t] ?? null, current: current[t] ?? null }));
    return NextResponse.json({ backup: meta, createdAt: summary.header.createdAt, totalRows: summary.totalRows, tables, report });
  } catch (err) {
    return errorResponse(err, 422);
  }
}
