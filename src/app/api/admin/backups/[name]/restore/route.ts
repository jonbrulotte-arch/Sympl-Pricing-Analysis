import { NextRequest, NextResponse } from "next/server";
import { backupPath, getBackup, restoreFromBackup } from "@/lib/backup/store";
import { errorResponse, requireBackupAdmin } from "@/lib/backup/guard";
import { logActivity } from "@/lib/activity-log";

/**
 * POST { confirm: "RESTORE" }: replaces the whole database with the backup. A safety backup of the
 * current data is taken first; the restore runs in one transaction and rolls back on any error.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ name: string }> }) {
  const gate = await requireBackupAdmin();
  if ("error" in gate) return gate.error;
  const { name } = await params;
  const body = await req.json().catch(() => null);
  if (body?.confirm !== "RESTORE") return NextResponse.json({ error: 'Type RESTORE to confirm.' }, { status: 400 });
  if (!backupPath(name) || !(await getBackup(name))) return NextResponse.json({ error: "Backup not found" }, { status: 404 });

  try {
    const result = await restoreFromBackup(name, { restoredBy: gate.userName });
    // Logged after the restore, so the entry lands in the restored activity log.
    await logActivity({
      action: "admin.backup.restore",
      category: "admin",
      summary: `Restored the database from ${name} (${result.totalRows.toLocaleString()} rows); safety backup ${result.safetyBackup.name}`,
      detail: { name, totalRows: result.totalRows, rows: result.rows, safetyBackup: result.safetyBackup.name, report: result.report, restoredBy: gate.userName },
      userId: null, // the restoring user may not exist in the restored data
    });
    return NextResponse.json({ ok: true, totalRows: result.totalRows, rows: result.rows, safetyBackup: result.safetyBackup.name, report: result.report });
  } catch (err) {
    console.error("[backup] restore failed:", err);
    return errorResponse(err);
  }
}
