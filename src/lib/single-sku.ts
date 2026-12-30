import { randomUUID } from "crypto";
import { prisma } from "@/lib/prisma";
import { logActivity } from "@/lib/activity-log";
import { canAccessCustomer, canPublishToSalsify, getPermissions, productVisibilityWhere } from "@/lib/permissions";
import { resolveSalsifyCredentials } from "@/lib/salsify-auth";
import { updateSalsifyProducts } from "@/lib/salsify/client";
import { loadAnalysisInputs } from "@/lib/db/analysis-inputs";
import { loadProductRows } from "@/lib/db/load-product-rows";
import { applyPendingPublish } from "@/lib/db/pending-publish";
import { computeChannelResults, toChannelConfig, type AnalysisContext, type ChannelWithDb } from "@/lib/pricing/compute-results";
import { FIELDS_UI } from "@/lib/pricing/constants";
import { brandKey } from "@/lib/pricing/helpers";
import { SHIP_COMPONENTS, type ShipComponentKey } from "@/lib/pricing/shipping";
import type { AnalysisResult, ProductRow } from "@/lib/pricing/types";
import { MAX_PROMO_TIERS, type RetailComparison, type RetailInputs, type RetailScenario } from "@/lib/single-sku-retail";

export type { RetailComparison, RetailInputs, RetailScenario } from "@/lib/single-sku-retail";

/** What the calculator lets the user set. Product fields (sku, name, brand, item type) only apply to new SKUs. */
export interface SingleSkuInputs {
  sku?: string;
  name?: string;
  brand?: string;
  amzItemType?: string;
  cost?: number | null;
  /** FOB unit cost, used instead of `cost` on Direct Import (FOB/FCA) channels. */
  fobCost?: number | null;
  units?: number | null;
  price?: number | null;
  shipping?: Partial<Record<ShipComponentKey, number | null>>;
  /** Commercial / Retail channels: the customer's side, for comparing their margins with ours. */
  retail?: RetailInputs;
}

export interface SingleSkuSetup {
  channel: ChannelWithDb;
  context: AnalysisContext;
  /** Existing product row (with cost, server side only), or null for a new SKU. */
  row: ProductRow | null;
  /** True when an existing SKU's cost must stay on the server (viewer lacks data:viewCost). */
  costHidden: boolean;
  canCommit: boolean;
}

type Fail = { error: string; status: number };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const finite = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : null);

/** Checks access and loads the channel, its pricing context and (for an existing SKU) the product. */
export async function loadSingleSkuSetup(
  user: { id: string; role: string },
  customerId: string,
  channelId: string,
  productId: string | null,
): Promise<SingleSkuSetup | Fail> {
  const permissions = await getPermissions(user.role);
  if (!permissions.has("module:singleSku")) return { error: "You don't have access to Single SKU Analysis", status: 403 };
  if (!(await canAccessCustomer(customerId, user.id, user.role))) return { error: "Forbidden", status: 403 };

  const inputs = await loadAnalysisInputs(customerId, {}, { channelId, productIds: [] });
  const channel = inputs?.channels[0];
  if (!inputs || !channel) return { error: "Channel not found", status: 404 };

  let row: ProductRow | null = null;
  if (productId) {
    const visible = await prisma.product.findFirst({
      where: { id: productId, ...(await productVisibilityWhere(user.id, user.role)) },
      select: { id: true },
    });
    if (!visible) return { error: "Product not found", status: 404 };
    [row] = await loadProductRows([productId], [channel]);
    // A commit waiting to be published is this channel's price, as in the analysis.
    if (row) {
      const timing = await prisma.salesChannel.findUnique({ where: { id: channel.id }, select: { priceRecordTiming: true } });
      await applyPendingPublish(customerId, [{ id: channel.id, priceField: channel.priceField, priceRecordTiming: timing?.priceRecordTiming ?? "" }], [row]);
    }
  }

  return {
    channel,
    context: inputs.context,
    row,
    costHidden: !!row && !permissions.has("data:viewCost"),
    canCommit: permissions.has("products:update"),
  };
}

/** Allocation and goal overrides, limited to known channel settings with scalar values. */
export function parseSettings(input: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!isRecord(input)) return out;
  const known = new Set(FIELDS_UI.map((f) => f.key));
  for (const [k, v] of Object.entries(input)) {
    if (!known.has(k)) continue;
    if ((typeof v === "number" && isFinite(v)) || typeof v === "string" || typeof v === "boolean") out[k] = v;
  }
  return out;
}

export function parseInputs(input: unknown): SingleSkuInputs {
  const i = isRecord(input) ? input : {};
  const str = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 200) : undefined);
  const shipping: SingleSkuInputs["shipping"] = {};
  if (isRecord(i.shipping)) {
    for (const c of SHIP_COMPONENTS) {
      const v = i.shipping[c.key];
      shipping[c.key] = v === null ? null : (finite(v) ?? undefined);
    }
  }
  return {
    sku: str(i.sku),
    name: str(i.name),
    brand: str(i.brand),
    amzItemType: str(i.amzItemType),
    cost: i.cost === null ? null : (finite(i.cost) ?? undefined),
    fobCost: i.fobCost === null ? null : (finite(i.fobCost) ?? undefined),
    units: finite(i.units),
    price: i.price === null ? null : (finite(i.price) ?? undefined),
    shipping,
    retail: isRecord(i.retail)
      ? {
          sellingPrice: finite(i.retail.sellingPrice),
          fulfillment: finite(i.retail.fulfillment),
          promoPcts: Array.isArray(i.retail.promoPcts)
            ? i.retail.promoPcts.map(finite).filter((v): v is number => v != null)
            : finite(i.retail.promoPct) != null
              ? [finite(i.retail.promoPct)!]
              : [],
        }
      : undefined,
  };
}

/**
 * Commercial / Retail channels: our margin and the customer's, at our list price and during a promotion. The customer
 * buys at our price and sells at their selling price; a promotion takes a % off our list price and the customer passes
 * it on, so their selling price drops by the same %. Everything is per unit.
 */
function retailComparison(
  setup: SingleSkuSetup,
  inputs: SingleSkuInputs,
  settingsOverrides: Record<string, unknown>,
  result: AnalysisResult,
): RetailComparison {
  const retail = inputs.retail ?? {};
  // Valid tiers, each once, smallest first.
  const promos = [...new Set((retail.promoPcts ?? []).filter((p) => p > 0 && p < 100))]
    .sort((a, b) => a - b)
    .slice(0, MAX_PROMO_TIERS)
    .map((p) => p / 100);
  const units = result.units > 0 ? result.units : 1;
  const sell = retail.sellingPrice != null && retail.sellingPrice > 0 ? retail.sellingPrice : null;
  const fulfillment = retail.fulfillment != null && retail.fulfillment > 0 ? retail.fulfillment : 0;

  const scenario = (r: AnalysisResult, factor: number): RetailScenario | null => {
    if (!(r.price > 0)) return null;
    const priced = !r.invalid;
    const customerSell = sell != null ? sell * factor : null;
    return {
      ourPrice: r.price,
      ourNetMargin: priced ? r.gm : null,
      ourNet: priced ? r.net / units : null,
      customer:
        customerSell != null
          ? {
              sellingPrice: customerSell,
              grossMargin: (customerSell - r.price) / customerSell,
              gross: customerSell - r.price,
              fulfillment,
              netMargin: (customerSell - r.price - fulfillment) / customerSell,
              net: customerSell - r.price - fulfillment,
            }
          : null,
    };
  };

  const regular = scenario(result, 1);
  const promotions: RetailComparison["promotions"] = [];
  if (result.price > 0) {
    for (const promo of promos) {
      const atPromo = computeSingleSku(setup, { ...inputs, price: result.price * (1 - promo), retail: undefined }, settingsOverrides).result;
      const s = scenario(atPromo, 1 - promo);
      if (s) promotions.push({ promo, scenario: s });
    }
  }
  return { regular, promotions };
}

/** Why the result may not match the full analysis for this channel. */
function warningsFor(channel: ChannelWithDb, row: ProductRow): string[] {
  const out: string[] = [];
  if ((channel.blockedBrands ?? []).some((b) => brandKey(b) === brandKey(row.brand))) {
    out.push(`${row.brand} is blocked on this channel, so it's left out of the channel's analysis.`);
  }
  if (row.productId && channel.channelProductIds && !channel.channelProductIds.includes(row.productId)) {
    out.push("This SKU isn't on the channel's Salsify product list, so it's left out of the channel's analysis.");
  }
  return out;
}

/**
 * Runs the pricing engine for one SKU on one channel with the user's inputs and allocation overrides.
 * The channel's brand blocks and product list are ignored (and reported as warnings) so any SKU can be priced.
 */
export function computeSingleSku(setup: SingleSkuSetup, inputs: SingleSkuInputs, settingsOverrides: Record<string, unknown>) {
  const { channel, context, costHidden } = setup;
  const cfg = toChannelConfig(channel);
  const base = setup.row;
  const row: ProductRow = base
    ? { ...base, channelPrices: { ...base.channelPrices } }
    : {
        sku: inputs.sku || "NEW SKU",
        name: inputs.name || undefined,
        brand: inputs.brand || undefined,
        amzItemType: inputs.amzItemType || undefined,
        cost: null,
        channelPrices: {},
      };

  if (!costHidden && inputs.cost !== undefined) row.cost = inputs.cost;
  if (!costHidden && inputs.fobCost !== undefined) row.fobCost = inputs.fobCost;
  if (inputs.units != null && inputs.units >= 1) row.units = Math.round(inputs.units);
  for (const c of SHIP_COMPONENTS) {
    const v = inputs.shipping?.[c.key];
    if (v !== undefined) (row as Record<string, unknown>)[c.key] = v;
  }
  if (inputs.price !== undefined) {
    const hasField = !!cfg.priceField && cfg.priceField !== "__none__";
    if (inputs.price != null && inputs.price > 0) {
      row.channelPrices![channel.id] = inputs.price;
      if (hasField) (row as Record<string, unknown>)[cfg.priceField] = inputs.price;
    } else {
      delete row.channelPrices![channel.id];
      if (hasField) (row as Record<string, unknown>)[cfg.priceField] = null;
    }
  }

  const settings = { ...channel.defaults, ...settingsOverrides };
  // Always price the chosen SKU, even if the channel hides discontinued SKUs; that's reported as a warning.
  const [result] = computeChannelResults(
    { ...channel, blockedBrands: [], channelProductIds: null },
    [row],
    context,
    { settings: { ...settings, hideDisc: false }, overrides: {}, shipEdits: {}, committedShip: {} },
  );
  const warnings = warningsFor(channel, row);
  if (settings.hideDisc && result.disc) {
    warnings.push("This SKU is discontinued and the channel hides discontinued SKUs, so it's left out of the channel's analysis.");
  }
  const safe: AnalysisResult = costHidden ? { ...result, cost: null } : result;
  const retail = cfg.channelType === "commercial" && inputs.retail ? retailComparison(setup, inputs, settingsOverrides, result) : null;
  return { result: safe, settings, warnings, retail };
}

export type SalsifyPublishStatus =
  | { ok: true; skuPropertyId: string; pricePropertyId: string }
  | { ok: false; reason: string };

/**
 * Whether this user can publish this channel's price to Salsify: they have the Salsify Publish permission and an
 * API key, Salsify is enabled with an org, and the customer's field mapping covers the SKU and this channel's price.
 */
export async function salsifyPublishStatus(
  user: { id: string; role: string },
  customerId: string,
  channel: ChannelWithDb,
): Promise<SalsifyPublishStatus> {
  if (!(await canPublishToSalsify(user.role))) return { ok: false, reason: "You don't have the Salsify Publish permission." };
  const [appSettings, dbUser, mappings] = await Promise.all([
    prisma.appSettings.findUnique({ where: { id: "singleton" }, select: { salsifySyncEnabled: true, salsifyOrgId: true } }),
    prisma.user.findUnique({ where: { id: user.id }, select: { salsifyApiKeyEncrypted: true } }),
    prisma.salsifyFieldMapping.findMany({ where: { customerId }, select: { importFieldKey: true, salsifyPropertyId: true } }),
  ]);
  if (!appSettings?.salsifySyncEnabled || !appSettings.salsifyOrgId) return { ok: false, reason: "Salsify isn't enabled in Admin Settings." };
  if (!dbUser?.salsifyApiKeyEncrypted) return { ok: false, reason: "Add your Salsify API key in My Profile." };
  const map = new Map(mappings.map((m) => [m.importFieldKey, m.salsifyPropertyId]));
  const skuPropertyId = map.get("sku");
  const pricePropertyId = channel.priceField && channel.priceField !== "__none__" ? map.get(channel.priceField) : undefined;
  if (!skuPropertyId || !pricePropertyId) {
    return { ok: false, reason: "This customer's Salsify Field Mapping doesn't cover the SKU and this channel's price." };
  }
  return { ok: true, skuPropertyId, pricePropertyId };
}

/**
 * Adds a new SKU to the Product database: creates the product, links it to the customer, and records its cost,
 * shipping and channel price as created in Single SKU Analysis.
 */
export async function createSingleSkuProduct(
  setup: SingleSkuSetup,
  userId: string,
  customerId: string,
  inputs: SingleSkuInputs,
  /** List prices entered on the customer's other channels, by channel id (the active channel's is inputs.price). */
  otherChannelPrices: Record<string, number> = {},
): Promise<{ productId: string; sku: string; price: number | null } | (Fail & { productId?: string })> {
  if (!setup.canCommit) return { error: "You don't have permission to add products", status: 403 };
  const sku = inputs.sku?.trim();
  if (!sku) return { error: "SKU is required", status: 400 };
  if (inputs.cost != null && inputs.cost < 0) return { error: "Cost can't be negative", status: 400 };
  if (inputs.fobCost != null && inputs.fobCost < 0) return { error: "FOB cost can't be negative", status: 400 };

  const existing = await prisma.product.findUnique({ where: { sku }, select: { id: true } });
  if (existing) return { error: `SKU ${sku} already exists in the Product database`, status: 409, productId: existing.id };

  const { channel } = setup;
  const productId = randomUUID();
  const meta = { recordedById: userId, source: "single-sku" };
  const shipping = SHIP_COMPONENTS.flatMap((c) => {
    const v = inputs.shipping?.[c.key];
    return v != null && v >= 0 ? [{ shippingType: c.shippingType, key: c.key, amount: v }] : [];
  });
  const price = inputs.price != null && inputs.price > 0 ? inputs.price : null;
  const otherIds = Object.keys(otherChannelPrices).filter((id) => id !== channel.id && otherChannelPrices[id] > 0);
  const otherChannels = otherIds.length
    ? await prisma.salesChannel.findMany({ where: { id: { in: otherIds }, customerId }, select: { id: true, name: true } })
    : [];
  const prices = [
    ...(price != null ? [{ channelId: channel.id, channelName: channel.name, price }] : []),
    ...otherChannels.map((c) => ({ channelId: c.id, channelName: c.name, price: otherChannelPrices[c.id] })),
  ];

  await prisma.$transaction([
    prisma.product.create({
      data: { id: productId, sku, name: inputs.name || null, brand: inputs.brand || null, amzItemType: inputs.amzItemType || null },
    }),
    prisma.customerProduct.create({ data: { customerId, productId } }),
    ...(inputs.cost != null ? [prisma.costHistory.create({ data: { id: randomUUID(), productId, cost: inputs.cost, ...meta } })] : []),
    ...(inputs.fobCost != null && inputs.fobCost > 0
      ? [prisma.fobCostHistory.create({ data: { id: randomUUID(), productId, cost: inputs.fobCost, ...meta } })]
      : []),
    ...shipping.map((x) =>
      prisma.shippingCostHistory.create({
        data: { id: randomUUID(), productId, shippingType: x.shippingType, amount: x.amount, channelId: channel.id, ...meta },
      }),
    ),
    ...prices.map((p) =>
      prisma.priceHistory.create({ data: { id: randomUUID(), productId, channelId: p.channelId, price: p.price, ...meta } }),
    ),
  ]);

  logActivity({
    action: "product.create",
    category: "product",
    summary: `Added SKU ${sku} from Single SKU Analysis${
      prices.length ? ` at ${prices.map((p) => `$${p.price.toFixed(2)} on ${p.channelName}`).join(", ")}` : ""
    }`,
    detail: {
      productId,
      sku,
      name: inputs.name || null,
      brand: inputs.brand || null,
      channelId: channel.id,
      channelName: channel.name,
      cost: inputs.cost ?? null,
      fobCost: inputs.fobCost ?? null,
      newPrice: price,
      channelPrices: prices.length > 1 ? Object.fromEntries(prices.map((p) => [p.channelName, p.price])) : undefined,
      shipping: Object.fromEntries(shipping.map((x) => [x.key, x.amount])),
    },
    customerId,
    userId,
  });

  return { productId, sku, price };
}

/**
 * Publishes a SKU's list price on the channel to Salsify. For an existing SKU the price is then recorded like any
 * publish (price history with the previous price, and any staged price for this SKU and channel is cleared, since
 * it's superseded). A new SKU's price was already recorded when it was added, so only the publish is logged.
 */
export async function publishSingleSkuPrice(opts: {
  setup: SingleSkuSetup;
  user: { id: string; role: string };
  customerId: string;
  sku: string;
  productId: string;
  price: number;
  isNew: boolean;
  status: Extract<SalsifyPublishStatus, { ok: true }>;
}): Promise<{ ok: true } | Fail> {
  const { setup, user, customerId, sku, productId, price, isNew, status } = opts;
  const { channel } = setup;
  const creds = await resolveSalsifyCredentials(user.id);
  if (!creds.ok) return { error: creds.error, status: creds.status };

  let failure: string | null = null;
  try {
    const result = await updateSalsifyProducts(creds.credentials.organizationId, creds.credentials.apiKey, [
      { sku, skuPropertyId: status.skuPropertyId, properties: { [status.pricePropertyId]: price } },
    ]);
    if (!result.succeeded.includes(sku)) failure = result.failed[0]?.error ?? "Salsify didn't accept the update";
  } catch (err) {
    failure = err instanceof Error ? err.message : "Couldn't reach Salsify";
  }
  if (failure) return { error: `Publish to Salsify failed: ${failure}`, status: 502 };

  await recordSingleSkuPublish({ setup, userId: user.id, customerId, sku, productId, price, isNew });
  return { ok: true };
}

/**
 * Records a price Salsify accepted, like any publish: for an existing SKU, price history with the previous price, and
 * any staged price for this SKU and channel is cleared (it's superseded). A new SKU's price was already recorded when
 * it was added, so only the publish is logged.
 */
export async function recordSingleSkuPublish(opts: {
  setup: SingleSkuSetup;
  userId: string;
  customerId: string;
  sku: string;
  productId: string;
  price: number;
  isNew: boolean;
  /** Extra Activity Log detail, e.g. that it was part of Publish All. */
  detail?: Record<string, unknown>;
}) {
  const { setup, userId, customerId, sku, productId, price, isNew } = opts;
  const { channel } = setup;
  const oldPrice = isNew ? null : (setup.row?.channelPrices?.[channel.id] ?? null);
  if (!isNew) {
    if (oldPrice == null || Math.abs(oldPrice - price) >= 0.005) {
      await prisma.priceHistory.create({
        data: { id: randomUUID(), productId, channelId: channel.id, price, previousPrice: oldPrice, recordedById: userId, source: "publish" },
      });
    }
    const staged = await prisma.salsifyStaged.findUnique({
      where: { customerId_sku_channelId: { customerId, sku, channelId: channel.id } },
    });
    if (staged?.newPrice != null) {
      if (staged.shippingChanges == null) await prisma.salsifyStaged.delete({ where: { id: staged.id } });
      else await prisma.salsifyStaged.update({ where: { id: staged.id }, data: { newPrice: null, oldPrice: null, oldNetMargin: null, newNetMargin: null } });
    }
  }

  logActivity({
    action: "salsify.publish",
    category: "publish",
    summary: `Published ${sku} at $${price.toFixed(2)} on ${channel.name} to Salsify from Single SKU Analysis${isNew ? " (new SKU)" : ""}`,
    detail: { sku, productId, channelId: channel.id, channelName: channel.name, oldPrice, newPrice: price, source: "single-sku", newSku: isNew, ...opts.detail },
    customerId,
    userId,
  });
}

/** { channelId: price } from a request body, keeping positive finite prices only. */
export function parseChannelPrices(input: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isRecord(input)) return out;
  for (const [id, v] of Object.entries(input)) {
    if (typeof v === "number" && isFinite(v) && v > 0) out[id] = v;
  }
  return out;
}
