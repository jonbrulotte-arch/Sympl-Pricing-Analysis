import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBackupAdmin } from "@/lib/backup/guard";
import { logActivity } from "@/lib/activity-log";

/** PATCH { autoEnabled, frequency, hour, keep }: automatic-backup settings. */
export async function PATCH(req: NextRequest) {
  const gate = await requireBackupAdmin();
  if ("error" in gate) return gate.error;
  const b = await req.json().catch(() => null);
  if (!b || typeof b !== "object") return NextResponse.json({ error: "Invalid settings" }, { status: 400 });

  const hour = Number(b.hour);
  const keep = Number(b.keep);
  if (b.frequency !== "daily" && b.frequency !== "weekly") return NextResponse.json({ error: "Frequency must be daily or weekly" }, { status: 400 });
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return NextResponse.json({ error: "Hour must be 0–23" }, { status: 400 });
  if (!Number.isInteger(keep) || keep < 1 || keep > 365) return NextResponse.json({ error: "Keep between 1 and 365 automatic backups" }, { status: 400 });

  const data = { backupAutoEnabled: !!b.autoEnabled, backupAutoFrequency: b.frequency, backupAutoHour: hour, backupKeepAuto: keep };
  await prisma.appSettings.upsert({ where: { id: "singleton" }, update: data, create: { id: "singleton", ...data } });
  logActivity({
    action: "admin.backup.settings",
    category: "admin",
    summary: data.backupAutoEnabled
      ? `Automatic backups on: ${data.backupAutoFrequency} at ${String(hour).padStart(2, "0")}:00, keeping ${keep}`
      : "Automatic backups turned off",
    detail: data,
    userId: gate.userId,
  });
  return NextResponse.json({ ok: true });
}
