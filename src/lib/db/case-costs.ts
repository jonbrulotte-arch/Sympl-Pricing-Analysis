import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { CASE_SKU_MARKER, parseCaseSku, type CaseSku } from "@/lib/case-sku";
import { missingTableAs } from "@/lib/db/missing-table";

export interface CaseCost extends CaseSku {
  /** The base part's product, or null when it isn't in the database. */
  baseProductId: string | null;
  /** Base part's latest unit cost, and when it was recorded. */
  baseCost: number | null;
  baseCostAt: Date | null;
  baseFobCost: number | null;
  /** Base cost × quantity (null when the base part has no cost). */
  cost: number | null;
  fobCost: number | null;
}

/**
 * Derived costs for the case SKUs among `skus` (others are ignored), keyed by the case SKU.
 * Two queries for the base products and their latest costs, however many case SKUs there are.
 */
export async function loadCaseCosts(skus: string[]): Promise<Map<string, CaseCost>> {
  const cases = new Map<string, CaseSku>();
  for (const sku of skus) {
    const c = parseCaseSku(sku);
    if (c) cases.set(sku, c);
  }
  const out = new Map<string, CaseCost>();
  if (cases.size === 0) return out;

  const baseSkus = [...new Set([...cases.values()].map((c) => c.baseSku))];
  const bases = await prisma.product.findMany({ where: { sku: { in: baseSkus } }, select: { id: true, sku: true } });
  const baseIds = bases.map((b) => b.id);
  const [costs, fobCosts] = baseIds.length
    ? await Promise.all([
        prisma.costHistory.findMany({
          where: { productId: { in: baseIds } },
          orderBy: { recordedAt: "desc" },
          distinct: ["productId"],
          select: { productId: true, cost: true, recordedAt: true },
        }),
        prisma.fobCostHistory
          .findMany({
            where: { productId: { in: baseIds } },
            orderBy: { recordedAt: "desc" },
            distinct: ["productId"],
            select: { productId: true, cost: true },
          })
          .catch(missingTableAs("FobCostHistory", [] as { productId: string; cost: Prisma.Decimal }[])),
      ])
    : [[], []];

  const idBySku = new Map(bases.map((b) => [b.sku, b.id]));
  const costBy = new Map(costs.map((c) => [c.productId, { cost: Number(c.cost), at: c.recordedAt }]));
  const fobBy = new Map(fobCosts.map((c) => [c.productId, Number(c.cost)]));
  const round = (n: number) => Math.round(n * 10000) / 10000;

  for (const [sku, c] of cases) {
    const baseProductId = idBySku.get(c.baseSku) ?? null;
    const base = baseProductId ? costBy.get(baseProductId) : undefined;
    const baseFob = baseProductId ? fobBy.get(baseProductId) : undefined;
    out.set(sku, {
      ...c,
      baseProductId,
      baseCost: base?.cost ?? null,
      baseCostAt: base?.at ?? null,
      baseFobCost: baseFob ?? null,
      cost: base ? round(base.cost * c.qty) : null,
      fobCost: baseFob != null ? round(baseFob * c.qty) : null,
    });
  }
  return out;
}

/** Products that have a unit cost: their own, or (case SKUs) one derived from the base part. */
export const HAS_COST_WHERE: Prisma.ProductWhereInput = {
  OR: [{ costHistories: { some: {} } }, { sku: { contains: CASE_SKU_MARKER, mode: "insensitive" } }],
};

/**
 * Products missing a unit cost. Case SKUs never count: their cost comes from the base part, and a
 * base part without a cost is listed itself.
 */
export const MISSING_COST_WHERE: Prisma.ProductWhereInput = {
  costHistories: { none: {} },
  NOT: { sku: { contains: CASE_SKU_MARKER, mode: "insensitive" } },
};
