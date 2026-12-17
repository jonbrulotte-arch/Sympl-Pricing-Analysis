import { firstListValue, firstNumber } from "@/lib/pricing/helpers";
import type { ProductRow } from "@/lib/pricing/types";
import type { SalsifyProduct } from "@/lib/salsify/client";

/** Import fields kept as text; every other mapped field is read as a number. */
const STRING_FIELDS = new Set(["sku", "name", "brand", "asin", "fbaClass", "amzCategory", "amzItemType", "invStatus"]);

/** Mapping this field to anything sets units to 1 (Salsify doesn't carry a pack quantity). */
const UNITS_CONSTANT_FIELD = "units";

/** A field key (IMPORT_FIELDS key or price field) → the Salsify property ID that holds it. */
export type SalsifyFieldMap = Map<string, string>;

/**
 * A Salsify property value reduced to one plain value:
 * - localized properties ({"en-US": "...", "fr-CA": "..."}) use en-US, else the first locale;
 * - multi-value properties (a list, or several values on separate lines) use the first value.
 */
function plainValue(raw: unknown): unknown {
  let v = raw;
  if (v != null && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    v = "en-US" in o ? o["en-US"] : Object.values(o)[0];
  }
  return Array.isArray(v) ? firstListValue(v) : v;
}

/** One Salsify product → an import row, using only the mapped properties. Null when it has no SKU. */
export function mapSalsifyProduct(product: SalsifyProduct, fields: SalsifyFieldMap): ProductRow | null {
  const row: Record<string, unknown> = {};
  for (const [key, propertyId] of fields) {
    if (key === UNITS_CONSTANT_FIELD) {
      row.units = 1;
      continue;
    }
    if (!propertyId) continue;
    const raw = product[propertyId];
    if (raw == null) continue;
    const value = plainValue(raw);
    if (STRING_FIELDS.has(key)) {
      const s = value == null ? "" : String(value).trim();
      if (s) row[key] = s;
    } else {
      // Only the first value of a multi-value property counts (e.g. "13.87" from a rate stored with
      // a note, carrier and date).
      const n = firstNumber(value);
      if (n != null) row[key] = n;
    }
  }
  if (!row.sku) return null;
  if (row.units == null) row.units = 1;
  return row as unknown as ProductRow;
}

/** Salsify property whose "Discontinued" value keeps a product out of the syncs. */
export const SALSIFY_STATUS_PROPERTY = "Inventory Status";

/** True when the product's Salsify Inventory Status is "Discontinued": those products aren't synced. */
export function isDiscontinuedInSalsify(product: SalsifyProduct): boolean {
  const v = plainValue(product[SALSIFY_STATUS_PROPERTY]);
  return typeof v === "string" && v.trim().toLowerCase() === "discontinued";
}
