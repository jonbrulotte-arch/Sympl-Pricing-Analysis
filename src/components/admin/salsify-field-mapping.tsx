"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { IMPORT_FIELDS } from "@/lib/pricing/constants";

/** How the fields are grouped on the page; any field not listed lands in "Other". */
const GROUPS: { title: string; keys: string[] }[] = [
  { title: "Product", keys: ["sku", "name", "brand", "invStatus", "available", "shippingWeight", "units"] },
  { title: "Cost & shipping", keys: ["cost", "fobCost", "shipping", "mcfShip", "mcfFreight", "fbaFee"] },
  { title: "Prices", keys: ["priceJSP", "priceMCF", "priceWM", "priceShopify", "priceFBM", "priceFBA"] },
  { title: "Amazon", keys: ["asin", "fbaClass", "amzCategory", "amzItemType", "amzCommission"] },
  { title: "Fees", keys: ["royalty", "ppc", "fvfFixed"] },
];

const HINTS: Record<string, string> = {
  sku: "Required",
  shipping: "One blended cost per SKU, whatever the carrier",
  units: "Any value: units are always 1",
};

interface Customer {
  id: string;
  name: string;
}

/** Admin editor for the global Salsify field mapping used by Products → Salsify Sync. */
export function SalsifyFieldMappingSettings() {
  const [mapping, setMapping] = useState<Record<string, string> | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [copyFrom, setCopyFrom] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/admin/settings/salsify-mapping");
    if (!res.ok) {
      setMessage({ type: "error", text: "Couldn't load the field mapping" });
      setMapping({});
      return;
    }
    const data = await res.json();
    setMapping(data.mapping ?? {});
    setCustomers(data.customers ?? []);
  }, []);

  useEffect(() => { load(); }, [load]);

  function setValue(key: string, value: string) {
    setMapping((m) => ({ ...(m ?? {}), [key]: value }));
    setMessage(null);
  }

  async function copyFromCustomer() {
    if (!copyFrom) return;
    const res = await fetch(`/api/admin/settings/salsify-mapping?fromCustomer=${encodeURIComponent(copyFrom)}`);
    if (!res.ok) {
      setMessage({ type: "error", text: "Couldn't load that customer's mapping" });
      return;
    }
    const data = await res.json();
    setMapping((m) => ({ ...(m ?? {}), ...(data.mapping ?? {}) }));
    const name = customers.find((c) => c.id === copyFrom)?.name ?? "the customer";
    setMessage({ type: "success", text: `Copied ${name}'s mapping. Review it, then save.` });
  }

  async function save() {
    if (!mapping) return;
    setSaving(true);
    setMessage(null);
    const res = await fetch("/api/admin/settings/salsify-mapping", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mapping }),
    });
    setSaving(false);
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      setMessage({ type: "error", text: data?.error ?? "Couldn't save the field mapping" });
      return;
    }
    setMapping(data.mapping ?? mapping);
    setMessage({ type: "success", text: "Saved. The next Products → Salsify Sync uses this mapping." });
  }

  if (!mapping) return <p className="text-sm text-gray-500">Loading...</p>;

  const listed = new Set(GROUPS.flatMap((g) => g.keys));
  const groups = [...GROUPS, { title: "Other", keys: IMPORT_FIELDS.map((f) => f.key).filter((k) => !listed.has(k)) }]
    .map((g) => ({ ...g, fields: g.keys.map((k) => IMPORT_FIELDS.find((f) => f.key === k)).filter((f) => !!f) }))
    .filter((g) => g.fields.length > 0);

  return (
    <div className="space-y-5">
      {customers.length > 0 && (
        <div className="flex flex-wrap items-end gap-2 rounded-md bg-gray-50 p-3">
          <div className="min-w-56 flex-1">
            <label className="block text-xs font-medium text-gray-700 mb-1">Start from a customer&apos;s mapping</label>
            <Select value={copyFrom} onValueChange={setCopyFrom}>
              <SelectTrigger>
                <SelectValue placeholder="Choose a customer" />
              </SelectTrigger>
              <SelectContent>
                {customers.map((c) => (
                  <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button variant="outline" onClick={copyFromCustomer} disabled={!copyFrom}>
            <Copy className="h-4 w-4 mr-1.5" />
            Copy mapping
          </Button>
        </div>
      )}

      {groups.map((g) => (
        <div key={g.title}>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-2">{g.title}</h3>
          <div className="space-y-2">
            {g.fields.map((f) => (
              <div key={f.key} className="grid grid-cols-1 sm:grid-cols-2 gap-1 sm:gap-3 items-center">
                <label className="text-sm text-gray-700" htmlFor={`sfm-${f.key}`}>
                  {f.label}
                  {HINTS[f.key] && <span className="block text-xs text-gray-400">{HINTS[f.key]}</span>}
                </label>
                <Input
                  id={`sfm-${f.key}`}
                  value={mapping[f.key] ?? ""}
                  onChange={(e) => setValue(f.key, e.target.value)}
                  placeholder="Not imported"
                />
              </div>
            ))}
          </div>
        </div>
      ))}

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={save} disabled={saving}>
          <Save className="h-4 w-4 mr-1.5" />
          {saving ? "Saving..." : "Save Mapping"}
        </Button>
        {message && (
          <span className={message.type === "error" ? "text-sm text-red-600" : "text-sm text-green-600"}>{message.text}</span>
        )}
      </div>

      <div className="bg-blue-50 border border-blue-200 rounded-md p-3 text-xs text-gray-700">
        Enter each field&apos;s Salsify property ID, exactly as it appears in Salsify (for example{" "}
        <strong>Shipping Rate (2027)</strong>). When a property holds several values, only the first is used.
        Localized properties use their en-US value. Leave a field blank to skip it.
      </div>
    </div>
  );
}
