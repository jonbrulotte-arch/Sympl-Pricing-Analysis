export function parseNum(v: unknown): number {
  if (v == null || v === "") return 0;
  if (typeof v === "number") return isFinite(v) ? v : 0;
  const s = String(v).replace(/[$,%\s]/g, "");
  const n = Number(s);
  return isFinite(n) ? n : 0;
}

/**
 * The first value of a list-valued cell. Salsify exports multi-value properties in one cell, as
 * "a | b", "a; b", "a, b", a newline-separated list or a JSON-style array "[a, b]".
 * A comma only separates values when it isn't a thousands separator ("1,250.00" stays whole).
 * Single values (and non-strings) come back unchanged.
 */
export function firstListValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.length ? firstListValue(v[0]) : null;
  if (typeof v !== "string") return v;
  let s = v.trim();
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  let first = s.split(/\s*(?:\||;|\r?\n)\s*/).find((p) => p.trim() !== "") ?? "";
  if (first.includes(",") && !/^\$?-?\d{1,3}(,\d{3})+(\.\d+)?(?![\d,])/.test(first.trim())) {
    first = first.split(",").find((p) => p.trim() !== "") ?? "";
  }
  return first.trim().replace(/^["']|["']$/g, "");
}

/**
 * A number from a cell or Salsify property value that may hold several values (a list, or text
 * such as "13.87\nStocked in Las Vegas…\nUSPS"): the first value, as a number. Null when it isn't one.
 */
export function firstNumber(v: unknown): number | null {
  const first = firstListValue(v);
  if (first == null || first === "") return null;
  if (typeof first === "number") return isFinite(first) ? first : null;
  const text = String(first).trim();
  const n = Number(text.replace(/[$,\s]/g, ""));
  if (isFinite(n)) return n;
  // A value that starts with a number followed by text ("15.06 / 17.49 Large-Standard"): the number.
  const lead = text.match(/^\$?\s*(-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?)(?![\d.])/);
  return lead ? Number(lead[1].replace(/,/g, "")) : null;
}

const DISC_RE = /discont|selldown|sell.?down|liquidat|eol|end.?of.?life|obsolete|phase.?out/i;
const ACTIVE_RE = /salesinventory|active|current|stock|sellable/i;

export function parseStatus(raw: string | undefined | null): "active" | "disc" | "unknown" {
  if (!raw) return "unknown";
  const s = raw.trim();
  if (DISC_RE.test(s)) return "disc";
  if (ACTIVE_RE.test(s)) return "active";
  return "unknown";
}

export function roundStep(mode: string): number {
  switch (mode) {
    case "cent":  return 0.01;
    case "99":    return 1.00;
    case "95":    return 1.00;
    case "05":    return 0.05;
    case "25":    return 0.25;
    case "1":     return 1.00;
    default:      return 0.01;
  }
}

export function roundUp(value: number, mode: string): number {
  if (!isFinite(value) || value <= 0) return value;
  switch (mode) {
    case "cent":
      return Math.ceil(value * 100) / 100;
    case "99":
      return Math.ceil(value) - 0.01;
    case "95":
      return Math.floor(value) + 0.95 <= value
        ? Math.floor(value) + 1.95
        : Math.floor(value) + 0.95;
    case "05":
      return Math.ceil(value * 20) / 20;
    case "25":
      return Math.ceil(value * 4) / 4;
    case "1":
      return Math.ceil(value);
    default:
      return Math.ceil(value * 100) / 100;
  }
}

export function brandKey(name: string | undefined | null): string {
  return norm(name ?? "");
}

export function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}
