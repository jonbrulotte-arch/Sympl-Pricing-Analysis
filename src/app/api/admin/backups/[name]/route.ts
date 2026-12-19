import { NextRequest, NextResponse } from "next/server";
import { createReadStream } from "fs";
import { stat } from "fs/promises";
import { Readable } from "stream";
import { backupPath, deleteBackup } from "@/lib/backup/store";
import { requireBackupAdmin } from "@/lib/backup/guard";
import { logActivity } from "@/lib/activity-log";

type Ctx = { params: Promise<{ name: string }> };

/** GET: download the backup file. */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const gate = await requireBackupAdmin();
  if ("error" in gate) return gate.error;
  const { name } = await params;
  const file = backupPath(name);
  const s = file ? await stat(file).catch(() => null) : null;
  if (!file || !s) return NextResponse.json({ error: "Backup not found" }, { status: 404 });
  logActivity({ action: "admin.backup.download", category: "admin", summary: `Downloaded backup ${name}`, detail: { name }, userId: gate.userId });
  return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, {
    headers: {
      "Content-Type": "application/gzip",
      "Content-Length": String(s.size),
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store",
    },
  });
}

/** DELETE: remove a stored backup. */
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const gate = await requireBackupAdmin();
  if ("error" in gate) return gate.error;
  const { name } = await params;
  if (!(await deleteBackup(name))) return NextResponse.json({ error: "Backup not found" }, { status: 404 });
  logActivity({ action: "admin.backup.delete", category: "admin", summary: `Deleted backup ${name}`, detail: { name }, userId: gate.userId });
  return NextResponse.json({ ok: true });
}
