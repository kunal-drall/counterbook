"use client";

import { fmtBp, fmtInt, fmtPct } from "../lib/format";
import { useNetwork } from "../state/network";
import type { FeeModel } from "../data/fee";
import type { FeeQuoteView } from "../data/types";
import { Pane, RegimeBadge, cx } from "./ui";

export function FeePane({ model, className }: { model: FeeModel | null; className?: string }) {
  const { net } = useNetwork();
  const base = net.mandate.base.symbol;
  const source = !model
    ? "Waiting for a book read"
    : model.preview
      ? "Preview, default parameters"
      : `hook.quoteFee at block ${model.blockNumber != null ? fmtInt(model.blockNumber) : ""}`;

  return (
    <Pane title="Pool swap fee" source={source} className={className} bodyClassName="pane-scroll">
      {!model ? (
        <p className="px-3 py-3 text-[12.5px] text-steel">The fee is computed from the HyperCore book; it appears with the first read.</p>
      ) : (
        <div className="flex flex-col">
          <div className="grid grid-cols-2 border-b border-slate">
            <Side label={`Swap sells ${base}`} q={model.sell} preview={model.preview} />
            <Side label={`Swap buys ${base}`} q={model.buy} preview={model.preview} className="border-l border-slate" />
          </div>

          <table className="w-full border-b border-slate">
            <caption className="sr-only">Fee terms in basis points</caption>
            <thead>
              <tr className="type-label text-left">
                <th scope="col" className="px-3 pb-0.5 pt-2 font-medium">
                  Term
                </th>
                <th scope="col" className="w-[30%] px-3 pb-0.5 pt-2 text-right font-medium">
                  Sells
                </th>
                <th scope="col" className="w-[30%] px-3 pb-0.5 pt-2 text-right font-medium">
                  Buys
                </th>
              </tr>
            </thead>
            <tbody className="type-dense num">
              <TermRow name="Base" hint="f_base" s={model.sell.terms?.base} b={model.buy.terms?.base} />
              <TermRow name="Gap" hint="pool vs book" s={model.sell.terms?.gap} b={model.buy.terms?.gap} />
              <TermRow name="Spread" hint="half-spread" s={model.sell.terms?.spread} b={model.buy.terms?.spread} />
              <TermRow name="Inventory" hint="skew" s={model.sell.terms?.inventory} b={model.buy.terms?.inventory} signed />
              <tr className="border-t border-slate/70 text-fog">
                <th scope="row" className="px-3 py-1 text-left font-medium">
                  Sum
                </th>
                <td className="px-3 py-1 text-right">{model.sell.rawBp != null ? fmtBp(model.sell.rawBp) : ""}</td>
                <td className="px-3 py-1 text-right">{model.buy.rawBp != null ? fmtBp(model.buy.rawBp) : ""}</td>
              </tr>
            </tbody>
          </table>

          <ClampNote sell={model.sell} buy={model.buy} />

          <div className="px-3 pb-3 pt-2">
            <h3 className="type-label mb-1.5">Regime thresholds</h3>
            <Guard label="Book spread" value={model.guards.spreadBp} cap={model.guards.spreadCapBp} unit="bp" />
            <Guard label="Basis to perp oracle" value={model.guards.basisBp} cap={model.guards.basisCapBp} unit="bp" />
            <Guard
              label="Pool gap to book"
              value={model.guards.gapBp != null ? Math.abs(model.guards.gapBp) : null}
              cap={model.guards.gapCapBp}
              unit="bp"
              missing="Needs the pool"
            />
            <Guard
              label="Inventory skew (soft band)"
              value={model.guards.skewPct != null ? Math.abs(model.guards.skewPct) : null}
              cap={model.guards.softBandPct}
              unit="%"
              missing="Needs the vault"
              overTone="transit"
            />
          </div>

          {model.preview ? (
            <p className="border-t border-slate px-3 py-2.5 text-[12px] leading-[1.5] text-steel">
              Computed in your browser with the SDK&rsquo;s <code className="font-mono text-[11px] text-fog">computeFee</code> (a port of the
              hook&rsquo;s FeeMath) on this block&rsquo;s book and the default parameters. With no pool yet, the pool price is placed at the book
              mid (gap 0) and skew is 0. Once deployed, these numbers come from <code className="font-mono text-[11px] text-fog">hook.quoteFee</code>.
            </p>
          ) : model.verify ? (
            <p className="border-t border-slate px-3 py-2.5 text-[12px] leading-[1.5] text-steel">
              {model.verify.sell && model.verify.buy ? (
                <>
                  Recomputed with <code className="font-mono text-[11px] text-fog">computeFee</code> from the same block&rsquo;s inputs:{" "}
                  <span className="text-patina-bright">matches the hook</span>.
                </>
              ) : (
                <>
                  Recomputed with <code className="font-mono text-[11px] text-fog">computeFee</code>:{" "}
                  <span className="text-oxide-bright">differs from the hook</span>. Reads may span two blocks; check the Inspector.
                </>
              )}
            </p>
          ) : null}
        </div>
      )}
    </Pane>
  );
}

function Side({ label, q, preview, className }: { label: string; q: FeeQuoteView; preview: boolean; className?: string }) {
  return (
    <div className={cx("flex flex-col gap-1 px-3 py-2.5", className)}>
      <span className="type-label">{label}</span>
      <span className="type-fig-l num text-paper">
        {fmtBp(q.feeBp)}
        <span className="ml-1 text-[13px] font-medium text-steel [font-stretch:100%]">bp</span>
      </span>
      <span>
        <RegimeBadge regime={q.regime} preview={preview} />
      </span>
    </div>
  );
}

function TermRow({
  name,
  hint,
  s,
  b,
  signed,
}: {
  name: string;
  hint: string;
  s: number | undefined;
  b: number | undefined;
  signed?: boolean;
}) {
  const f = (v: number | undefined) => (v == null ? "" : signed && v > 0 ? `+${fmtBp(v)}` : v < 0 ? `−${fmtBp(-v)}` : fmtBp(v));
  return (
    <tr className="text-fog/90">
      <th scope="row" className="whitespace-nowrap px-3 py-[2px] text-left font-normal text-steel">
        {name}
        <span className="ml-1.5 text-steel/60 max-[420px]:hidden">{hint}</span>
      </th>
      <td className="px-3 py-[2px] text-right">{f(s)}</td>
      <td className="px-3 py-[2px] text-right">{f(b)}</td>
    </tr>
  );
}

function ClampNote({ sell, buy }: { sell: FeeQuoteView; buy: FeeQuoteView }) {
  const c = sell.clamp ?? buy.clamp;
  if (!c) return null;
  const text =
    c === "dislocated"
      ? "A threshold below is exceeded, so the regime is Dislocated and the fee is the maximum fee, not the sum."
      : c === "fallback"
        ? "A HyperCore read failed, so the hook charges the fixed fallback fee."
        : c === "max"
          ? "The sum is above the maximum fee, so the maximum is charged."
          : "The sum is below the minimum fee, so the minimum is charged.";
  return <p className="border-b border-slate px-3 py-2 text-[12px] leading-[1.5] text-steel">{text}</p>;
}

function Guard({
  label,
  value,
  cap,
  unit,
  missing,
  overTone = "oxide",
}: {
  label: string;
  value: number | null;
  cap: number;
  unit: "bp" | "%";
  missing?: string;
  overTone?: "oxide" | "transit";
}) {
  const over = value != null && value > cap;
  const ratio = value != null && cap > 0 ? Math.min(1, value / cap) : 0;
  const fmt = (v: number) => (unit === "%" ? fmtPct(v / 100, 1) : fmtBp(v, v >= 100 ? 0 : 1));
  return (
    <div className="py-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="type-dense truncate text-steel">{label}</span>
        <span className="type-dense num shrink-0">
          {value == null ? (
            <span className="text-steel/80">{missing}</span>
          ) : (
            <span className={over ? (overTone === "oxide" ? "text-oxide-bright" : "text-transit") : "text-fog"}>{fmt(value)}</span>
          )}
          <span className="text-steel">
            {" "}
            / {fmt(cap)}
            {unit === "bp" ? " bp" : ""}
          </span>
        </span>
      </div>
      <div className="mt-1 h-[3px] w-full rounded-full bg-slate" aria-hidden="true">
        {value != null ? (
          <div
            className={cx(
              "h-full rounded-full",
              over ? (overTone === "oxide" ? "bg-oxide" : "bg-transit") : "bg-steel/70",
            )}
            style={{ width: `${Math.max(2, ratio * 100)}%` }}
          />
        ) : null}
      </div>
    </div>
  );
}
