import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { resolveSalsifyCredentials } from "@/lib/salsify-auth";
import { forEachSalsifyProductPage } from "@/lib/salsify/client";
import { isDiscontinuedInSalsify, mapSalsifyProduct, SALSIFY_STATUS_PROPERTY } from "@/lib/salsify/map-products";
import { loadGlobalSalsifyMapping } from "@/lib/salsify/global-mapping";
import { upsertGlobalProducts } from "@/lib/db/upsert-global-products";
import type { ProductRow } from "@/lib/pricing/types";
import { randomUUID } from "crypto";
import { logActivity } from "@/lib/activity-log";
import { getPermissions } from "@/lib/permissions";

const PROGRESS_UPDATE_EVERY_N_PAGES = 3;

/**
 * Products → Salsify Sync: reads every product from the Salsify API and imports the fields set in
 * the global field mapping (Admin > Settings) into the product catalog.
 */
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

  const mapping = await loadGlobalSalsifyMapping();
  if (!mapping.sku) {
    return NextResponse.json(
      { error: "The Salsify field mapping isn't set up yet. Ask an admin to map the fields in Admin > Settings > Salsify Field Mapping." },
      { status: 400 },
    );
  }

  const importId = randomUUID();
  await prisma.import.create({
    data: {
      id: importId,
      customerId: null,
      uploadedById: session.user.id,
      fileName: "Salsify sync",
      source: "salsify",
      status: "processing",
      columnMap: mapping,
    },
  });

  runSalsifySync(importId, creds.credentials.apiKey, creds.credentials.organizationId, new Map(Object.entries(mapping))).catch((err) => {
    console.error("[salsify-sync] background task failed:", err);
  });

  return NextResponse.json({ importId, status: "processing" }, { status: 202 });
}

async function runSalsifySync(importId: string, apiKey: string, orgId: string, fields: Map<string, string>) {
  try {
    // Keep only the mapped fields of each page, not every product's full record.
    const rows: ProductRow[] = [];
    let discontinued = 0;
    const totalRows = await stage("Couldn't read products from Salsify", () =>
      forEachSalsifyProductPage(orgId, apiKey, async (batch, pages, fetched) => {
        for (const product of batch) {
          // Discontinued in Salsify: not synced.
          if (isDiscontinuedInSalsify(product)) {
            discontinued++;
            continue;
          }
          const row = mapSalsifyProduct(product, fields);
          if (row) rows.push(row);
        }
        if (pages % PROGRESS_UPDATE_EVERY_N_PAGES === 0) {
          await prisma.import.update({ where: { id: importId }, data: { rowCount: fetched } }).catch(() => {});
        }
      }),
    );
    console.log(`[salsify-sync] import ${importId}: ${totalRows} products read, ${discontinued} discontinued, ${rows.length} imported rows`);
    if (rows.length === 0) {
      throw new Error(
        `None of the ${totalRows - discontinued} Salsify products that aren't discontinued has a value in the mapped SKU property (${fields.get("sku")}).`,
      );
    }
    const skipped = totalRows - discontinued - rows.length;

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
        errors: { created, updated, unchanged, skipped, discontinued, duplicates, totalRows, createdProducts },
      },
    });

    logActivity({
      action: "import.salsify",
      category: "import",
      summary: `Salsify sync completed: ${created} created, ${updated} updated, ${unchanged} unchanged (${totalRows} products, ${discontinued} discontinued and skipped)`,
      detail: { importId, totalRows, created, updated, unchanged, skipped, discontinued, discontinuedProperty: SALSIFY_STATUS_PROPERTY, duplicates },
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
