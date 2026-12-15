import { IMPORT_FIELDS } from "@/lib/pricing/constants";

function normalize(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function autoMapColumns(headers: string[]): Record<string, number> {
  const map: Record<string, number> = {};
  const used = new Set<number>();
  const normHeaders = headers.map(normalize);

  for (const field of IMPORT_FIELDS) {
    for (let i = 0; i < normHeaders.length; i++) {
      if (used.has(i)) continue;
      if (field.cand.includes(normHeaders[i])) {
        map[field.key] = i;
        used.add(i);
        break;
      }
    }
  }

  // Substring fallback for unmatched fields. The most specific match wins (the longest matching
  // candidate), whatever the field order: "Standard Shipping Cost" contains both "cost" (unit cost)
  // and "shippingcost" (shipping), and must map to shipping.
  const pairs: { key: string; col: number; score: number; order: number }[] = [];
  IMPORT_FIELDS.forEach((field, order) => {
    if (map[field.key] !== undefined) return;
    for (let i = 0; i < normHeaders.length; i++) {
      if (used.has(i) || !normHeaders[i]) continue;
      // An FOB cost column is only ever the FOB unit cost, never the regular cost (or anything else).
      if (field.key !== "fobCost" && /fob|fca/.test(normHeaders[i])) continue;
      let score = 0;
      for (const c of field.cand) {
        if (normHeaders[i].includes(c)) score = Math.max(score, c.length);
        else if (c.includes(normHeaders[i])) score = Math.max(score, normHeaders[i].length);
      }
      if (score > 0) pairs.push({ key: field.key, col: i, score, order });
    }
  });
  // Best score first; ties keep the previous order (field order, then leftmost column).
  pairs.sort((a, b) => b.score - a.score || a.order - b.order || a.col - b.col);
  for (const p of pairs) {
    if (map[p.key] !== undefined || used.has(p.col)) continue;
    map[p.key] = p.col;
    used.add(p.col);
  }

  return map;
}

export function headerSignature(headers: string[]): string {
  return headers
    .map(normalize)
    .join("|")
    .slice(0, 180);
}
