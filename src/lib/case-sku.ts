/**
 * Case SKUs: "<Part Number>-CASE-<Quantity>", e.g. "00062-CASE-10" is a case of 10 × part 00062.
 * A case SKU's unit cost (and FOB unit cost) is its base part's cost × the quantity; every other
 * value (name, prices, shipping, fees) comes from the case SKU's own product record.
 * The base part number may itself contain hyphens ("00028-S-CASE-6" → "00028-S" × 6).
 */
const CASE_SKU_RE = /^(.+)-CASE-(\d+)$/i;

export interface CaseSku {
  baseSku: string;
  qty: number;
}

export function parseCaseSku(sku: string | null | undefined): CaseSku | null {
  const m = sku?.trim().match(CASE_SKU_RE);
  if (!m) return null;
  const qty = Number(m[2]);
  if (!Number.isInteger(qty) || qty < 1) return null;
  return { baseSku: m[1].trim(), qty };
}

/** Text that marks a case SKU in database filters (case-insensitive `contains`). */
export const CASE_SKU_MARKER = "-CASE-";
