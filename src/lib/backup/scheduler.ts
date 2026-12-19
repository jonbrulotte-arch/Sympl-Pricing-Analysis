/**
 * Automatic backups: checked every 10 minutes while the server runs. A backup is due once the
 * configured hour (server local time) has passed today — weekly: 7 days after the last one —
 * and none has been taken for that slot yet.
 */
import { prisma } from "@/lib/prisma";
import { createBackup, currentJob } from "@/lib/backup/store";
import { logActivity } from "@/lib/activity-log";

const CHECK_EVERY_MS = 10 * 60_000;

export function isAutoBackupDue(
  settings: { backupAutoEnabled: boolean; backupAutoFrequency: string; backupAutoHour: number; backupLastAutoAt: Date | null },
  now = new Date(),
): boolean {
  if (!settings.backupAutoEnabled) return false;
  const slot = new Date(now);
  slot.setHours(Math.min(23, Math.max(0, settings.backupAutoHour)), 0, 0, 0);
  if (slot > now) slot.setDate(slot.getDate() - 1); // most recent slot
  const last = settings.backupLastAutoAt;
  if (!last) return true;
  if (settings.backupAutoFrequency === "weekly") {
    const weekBefore = new Date(slot);
    weekBefore.setDate(weekBefore.getDate() - 6);
    return last < weekBefore;
  }
  return last < slot;
}

async function tick() {
  if (currentJob()) return;
  const settings = await prisma.appSettings
    .findUnique({
      where: { id: "singleton" },
      select: { backupAutoEnabled: true, backupAutoFrequency: true, backupAutoHour: true, backupLastAutoAt: true },
    })
    .catch(() => null); // e.g. before the schema has been pushed
  if (!settings || !isAutoBackupDue(settings)) return;

  // Record the attempt first, so a failing backup isn't retried every 10 minutes.
  await prisma.appSettings.update({ where: { id: "singleton" }, data: { backupLastAutoAt: new Date() } });
  try {
    const meta = await createBackup("auto", { createdBy: null, note: "Automatic backup" });
    console.log(`[backup] automatic backup ${meta.name} (${meta.totalRows} rows)`);
    logActivity({
      action: "admin.backup.auto",
      category: "admin",
      summary: `Automatic backup created (${meta.totalRows.toLocaleString()} rows)`,
      detail: { name: meta.name, size: meta.size, totalRows: meta.totalRows },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[backup] automatic backup failed:", err);
    logActivity({ action: "admin.backup.auto.failed", category: "admin", summary: `Automatic backup failed: ${message}`, detail: { error: message } });
  }
}

/** Starts the check loop once per server process. */
export function startBackupScheduler() {
  const g = globalThis as unknown as { __symplBackupScheduler?: NodeJS.Timeout };
  if (g.__symplBackupScheduler) return;
  const run = () => tick().catch((err) => console.error("[backup] scheduler check failed:", err));
  g.__symplBackupScheduler = setInterval(run, CHECK_EVERY_MS);
  g.__symplBackupScheduler.unref?.();
  setTimeout(run, 60_000).unref?.(); // first check a minute after start-up
}
