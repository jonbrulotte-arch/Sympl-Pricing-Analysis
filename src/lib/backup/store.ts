/**
 * Where backups live and how they're listed, created, pruned and restored.
 * Each backup is "<name>.ndjson.gz" in the backup folder, with a "<name>.meta.json" beside it
 * (kind, who, when, row counts) so the list loads without reading every file.
 */
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "fs/promises";
import path from "path";
import { randomBytes } from "crypto";
import { prisma } from "@/lib/prisma";
import { inspectBackupFile, restoreBackup, writeBackup, type CompatibilityReport } from "@/lib/backup/engine";
import { invalidateRoleCache } from "@/lib/permissions";

export type BackupKind = "manual" | "auto" | "pre-restore" | "uploaded";

export interface BackupMeta {
  name: string;
  kind: BackupKind;
  createdAt: string;
  createdBy: string | null;
  note: string | null;
  size: number;
  totalRows: number;
  rows: Record<string, number>;
}

const EXT = ".ndjson.gz";
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.ndjson\.gz$/;
/** Safety backups taken before a restore that are kept; older ones are deleted. */
const KEEP_PRE_RESTORE = 10;

/**
 * The backup folder: BACKUP_DIR, or "backups" in the app folder. Decided at run time, so the
 * bundler is told not to trace it (otherwise the whole project is copied into the server build).
 */
export function backupDir(): string {
  return path.resolve(/*turbopackIgnore: true*/ process.env.BACKUP_DIR || path.join(/*turbopackIgnore: true*/ process.cwd(), "backups"));
}

/** The backup's path, or null for a name that isn't a plain backup file name (no paths). */
export function backupPath(name: string): string | null {
  if (!NAME_RE.test(name)) return null;
  return path.join(/*turbopackIgnore: true*/ backupDir(), name);
}

const metaPath = (file: string) => file.slice(0, -EXT.length) + ".meta.json";

/** Date-time plus a random suffix: two backups in the same second must never share a name (one would overwrite the other). */
function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const time = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `${time}-${randomBytes(3).toString("hex")}`;
}

// ---- one job at a time (backup, restore, upload check) ----
// Kept on globalThis: the scheduler (instrumentation) and the API routes are bundled separately, so a
// module variable wouldn't be shared between them.
const lock = globalThis as unknown as { __symplBackupJob?: string | null };
export function currentJob(): string | null {
  return lock.__symplBackupJob ?? null;
}
async function exclusive<T>(job: string, run: () => Promise<T>): Promise<T> {
  if (lock.__symplBackupJob) throw new BackupBusyError(`Another backup job is running (${lock.__symplBackupJob}). Try again when it finishes.`);
  lock.__symplBackupJob = job;
  try {
    return await run();
  } finally {
    lock.__symplBackupJob = null;
  }
}
export class BackupBusyError extends Error {}

export async function listBackups(): Promise<BackupMeta[]> {
  const dir = backupDir();
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: BackupMeta[] = [];
  for (const n of names) {
    if (!n.endsWith(".meta.json")) continue;
    try {
      const meta = JSON.parse(await readFile(path.join(dir, n), "utf8")) as BackupMeta;
      const file = backupPath(meta.name);
      if (!file) continue;
      const s = await stat(/*turbopackIgnore: true*/ file).catch(() => null);
      if (!s) continue; // the backup file was removed by hand
      out.push({ ...meta, size: s.size });
    } catch {
      // unreadable metadata: skip
    }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function getBackup(name: string): Promise<BackupMeta | null> {
  return (await listBackups()).find((b) => b.name === name) ?? null;
}

async function saveMeta(meta: BackupMeta) {
  await writeFile(metaPath(path.join(backupDir(), meta.name)), JSON.stringify(meta, null, 2));
}

/** Creates a backup of the whole database. Written to a temporary name first, so a failed backup never appears in the list. */
export async function createBackup(kind: BackupKind, opts: { createdBy: string | null; note?: string | null }): Promise<BackupMeta> {
  return exclusive(`creating a ${kind} backup`, () => createBackupUnlocked(kind, opts));
}

async function createBackupUnlocked(kind: BackupKind, opts: { createdBy: string | null; note?: string | null }): Promise<BackupMeta> {
  const dir = backupDir();
  await mkdir(dir, { recursive: true });
  const name = `sympl-backup-${stamp()}-${kind}${EXT}`;
  const file = path.join(dir, name);
  const tmp = file + ".partial";
  try {
    const { rows, totalRows, createdAt } = await writeBackup(tmp, { createdBy: opts.createdBy, note: opts.note ?? null });
    await rename(tmp, file);
    const meta: BackupMeta = {
      name,
      kind,
      createdAt,
      createdBy: opts.createdBy,
      note: opts.note?.trim() || null,
      size: (await stat(file)).size,
      totalRows,
      rows,
    };
    await saveMeta(meta);
    await prune(kind);
    return meta;
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

export async function deleteBackup(name: string): Promise<boolean> {
  const file = backupPath(name);
  if (!file) return false;
  const existed = await unlink(file).then(() => true, () => false);
  await unlink(metaPath(file)).catch(() => {});
  return existed;
}

/** Keeps the newest automatic backups (per the setting) and the newest pre-restore safety backups. */
async function prune(kind: BackupKind) {
  let keep: number;
  if (kind === "auto") {
    const s = await prisma.appSettings.findUnique({ where: { id: "singleton" }, select: { backupKeepAuto: true } });
    keep = Math.max(1, s?.backupKeepAuto ?? 14);
  } else if (kind === "pre-restore") {
    keep = KEEP_PRE_RESTORE;
  } else {
    return;
  }
  const old = (await listBackups()).filter((b) => b.kind === kind).slice(keep);
  for (const b of old) await deleteBackup(b.name);
}

/** Saves an uploaded backup file (already written to `tmpFile`) after checking it's a complete backup. */
export async function adoptUploadedBackup(tmpFile: string, opts: { uploadedBy: string | null; originalName: string }): Promise<BackupMeta> {
  return exclusive("checking an uploaded backup", async () => {
    try {
      const summary = await inspectBackupFile(tmpFile);
      const name = `sympl-backup-${stamp()}-uploaded${EXT}`;
      const file = path.join(backupDir(), name);
      await rename(tmpFile, file);
      const meta: BackupMeta = {
        name,
        kind: "uploaded",
        createdAt: summary.header.createdAt,
        createdBy: summary.header.createdBy,
        note: [summary.header.note, `Uploaded as ${opts.originalName}${opts.uploadedBy ? ` by ${opts.uploadedBy}` : ""}`].filter(Boolean).join(" · "),
        size: (await stat(file)).size,
        totalRows: summary.totalRows,
        rows: summary.rows,
      };
      await saveMeta(meta);
      return meta;
    } catch (err) {
      await unlink(tmpFile).catch(() => {});
      throw err;
    }
  });
}

export interface RestoreResult {
  safetyBackup: BackupMeta;
  rows: Record<string, number>;
  totalRows: number;
  report: CompatibilityReport;
}

/**
 * Restores a stored backup over the whole database. Checks the file first, then takes a
 * "pre-restore" safety backup of the current data, then restores in one transaction.
 */
export async function restoreFromBackup(name: string, opts: { restoredBy: string | null }): Promise<RestoreResult> {
  const file = backupPath(name);
  if (!file) throw new Error("Unknown backup");
  return exclusive("restoring a backup", async () => {
    await inspectBackupFile(file);
    const safetyBackup = await createBackupUnlocked("pre-restore", {
      createdBy: opts.restoredBy,
      note: `Taken automatically before restoring ${name}`,
    });
    const result = await restoreBackup(file);
    invalidateRoleCache(); // roles and permissions may have changed
    return { safetyBackup, ...result };
  });
}
