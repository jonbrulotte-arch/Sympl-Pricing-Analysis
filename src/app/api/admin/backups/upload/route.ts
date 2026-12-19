import { NextRequest, NextResponse } from "next/server";
import { createWriteStream } from "fs";
import { mkdir, unlink } from "fs/promises";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { randomUUID } from "crypto";
import { adoptUploadedBackup, backupDir } from "@/lib/backup/store";
import { errorResponse, requireBackupAdmin } from "@/lib/backup/guard";
import { logActivity } from "@/lib/activity-log";

/**
 * PUT (body: the backup file; header X-File-Name): stores an uploaded backup after checking it's a
 * complete Sympl Pricing backup. Streamed to disk, so large files don't have to fit in memory.
 */
export async function PUT(req: NextRequest) {
  const gate = await requireBackupAdmin();
  if ("error" in gate) return gate.error;
  if (!req.body) return NextResponse.json({ error: "No file was sent" }, { status: 400 });
  const originalName = (req.headers.get("x-file-name") ?? "backup").replace(/[^\w.\- ()]/g, "_").slice(0, 120);

  await mkdir(backupDir(), { recursive: true });
  const tmp = path.join(backupDir(), `.upload-${randomUUID()}.partial`);
  try {
    await pipeline(Readable.fromWeb(req.body as import("stream/web").ReadableStream), createWriteStream(tmp));
    const meta = await adoptUploadedBackup(tmp, { uploadedBy: gate.userName, originalName });
    logActivity({
      action: "admin.backup.upload",
      category: "admin",
      summary: `Uploaded backup ${originalName} (${meta.totalRows.toLocaleString()} rows)`,
      detail: { name: meta.name, originalName, size: meta.size, totalRows: meta.totalRows },
      userId: gate.userId,
    });
    return NextResponse.json({ backup: meta });
  } catch (err) {
    await unlink(tmp).catch(() => {}); // a broken upload leaves nothing behind
    return errorResponse(err, 422);
  }
}
