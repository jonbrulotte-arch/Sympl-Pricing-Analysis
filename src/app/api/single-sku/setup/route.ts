import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { loadSingleSkuSetup, salsifyPublishStatus } from "@/lib/single-sku";
import { SHIP_COMPONENTS } from "@/lib/pricing/shipping";

/** GET ?customerId=&channelId=&productId= — the channel and starting inputs for the calculator. */
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const sp = req.nextUrl.searchParams;
  const setup = await loadSingleSkuSetup(
    session.user,
    sp.get("customerId") ?? "",
    sp.get("channelId") ?? "",
    sp.get("productId") || null,
  );
  if ("error" in setup) return NextResponse.json({ error: setup.error }, { status: setup.status });

  const { channel, row, costHidden, canCommit } = setup;
  const salsify = await salsifyPublishStatus(session.user, sp.get("customerId") ?? "", channel);
  const price = row ? (row.channelPrices?.[channel.id] ?? null) : null;
  return NextResponse.json({
    channel,
    costHidden,
    canCommit,
    // The Publish to Salsify button only appears when this is true.
    canPublish: salsify.ok,
    product: row
      ? {
          id: row.productId,
          sku: row.sku,
          name: row.name ?? "",
          brand: row.brand ?? "",
          amzItemType: row.amzItemType ?? "",
          onCustomer: !!(await prisma.customerProduct.findFirst({
            where: { customerId: sp.get("customerId") ?? "", productId: row.productId! },
            select: { productId: true },
          })),
          // Never sent when hidden; the server keeps using the stored cost.
          cost: costHidden ? null : row.cost,
          fobCost: costHidden ? null : (row.fobCost ?? null),
          caseOf: row.caseOf ?? null,
          price,
          shipping: Object.fromEntries(SHIP_COMPONENTS.map((c) => [c.key, (row[c.key] as number | null | undefined) ?? null])),
        }
      : null,
  });
}
