import { prisma } from "@/lib/prisma";
import { IMPORT_FIELDS } from "@/lib/pricing/constants";

/**
 * The global Salsify field mapping used by Products → Salsify Sync: each import field (an
 * IMPORT_FIELDS key) → the Salsify property ID that holds it. Customers keep their own mapping for
 * the customer sync and publishing; this one isn't tied to a customer.
 */
export type FieldMapping = Record<string, string>;

const FIELD_KEYS = new Set<string>(IMPORT_FIELDS.map((f) => f.key));
const MAX_PROPERTY_ID = 255;

/** Keeps known fields with a non-empty property ID (trimmed). */
export function cleanMapping(input: unknown): FieldMapping {
  const out: FieldMapping = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return out;
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!FIELD_KEYS.has(key) || typeof value !== "string") continue;
    const v = value.trim().slice(0, MAX_PROPERTY_ID);
    if (v) out[key] = v;
  }
  return out;
}

export async function loadGlobalSalsifyMapping(): Promise<FieldMapping> {
  const settings = await prisma.appSettings.findUnique({ where: { id: "singleton" }, select: { salsifyFieldMapping: true } });
  return cleanMapping(settings?.salsifyFieldMapping);
}
