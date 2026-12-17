// Salsify API client: product listing and bulk product updates.

import { salsifyFetch } from "@/lib/salsify-http";

const SALSIFY_API_BASE = "https://app.salsify.com/api/v1";
const PAGE_SIZE = 100;
const MAX_PAGES = 2000; // safety cap against a runaway/misbehaving API (200,000 products)

export type SalsifyProduct = Record<string, unknown>;

/** One page fetch, exposed on its own for the Test Connection debug tool. */
export async function fetchProductsPage(orgId: string, apiKey: string, page: number, perPage: number): Promise<{ batch: SalsifyProduct[]; status: number }> {
  const url = `${SALSIFY_API_BASE}/orgs/${encodeURIComponent(orgId)}/products?page=${page}&per_page=${perPage}`;
  const res = await salsifyFetch(url, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
    },
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Salsify API error (${res.status}): ${text || res.statusText}`);
  }

  const data = await res.json();
  const batch: SalsifyProduct[] = Array.isArray(data) ? data : (data.data ?? data.products ?? []);
  return { batch, status: res.status };
}

/** One page of products, continuing after `cursor` (from the previous page's `meta.cursor`). */
export async function fetchProductsCursorPage(
  orgId: string,
  apiKey: string,
  cursor: string | null,
  perPage: number,
): Promise<{ batch: SalsifyProduct[]; nextCursor: string | null; total: number | null }> {
  const params = new URLSearchParams({ per_page: String(perPage) });
  if (cursor) params.set("cursor", cursor);
  const url = `${SALSIFY_API_BASE}/orgs/${encodeURIComponent(orgId)}/products?${params}`;
  const res = await salsifyFetch(url, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    timeoutMs: 60_000,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Salsify API error (${res.status}): ${text || res.statusText}`);
  }
  const data = await res.json();
  const batch: SalsifyProduct[] = Array.isArray(data) ? data : (data.data ?? data.products ?? []);
  const next = data?.meta?.cursor;
  const total = Number(data?.meta?.total_entries);
  return { batch, nextCursor: typeof next === "string" && next ? next : null, total: isFinite(total) ? total : null };
}

/**
 * Walks every product in the org, one page (100 products) at a time, handing each page to `onPage`
 * so callers can keep only what they need instead of holding the whole catalog in memory.
 *
 * Pages follow Salsify's cursor (`meta.cursor`, passed back as `cursor`): numbered pages stop at
 * 10,000 results ("result_window limit ... exceeded 10000"). Throws rather than stopping silently
 * when the cursor stops advancing or the catalog is larger than the page cap.
 */
export async function forEachSalsifyProductPage(
  orgId: string,
  apiKey: string,
  onPage: (batch: SalsifyProduct[], pagesFetched: number, productsFetched: number) => void | Promise<void>,
): Promise<number> {
  let fetched = 0;
  let cursor: string | null = null;
  let total: number | null = null;
  let lastId: unknown = undefined;
  for (let page = 1; page <= MAX_PAGES; page++) {
    let result: Awaited<ReturnType<typeof fetchProductsCursorPage>>;
    try {
      result = await fetchProductsCursorPage(orgId, apiKey, cursor, PAGE_SIZE);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`${message} (on page ${page}, ${fetched} product(s) fetched so far)`);
    }
    const { batch, nextCursor } = result;
    total ??= result.total;
    if (batch.length === 0) break;
    // A cursor that doesn't move would return the same page forever.
    const firstId = batch[0]["salsify:id"];
    if (page > 1 && (nextCursor === cursor || (firstId !== undefined && firstId === lastId))) {
      throw new Error(`Salsify's paging cursor stopped advancing on page ${page} (${fetched} product(s) fetched so far).`);
    }
    lastId = firstId;
    fetched += batch.length;
    await onPage(batch, page, fetched);
    if (batch.length < PAGE_SIZE || !nextCursor) break;
    cursor = nextCursor;
    if (page === MAX_PAGES) {
      throw new Error(`Salsify returned more than ${MAX_PAGES * PAGE_SIZE} products; stopped so the catalog isn't imported partially.`);
    }
  }
  if (total != null && fetched < total) {
    throw new Error(`Salsify reported ${total} products but only ${fetched} could be read; stopped so the catalog isn't imported partially.`);
  }
  return fetched;
}

export async function fetchAllSalsifyProducts(
  orgId: string,
  apiKey: string,
  onPage?: (pagesFetched: number, productsFetched: number) => void | Promise<void>
): Promise<SalsifyProduct[]> {
  const products: SalsifyProduct[] = [];
  await forEachSalsifyProductPage(orgId, apiKey, async (batch, pages, fetched) => {
    products.push(...batch);
    if (onPage) await onPage(pages, fetched);
  });
  return products;
}

/** Fetch specific products by their salsify:id (SKU). Returns a map of id → product. */
export async function fetchSalsifyProductsByIds(
  orgId: string,
  apiKey: string,
  ids: string[],
): Promise<Map<string, SalsifyProduct>> {
  const results = new Map<string, SalsifyProduct>();
  const concurrency = 5;
  for (let i = 0; i < ids.length; i += concurrency) {
    const batch = ids.slice(i, i + concurrency);
    const fetches = batch.map(async (id) => {
      const url = `${SALSIFY_API_BASE}/orgs/${encodeURIComponent(orgId)}/products/${encodeURIComponent(id)}`;
      const res = await salsifyFetch(url, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
        },
      });
      if (!res.ok) return;
      const product: SalsifyProduct = await res.json();
      const salsifyId = String(product["salsify:id"] ?? id);
      results.set(salsifyId, product);
    });
    await Promise.all(fetches);
  }
  return results;
}

const LIST_ID_RE = /^s-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Accepts a bare Salsify list id (s-<uuid>) or a full product_lists URL; returns the id or null. */
export function normalizeListId(input: string): string | null {
  const trimmed = input.trim();
  const fromUrl = trimmed.match(/\/(?:product_)?lists\/(s-[0-9a-f-]+)/i)?.[1];
  const id = fromUrl ?? trimmed;
  return LIST_ID_RE.test(id) ? id : null;
}

/** One page of products in a Salsify product list. `listId` must already be normalized. */
export async function fetchListProductsPage(
  orgId: string,
  apiKey: string,
  listId: string,
  page: number,
  perPage = PAGE_SIZE,
): Promise<{ products: SalsifyProduct[]; total: number }> {
  const filter = encodeURIComponent(`=list:'${listId}'`);
  const url = `${SALSIFY_API_BASE}/orgs/${encodeURIComponent(orgId)}/products?filter=${filter}&page=${page}&per_page=${perPage}`;
  const res = await salsifyFetch(url, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    timeoutMs: 60_000,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Salsify list request failed (${res.status}): ${text || res.statusText}`);
  }
  const data = await res.json();
  const products: SalsifyProduct[] = Array.isArray(data) ? data : (data.data ?? []);
  const total = Number(data?.meta?.total_entries ?? products.length);
  return { products, total };
}

/** All products in a Salsify product list, paged. */
export async function fetchSalsifyListProducts(
  orgId: string,
  apiKey: string,
  listId: string,
  onPage?: (fetched: number, total: number) => void | Promise<void>,
): Promise<{ products: SalsifyProduct[]; total: number }> {
  const products: SalsifyProduct[] = [];
  let total = 0;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await fetchListProductsPage(orgId, apiKey, listId, page);
    total = res.total;
    for (const p of res.products) {
      delete p["salsify:digital_assets"];
      products.push(p);
    }
    if (onPage) await onPage(products.length, total);
    if (res.products.length < PAGE_SIZE || products.length >= total) break;
  }
  return { products, total };
}

/** Flattens a Salsify property value: localized objects → en-US (or first), arrays → first element. */
export function salsifyScalar(value: unknown): string | null {
  if (value == null) return null;
  if (Array.isArray(value)) return value.length > 0 ? salsifyScalar(value[0]) : null;
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return salsifyScalar(obj["en-US"] ?? Object.values(obj)[0]);
  }
  const s = String(value).trim();
  return s || null;
}

/** Pulls the first element out of a Salsify " | "-delimited array-style string value. */
export function firstDelimited(value: unknown): string | null {
  if (value == null) return null;
  const str = String(value);
  const first = str.split(" | ")[0]?.trim();
  return first || null;
}

export interface SalsifyProductUpdate {
  sku: string;
  skuPropertyId: string;
  properties: Record<string, unknown>;
}

const BULK_CHUNK_SIZE = 100;

export async function updateSalsifyProducts(
  orgId: string,
  apiKey: string,
  updates: SalsifyProductUpdate[],
): Promise<{ succeeded: string[]; failed: { sku: string; error: string }[] }> {
  const succeeded: string[] = [];
  const failed: { sku: string; error: string }[] = [];

  for (let i = 0; i < updates.length; i += BULK_CHUNK_SIZE) {
    const chunk = updates.slice(i, i + BULK_CHUNK_SIZE);
    const payload = chunk.map((u) => ({
      "salsify:id": u.sku,
      [u.skuPropertyId]: u.sku,
      ...u.properties,
    }));

    const url = `${SALSIFY_API_BASE}/orgs/${encodeURIComponent(orgId)}/products`;
    const res = await salsifyFetch(url, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      timeoutMs: 60_000,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      for (const u of chunk) {
        failed.push({ sku: u.sku, error: `Salsify API error (${res.status}): ${text || res.statusText}` });
      }
    } else {
      for (const u of chunk) {
        succeeded.push(u.sku);
      }
    }
  }

  return { succeeded, failed };
}
