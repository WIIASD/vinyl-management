import { Calculator, ChevronDown, ChevronUp } from "lucide-react";
import { useState } from "react";
import { computeProportionalLoadedPrice, convertCurrencyToUsd } from "../lib/format";

interface FxShippingCalcProps {
  fxRates: Record<string, number>;
  onApply: (priceUsd: number, noteSnippet: string, currency: string, originalAmount: number) => void;
}

export function FxShippingCalc({ fxRates, onApply }: FxShippingCalcProps) {
  const [open, setOpen] = useState(false);
  const [currency, setCurrency] = useState("CNY");
  const [rawAmount, setRawAmount] = useState("");
  const [subtotal, setSubtotal] = useState("");
  const [shipping, setShipping] = useState("");
  const [copiesTotal, setCopiesTotal] = useState("1");
  const [copiesKept, setCopiesKept] = useState("1");

  const currencies = Object.keys(fxRates).length > 0 ? Object.keys(fxRates) : ["USD", "CNY", "JPY", "EUR", "GBP"];
  const itemVal = parseFloat(rawAmount) || 0;
  const subVal = parseFloat(subtotal) || itemVal;
  const shipVal = parseFloat(shipping) || 0;
  const totalCopies = Math.max(1, parseInt(copiesTotal, 10) || 1);
  const keptCopies = Math.max(1, parseInt(copiesKept, 10) || 1);

  const loadedInOrig =
    shipVal > 0 || totalCopies !== keptCopies
      ? computeProportionalLoadedPrice(itemVal, subVal, shipVal, keptCopies, totalCopies)
      : itemVal;
  const rate = fxRates[currency] ?? (currency === "USD" ? 1 : 0);
  const usdResult = convertCurrencyToUsd(loadedInOrig, currency, fxRates);

  const handleApply = () => {
    if (itemVal <= 0) return;
    const parts: string[] = [];
    if (currency !== "USD") parts.push(`${currency} ${loadedInOrig.toFixed(2)} @ ${rate}`);
    if (shipVal > 0) parts.push(`incl. proportional shipping/tax`);
    if (totalCopies > keptCopies) parts.push(`bought ${totalCopies}, kept ${keptCopies}`);
    onApply(usdResult, parts.join(", "), currency, loadedInOrig);
  };

  return (
    <div className="rounded-[3px] border border-ink/[0.13] bg-surface">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs font-medium text-ink/90 transition hover:text-accent"
      >
        <span className="flex items-center gap-2">
          <Calculator className="h-3.5 w-3.5 text-accent" />
          FX &amp; Shipping Split Calculator
        </span>
        {open ? <ChevronUp className="h-4 w-4 text-muted" /> : <ChevronDown className="h-4 w-4 text-muted" />}
      </button>

      {open && (
        <div className="space-y-3 border-t border-ink/[0.1] p-3.5">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            <label className="block">
              <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">Currency</span>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
              >
                {currencies.map((c) => (
                  <option key={c} value={c}>
                    {c} (×{fxRates[c] ?? 1})
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">Item Price ({currency})</span>
              <input
                type="number"
                step="0.01"
                value={rawAmount}
                onChange={(e) => setRawAmount(e.target.value)}
                placeholder="e.g. 788"
                className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">Order Subtotal ({currency})</span>
              <input
                type="number"
                step="0.01"
                value={subtotal}
                onChange={(e) => setSubtotal(e.target.value)}
                placeholder={rawAmount || "optional"}
                className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">Shipping+Tax ({currency})</span>
              <input
                type="number"
                step="0.01"
                value={shipping}
                onChange={(e) => setShipping(e.target.value)}
                placeholder="0.00"
                className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">Copies Bought</span>
              <input
                type="number"
                min="1"
                value={copiesTotal}
                onChange={(e) => setCopiesTotal(e.target.value)}
                className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">Copies Kept</span>
              <input
                type="number"
                min="1"
                value={copiesKept}
                onChange={(e) => setCopiesKept(e.target.value)}
                className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ink/[0.08] pt-3 text-xs">
            <span className="text-muted">
              Loaded:{" "}
              <strong className="font-mono text-ink tabular-nums">
                {currency} {loadedInOrig.toFixed(2)}
              </strong>{" "}
              →{" "}
              <strong className="font-mono text-accent tabular-nums">
                ${usdResult.toFixed(2)} USD
              </strong>
            </span>
            <button
              type="button"
              disabled={itemVal <= 0}
              onClick={handleApply}
              className="rounded-[2px] bg-accent px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-40"
            >
              Apply to Price
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
