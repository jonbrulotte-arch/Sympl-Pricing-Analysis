import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { backupDir, createBackup, currentJob, listBackups } from "@/lib/backup/store";
import { errorResponse, requireBackupAdmin } from "@/lib/backup/guard";
import { logActivity } from "@/lib/activity-log";

/** GET: stored backups, the automatic-backup settings and any running job. */
export async function GET() {
  const gate = await requireBackupAdmin();
  if ("error" in gate) return gate.error;
  const [backups, settings] = await Promise.all([
    listBackups(),
    prisma.appSettings.findUnique({
      where: { id: "singleton" },
      select: { backupAutoEnabled: true, backupAutoFrequency: true, backupAutoHour: true, backupKeepAuto: true, backupLastAutoAt: true },
    }),
  ]);
  return NextResponse.json({
    backups,
    job: currentJob(),
    folder: backupDir(),
    serverTime: new Date().toString(),
    settings: {
      autoEnabled: settings?.backupAutoEnabled ?? false,
      frequency: settings?.backupAutoFrequency ?? "daily",
      hour: settings?.backupAutoHour ?? 2,
      keep: settings?.backupKeepAuto ?? 14,
      lastAutoAt: settings?.backupLastAutoAt?.toISOString() ?? null,
    },
  });
}

/** POST { note? }: back up the whole database now. */
export async function POST(req: NextRequest) {
  const gate = await requireBackupAdmin();
  if ("error" in gate) return gate.error;
  const body = await req.json().catch(() => ({}));
  const note = typeof body?.note === "string" ? body.note.slice(0, 500) : null;
  try {
    const meta = await createBackup("manual", { createdBy: gate.userName, note });
    logActivity({
      action: "admin.backup.create",
      category: "admin",
      summary: `Created a database backup (${meta.totalRows.toLocaleString()} rows)`,
      detail: { name: meta.name, size: meta.size, totalRows: meta.totalRows, note: meta.note },
      userId: gate.userId,
    });
    return NextResponse.json({ backup: meta });
  } catch (err) {
    console.error("[backup] create failed:", err);
    return errorResponse(err);
  }
}
