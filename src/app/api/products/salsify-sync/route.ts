import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { resolveSalsifyCredentials } from "@/lib/salsify-auth";
import { triggerChannelExport, pollExportStatus, downloadExportFile } from "@/lib/salsify/client";
import { readExportSheet } from "@/lib/import/stream-parse";
import { autoMapColumns } from "@/lib/import/auto-map";
import { buildRows } from "@/lib/import/build-rows";
import { applyShippingWeightRule, getUpsWeightBreakpoint, weightRuleNote, weightRuleSummary } from "@/lib/import/shipping-weight";
import { upsertGlobalProducts } from "@/lib/db/upsert-global-products";
import { randomUUID } from "crypto";
import { logActivity } from "@/lib/activity-log";
import { getPermissions } from "@/lib/permissions";

const POLL_INTERVAL_MS = 3_000;
const MAX_POLL_ATTEMPTS = 300; // ~15 minutes

export async function POST() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!(await getPermissions(session.user.role)).has("import:upload"))
    return NextResponse.json({ error: "You don't have permission to import data" }, { status: 403 });

  const creds = await resolveSalsifyCredentials(session.user.id);
  if (!creds.ok) {
    return NextResponse.json({ error: creds.error }, { status: creds.status });
  }

  const appSettings = await prisma.appSettings.findUnique({ where: { id: "singleton" } });
  if (!appSettings?.salsifyChannelId) {
    return NextResponse.json(
      { error: "No Salsify Channel ID is configured. Ask an admin to set it in Admin Settings." },
      { status: 400 },
    );
  }

  const importId = randomUUID();
  await prisma.import.create({
    data: {
      id: importId,
      customerId: null,
      uploadedById: session.user.id,
      fileName: "salsify-channel-export",
      source: "salsify",
      status: "processing",
    },
  });

  runSalsifySync(
    importId,
    creds.credentials.apiKey,
    appSettings.salsifyChannelId,
  ).catch((err) => {
    console.error("[salsify-sync] background task failed:", err);
  });

  return NextResponse.json({ importId, status: "processing" }, { status: 202 });
}

async function runSalsifySync(
  importId: string,
  apiKey: string,
  channelId: string,
) {
  try {
    const { runId } = await triggerChannelExport(apiKey, channelId);

    let downloadUrl: string | undefined;
    for (let i = 0; i < MAX_POLL_ATTEMPTS; i++) {
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      const result = await pollExportStatus(apiKey, channelId, runId);

      if (result.status === "completed" && result.url) {
        downloadUrl = result.url;
        break;
      }
      if (result.status === "failed") {
        throw new Error("Salsify export run failed");
      }
    }

    if (!downloadUrl) {
      throw new Error("Salsify export timed out waiting for completion");
    }

    const fileBuffer = await stage("Couldn't download the Salsify export", () => downloadExportFile(downloadUrl!));
    const fileInfo = describeExportFile(fileBuffer);
    console.log(`[salsify-sync] import ${importId}: downloaded ${fileInfo}`);
    // Streamed row by row, keeping only the mapped columns: large exports exceed Node's string limit
    // when the whole sheet is parsed at once.
    const sheet = await stage(`Couldn't read the export file (${fileInfo})`, () => readExportSheet(fileBuffer, autoMapColumns));
    if (!sheet || sheet.headers.length === 0) throw new Error("Export file contains no data");

    const columnMap = sheet.columnMap;
    if (columnMap.sku === undefined) {
      const headers = sheet.headers.filter(Boolean).slice(0, 30).join(", ");
      throw new Error(`Export file has no recognizable SKU column. Headers found: ${headers}`);
    }

    const rows = buildRows(sheet.data, sheet.compactMap);
    if (rows.length === 0) throw new Error("No valid product rows found in export");
    const weightRule = applyShippingWeightRule(rows, await getUpsWeightBreakpoint());

    const totalRows = sheet.totalRows;
    const skipped = totalRows - rows.length;

    const { created, updated, unchanged, duplicates, createdProducts } = await stage(`Couldn't save the ${rows.length} products`, () =>
      upsertGlobalProducts(importId, rows, (processed) =>
        prisma.import.update({ where: { id: importId }, data: { rowCount: processed } }).then(() => {}),
      ),
    );
    const productCount = created + updated + unchanged;

    await prisma.import.update({
      where: { id: importId },
      data: {
        status: "complete",
        rowCount: productCount,
        columnMap: columnMap as Record<string, number>,
        sheetName: sheet.name,
        errors: { created, updated, unchanged, skipped, duplicates, totalRows, createdProducts, ...weightRuleSummary(weightRule) },
      },
    });

    logActivity({
      action: "import.salsify",
      category: "import",
      summary: `Salsify sync completed: ${created} created, ${updated} updated, ${unchanged} unchanged (${totalRows} rows)${weightRuleNote(weightRule)}`,
      detail: { importId, totalRows, created, updated, unchanged, skipped, duplicates, ...weightRuleSummary(weightRule) },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[salsify-sync] import ${importId} failed:`, err);
    await prisma.import.update({
      where: { id: importId },
      data: {
        status: "failed",
        errors: { message },
      },
    }).catch(() => {});

    logActivity({
      action: "import.salsify.failed",
      category: "import",
      summary: `Salsify sync failed: ${message}`,
      detail: { importId, error: message },
    });
  }
}

/** Runs one step of the sync, prefixing any error with what was being done, so failures say where they happened. */
async function stage<T>(what: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`${what}: ${message}`, { cause: err });
  }
}

function describeExportFile(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  const kind = bytes[0] === 0x50 && bytes[1] === 0x4b ? "xlsx/zip" : bytes[0] === 0x7b || bytes[0] === 0x5b ? "JSON" : "CSV/text";
  return `${kind}, ${(buf.byteLength / 1e6).toFixed(1)} MB`;
}
