"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import Link from "next/link";
import { Save } from "lucide-react";

interface Props {
  productId: string;
  currentCost: number | null;
  /** FOB unit cost, used by Direct Import (FOB/FCA) channels instead of the unit cost. */
  currentFobCost?: number | null;
  currentShipping: Record<string, number>;
  hideCost?: boolean;
  shippingTypes?: string[];
  /** Case SKU ("<base>-CASE-<qty>"): unit and FOB cost are the base part's × qty, shown read-only. */
  caseCost?: {
    baseSku: string;
    baseProductId: string | null;
    qty: number;
    baseCost: number | null;
    baseFobCost: number | null;
    cost: number | null;
    fobCost: number | null;
  } | null;
}

const money = (n: number | null) => (n == null ? "—" : `$${n.toFixed(2)}`);

const SHIPPING_LABELS: Record<string, string> = {
  std: "Standard Shipping",
  mcf_ship: "MCF Ship",
  mcf_freight: "MCF Freight",
  fba_fee: "FBA Fee",
};

export function ProductEditor({ productId, currentCost, currentFobCost = null, currentShipping, hideCost, shippingTypes, caseCost = null }: Props) {
  const router = useRouter();
  const [fobCost, setFobCost] = useState(currentFobCost?.toString() ?? "");
  const [cost, setCost] = useState(currentCost?.toString() ?? "");
  const [shipping, setShipping] = useState<Record<string, string>>({
    std: currentShipping.std?.toString() ?? "",
    mcf_ship: currentShipping.mcf_ship?.toString() ?? "",
    mcf_freight: currentShipping.mcf_freight?.toString() ?? "",
    fba_fee: currentShipping.fba_fee?.toString() ?? "",
  });
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSave() {
    setSaving(true);
    setError(null);
    setSaved(false);

    const body: Record<string, number> = {};
    const costVal = parseFloat(cost);
    if (!caseCost && isFinite(costVal) && costVal >= 0 && costVal !== currentCost) {
      body.cost = costVal;
    }
    const fobVal = parseFloat(fobCost);
    if (!caseCost && !hideCost && isFinite(fobVal) && fobVal > 0 && fobVal !== currentFobCost) {
      body.fobCost = fobVal;
    }

    const fieldMap: Record<string, string> = {
      std: "shipping",
      mcf_ship: "mcfShip",
      mcf_freight: "mcfFreight",
      fba_fee: "fbaFee",
    };
    for (const [type, field] of Object.entries(fieldMap)) {
      const val = parseFloat(shipping[type]);
      if (isFinite(val) && val >= 0 && val !== currentShipping[type]) {
        body[field] = val;
      }
    }

    if (Object.keys(body).length === 0) {
      setSaving(false);
      return;
    }

    const res = await fetch(`/api/products/${productId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    setSaving(false);

    if (res.ok) {
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      router.refresh();
    } else {
      const data = await res.json().catch(() => ({}));
      setError(data.error || "Failed to save");
    }
  }

  return (
    <Card className="mb-6">
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="text-base">{shippingTypes && shippingTypes.length > 0 ? "Cost & Shipping" : "Cost"}</CardTitle>
        <div className="flex items-center gap-2">
          {saved && <span className="text-sm text-green-600">Saved</span>}
          {error && <span className="text-sm text-red-600">{error}</span>}
          <Button size="sm" onClick={handleSave} disabled={saving}>
            <Save className="h-3.5 w-3.5 mr-1.5" />
            {saving ? "Saving..." : "Save"}
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-6 gap-4">
          {!hideCost && caseCost && (
            <>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Unit Cost</label>
                <p className="h-9 flex items-center px-3 rounded-md border border-gray-200 bg-gray-50 text-sm text-gray-900">{money(caseCost.cost)}</p>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">FOB Unit Cost</label>
                <p className="h-9 flex items-center px-3 rounded-md border border-gray-200 bg-gray-50 text-sm text-gray-900">{money(caseCost.fobCost)}</p>
              </div>
            </>
          )}
          {!hideCost && !caseCost && (
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Unit Cost</label>
            <div className="relative">
              <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-gray-600">$</span>
              <Input
                type="number"
                step="0.01"
                value={cost}
                onChange={(e) => setCost(e.target.value)}
                className="pl-6"
              />
            </div>
          </div>
          )}
          {!hideCost && !caseCost && (
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1" title="Used by Direct Import (FOB/FCA) channels instead of the unit cost">
              FOB Unit Cost
            </label>
            <div className="relative">
              <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-gray-600">$</span>
              <Input
                type="number"
                step="0.01"
                value={fobCost}
                onChange={(e) => setFobCost(e.target.value)}
                className="pl-6"
                placeholder="Direct Import"
              />
            </div>
          </div>
          )}
          {Object.entries(SHIPPING_LABELS).filter(([type]) => !shippingTypes || shippingTypes.includes(type)).map(([type, label]) => (
            <div key={type}>
              <label className="block text-xs font-medium text-gray-700 mb-1">{label}</label>
              <div className="relative">
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-gray-600">$</span>
                <Input
                  type="number"
                  step="0.01"
                  value={shipping[type]}
                  onChange={(e) => setShipping((prev) => ({ ...prev, [type]: e.target.value }))}
                  className="pl-6"
                />
              </div>
            </div>
          ))}
        </div>
        {!hideCost && caseCost && (
          <p className="mt-3 text-xs text-gray-500">
            Case of {caseCost.qty}: unit cost is{" "}
            {caseCost.baseProductId ? (
              <Link href={`/products/${caseCost.baseProductId}`} className="text-blue-600 hover:underline">{caseCost.baseSku}</Link>
            ) : (
              <span className="font-medium text-gray-700">{caseCost.baseSku}</span>
            )}
            &apos;s cost ({money(caseCost.baseCost)}) × {caseCost.qty}
            {caseCost.baseFobCost != null && <>; FOB {money(caseCost.baseFobCost)} × {caseCost.qty}</>}.{" "}
            {!caseCost.baseProductId
              ? `${caseCost.baseSku} isn't in the product database, so this SKU has no cost.`
              : caseCost.baseCost == null
                ? `${caseCost.baseSku} has no unit cost yet, so this SKU has no cost.`
                : `Change the cost on ${caseCost.baseSku}.`}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
