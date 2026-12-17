import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getPermissions } from "@/lib/permissions";
import { logActivity } from "@/lib/activity-log";
import { cleanMapping, loadGlobalSalsifyMapping } from "@/lib/salsify/global-mapping";

async function requireAdmin() {
  const session = await auth();
  if (!session?.user?.id) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  if (!(await getPermissions(session.user.role)).has("admin:settings"))
    return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  return { userId: session.user.id };
}

/**
 * GET: the global field mapping used by Products → Salsify Sync, plus the customers that have their
 * own mapping (to copy from). `?fromCustomer=<id>` returns that customer's mapping instead.
 */
export async function GET(req: NextRequest) {
  const gate = await requireAdmin();
  if (gate.error) return gate.error;

  const fromCustomer = req.nextUrl.searchParams.get("fromCustomer");
  if (fromCustomer) {
    const rows = await prisma.salsifyFieldMapping.findMany({ where: { customerId: fromCustomer } });
    return NextResponse.json({ mapping: cleanMapping(Object.fromEntries(rows.map((r) => [r.importFieldKey, r.salsifyPropertyId]))) });
  }

  const [mapping, customers] = await Promise.all([
    loadGlobalSalsifyMapping(),
    prisma.customer.findMany({
      where: { salsifyFieldMappings: { some: {} } },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);
  return NextResponse.json({ mapping, customers });
}

/** PUT { mapping }: replaces the global field mapping. Blank fields aren't imported. */
export async function PUT(req: NextRequest) {
  const gate = await requireAdmin();
  if (gate.error) return gate.error;

  const body = await req.json().catch(() => null);
  const mapping = cleanMapping(body?.mapping);
  if (!mapping.sku) return NextResponse.json({ error: "Map the SKU field: products can't be matched without it." }, { status: 400 });

  await prisma.appSettings.upsert({
    where: { id: "singleton" },
    update: { salsifyFieldMapping: mapping },
    create: { id: "singleton", salsifyFieldMapping: mapping },
  });

  logActivity({
    action: "admin.settings.salsifyMapping",
    category: "admin",
    summary: `Updated the Salsify field mapping for the product sync (${Object.keys(mapping).length} fields)`,
    detail: { mapping },
    userId: gate.userId,
  });

  return NextResponse.json({ mapping });
}
