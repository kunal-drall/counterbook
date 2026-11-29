"use client";

import { DEFAULT_PARAMS_HYPE_USDC } from "@counterbook/sdk";
import { fmtInt, fmtNum, fmtPct, fmtSignedPct, fmtUsd } from "../lib/format";
import { NETWORK_LABEL } from "../state/chain";
import { useNetwork } from "../state/network";
import type { Leg, VaultView } from "../data/vaultView";
import { Note, Pane, cx } from "./ui";

export function InventoryPane({
  vault,
  vaultError,
  blockNumber,
  className,
}: {
  vault: VaultView | null;
  vaultError: string | null;
  blockNumber: number | null;
  className?: string;
}) {
  const { net, chainId } = useNetwork();
  const deployed = !!net.deployment;
  const base = net.mandate.base.symbol;
  const quote = net.mandate.quote.symbol;

  return (
    <Pane
      title="Inventory"
      source={deployed ? (vault ? `vault.nav() at block ${blockNumber != null ? fmtInt(blockNumber) : ""}` : "Reading vault…") : "Not deployed"}
      className={className}
      bodyClassName="pane-scroll"
    >
      {!deployed ? (
        <NotDeployed network={NETWORK_LABEL[chainId].long} base={base} quote={quote} />
      ) : vaultError && !vault ? (
        <div className="p-3">
          <Note tone="error" title="Vault read failed">
            {vaultError}. Retrying every block.
          </Note>
        </div>
      ) : !vault ? (
        <p className="p-3 text-[12.5px] text-steel">Reading vault.nav()…</p>
      ) : (
        <Deployed v={vault} base={base} quote={quote} />
      )}
    </Pane>
  );
}

function NotDeployed({ network, base, quote }: { network: string; base: string; quote: string }) {
  const p = DEFAULT_PARAMS_HYPE_USDC;
  return (
    <div className="flex flex-col gap-3 p-3">
      <Note tone="transit" title={`Vault not deployed on ${network} yet`}>
        Once it is, this pane reads <code className="font-mono text-[11px] text-fog">vault.nav()</code> every block. Nothing here is
        estimated.
      </Note>
      <dl className="flex flex-col gap-2 text-[12.5px] leading-[1.5]">
        <Item term="NAV and price per share">
          Both legs valued at the HyperCore book mid, in {quote}, net of claims reserved for redemptions.
        </Item>
        <Item term="Pool leg">
          {base} and {quote} in the Uniswap v4 position, valued at the book mid rather than the pool&rsquo;s own price.
        </Item>
        <Item term="Book leg">
          The vault&rsquo;s HyperCore spot balances from precompile 0x801, including funds resting in its maker orders.
        </Item>
        <Item term="In transit">Transfers between HyperEVM and HyperCore that have not landed. Deposits pause until they do.</Item>
        <Item term="HODL benchmark">
          What a share would be worth had it held the target mix. The curator&rsquo;s performance fee is paid only above it.
        </Item>
      </dl>
      <div>
        <h3 className="type-label mb-1">Skew bands with default parameters</h3>
        <SkewBeam skew={null} soft={p.softBand / 1e6} hard={p.hardBand / 1e6} base={base} preview />
      </div>
    </div>
  );
}

function Item({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="font-medium text-fog">{term}</dt>
      <dd className="text-steel">{children}</dd>
    </div>
  );
}

function Deployed({ v, base, quote }: { v: VaultView; base: string; quote: string }) {
  const legs = v.legs;
  const total = legs ? Math.max(legs.pool.value + legs.evm.value + legs.core.value + legs.transit.value, 1e-12) : 1;
  const segs = legs
    ? [
        { key: "pool", label: "Pool leg", value: legs.pool.value, cls: "bg-brass" },
        { key: "evm", label: "Idle on HyperEVM", value: legs.evm.value, cls: "bg-brass-deep" },
        { key: "core", label: "Book leg", value: legs.core.value, cls: "bg-fog/70" },
        { key: "transit", label: "In transit", value: legs.transit.value, cls: "transit-outline bg-transparent" },
      ]
    : [];

  return (
    <div className="flex flex-col">
      {!v.ok ? (
        <div className="px-3 pt-3">
          <Note tone="warn" title="NAV guard is off">
            vault.nav() reports a failed read or a basis or spread guard, so deposits and redemptions revert until it clears.
          </Note>
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-x-3 gap-y-2 px-3 py-3">
        <div className="col-span-2">
          <span className="type-label">Net asset value</span>
          <p className="type-fig-l num text-paper">
            {v.navQuote != null ? fmtUsd(v.navQuote) : ""}
            <span className="ml-1.5 text-[13px] font-medium text-steel [font-stretch:100%]">{quote}</span>
          </p>
        </div>
        <Fig label="Price per share" value={v.pricePerShare != null ? fmtNum(v.pricePerShare, 4) : ""} unit={quote} />
        <Fig label="HODL benchmark" value={v.benchmark != null ? fmtNum(v.benchmark, 4) : ""} unit={quote} />
        <Fig
          label="Against HODL"
          value={v.vsHodlFrac != null ? fmtSignedPct(v.vsHodlFrac, 2) : ""}
          tone={v.vsHodlFrac == null || Math.round(v.vsHodlFrac * 10_000) === 0 ? undefined : v.vsHodlFrac > 0 ? "pos" : "neg"}
        />
        <Fig label="Shares outstanding" value={v.totalSupply != null ? fmtNum(v.totalSupply, 2) : ""} />
      </div>

      {legs ? (
        <>
          <div className="px-3">
            <div className="flex h-2 w-full gap-px overflow-hidden rounded-[1px]" aria-hidden="true">
              {segs
                .filter((s) => s.value > 0)
                .map((s) => (
                  <span key={s.key} className={cx("h-full", s.cls)} style={{ width: `${(s.value / total) * 100}%` }} />
                ))}
            </div>
          </div>
          <table className="mt-2 w-full">
            <caption className="sr-only">Inventory by venue</caption>
            <thead>
              <tr className="type-label">
                <th scope="col" className="px-3 py-1 text-left font-medium">
                  Leg
                </th>
                <th scope="col" className="px-2 py-1 text-right font-medium">
                  {base}
                </th>
                <th scope="col" className="px-2 py-1 text-right font-medium">
                  {quote}
                </th>
                <th scope="col" className="px-3 py-1 text-right font-medium">
                  Share
                </th>
              </tr>
            </thead>
            <tbody className="type-dense num">
              <LegRow label="Pool leg" sw="bg-brass" leg={legs.pool} total={total} />
              <LegRow label="Idle on HyperEVM" sw="bg-brass-deep" leg={legs.evm} total={total} />
              <LegRow label="Book leg" sw="bg-fog/70" leg={legs.core} total={total} />
              {legs.coreHold.base + legs.coreHold.quote > 0 ? (
                <LegRow label="in resting orders" leg={legs.coreHold} total={total} sub />
              ) : null}
              <LegRow label="In transit" sw="transit-outline" leg={legs.transit} total={total} />
              {legs.claims.base + legs.claims.quote > 0 ? (
                <LegRow label="Reserved for claims" leg={legs.claims} total={total} muted />
              ) : null}
            </tbody>
          </table>
        </>
      ) : null}

      <div className="px-3 pb-3 pt-3">
        <h3 className="type-label mb-1">
          Inventory skew against the target {v.targetWeight != null ? fmtPct(v.targetWeight, 0) : ""} {base}
        </h3>
        <SkewBeam skew={v.skewFrac} soft={v.softBand ?? 0.05} hard={v.hardBand ?? 0.15} base={base} />
        {v.coreAccountActive === false ? (
          <p className="mt-2 text-[12px] text-brass-bright">
            The CoreAgent&rsquo;s HyperCore account is not active yet, so it can&rsquo;t place orders.
          </p>
        ) : null}
        {v.failed.length ? <p className="mt-2 text-[12px] text-oxide-bright">Reads that reverted: {v.failed.join(", ")}.</p> : null}
      </div>
    </div>
  );
}

function Fig({ label, value, unit, tone }: { label: string; value: string; unit?: string; tone?: "pos" | "neg" }) {
  return (
    <div className="min-w-0">
      <span className="type-label block truncate">{label}</span>
      <span
        className={cx(
          "type-fig-m num block truncate",
          tone === "pos" ? "text-patina-bright" : tone === "neg" ? "text-oxide-bright" : "text-fog",
        )}
      >
        {value}
        {unit ? <span className="ml-1 text-[12px] font-medium text-steel [font-stretch:100%]">{unit}</span> : null}
      </span>
    </div>
  );
}

function LegRow({
  label,
  sw,
  leg,
  total,
  sub,
  muted,
}: {
  label: string;
  sw?: string;
  leg: Leg;
  total: number;
  sub?: boolean;
  muted?: boolean;
}) {
  return (
    <tr className={cx(muted ? "text-steel" : "text-fog/90")}>
      <th scope="row" className={cx("px-3 py-[2px] text-left font-normal", sub ? "pl-7 text-steel" : "text-steel")}>
        <span className="flex items-center gap-2">
          {sw ? <span aria-hidden="true" className={cx("size-2 shrink-0 rounded-[1px]", sw)} /> : null}
          {label}
        </span>
      </th>
      <td className="px-2 py-[2px] text-right">{fmtNum(leg.base, 4)}</td>
      <td className="px-2 py-[2px] text-right">{fmtNum(leg.quote, 2)}</td>
      <td className="px-3 py-[2px] text-right text-steel">{sub || muted ? "" : fmtPct(leg.value / total, 1)}</td>
    </tr>
  );
}

/**
 * Skew as a balance beam: centre is the target mix. Inside the soft band the vault does nothing;
 * between soft and hard it rests maker orders; past hard it crosses the spread. The brass marker
 * is the vault's skew.
 */
export function SkewBeam({
  skew,
  soft,
  hard,
  base,
  preview,
}: {
  skew: number | null;
  soft: number;
  hard: number;
  base: string;
  preview?: boolean;
}) {
  const span = Math.max(hard * 1.5, skew != null ? Math.abs(skew) * 1.15 : 0, 0.05);
  const pos = (v: number) => 50 + (v / span) * 50;
  const pct = (v: number) => `${pos(v)}%`;
  const state = skew == null ? null : Math.abs(skew) > hard ? "hard" : Math.abs(skew) > soft ? "soft" : "inside";
  const ticks = [-hard, -soft, 0, soft, hard];
  return (
    <div>
      <div
        className="relative h-6"
        role="img"
        aria-label={
          skew == null
            ? `Skew bands${preview ? " with default parameters" : ""}: soft ${fmtPct(soft, 0)}, hard ${fmtPct(hard, 0)}. No skew reading.`
            : `Skew ${fmtSignedPct(skew, 1)}; soft band ${fmtPct(soft, 0)}, hard band ${fmtPct(hard, 0)}.`
        }
      >
        {/* zones */}
        <span aria-hidden="true" className="absolute top-[9px] h-[6px] bg-oxide/25" style={{ left: 0, width: pct(-hard) }} />
        <span aria-hidden="true" className="absolute top-[9px] h-[6px] bg-transit/20" style={{ left: pct(-hard), width: `${pos(-soft) - pos(-hard)}%` }} />
        <span aria-hidden="true" className="absolute top-[9px] h-[6px] bg-slate" style={{ left: pct(-soft), width: `${pos(soft) - pos(-soft)}%` }} />
        <span aria-hidden="true" className="absolute top-[9px] h-[6px] bg-transit/20" style={{ left: pct(soft), width: `${pos(hard) - pos(soft)}%` }} />
        <span aria-hidden="true" className="absolute top-[9px] h-[6px] bg-oxide/25" style={{ left: pct(hard), right: 0 }} />
        {/* ticks */}
        {ticks.map((t) => (
          <span
            key={t}
            aria-hidden="true"
            className={cx("absolute top-[5px] h-[14px] w-px -translate-x-1/2", t === 0 ? "bg-fog" : "bg-steel/70")}
            style={{ left: pct(t) }}
          />
        ))}
        {skew != null ? (
          <span
            aria-hidden="true"
            className="absolute top-0 h-6 w-[3px] -translate-x-1/2 rounded-[1px] bg-brass-bright"
            style={{ left: pct(skew) }}
          />
        ) : null}
      </div>
      <div className="type-label num relative mt-0.5 h-4" aria-hidden="true">
        {ticks
          .filter((t) => t !== 0)
          .map((t) => (
            <span key={t} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: pct(t) }}>
              {t > 0 ? "+" : "\u2212"}
              {fmtPct(Math.abs(t), 0)}
            </span>
          ))}
      </div>
      <div className="type-label mt-0.5 flex justify-between" aria-hidden="true">
        <span>Short {base}</span>
        <span>Target</span>
        <span>Long {base}</span>
      </div>
      <p className="mt-1.5 text-[12px] leading-[1.5] text-steel">
        {skew == null ? (
          <>
            Inside &plusmn;{fmtPct(soft, 0)} the vault does nothing. Between {fmtPct(soft, 0)} and {fmtPct(hard, 0)} the hook rests maker
            orders on HyperCore; past {fmtPct(hard, 0)} it crosses the spread.
          </>
        ) : (
          <>
            <span className="num text-fog">{fmtSignedPct(skew, 2)}</span>{" "}
            {state === "inside"
              ? "inside the soft band: no rebalancing needed."
              : state === "soft"
                ? "past the soft band: the hook rebalances with maker orders."
                : "past the hard band: the hook rebalances with an IOC order."}
          </>
        )}
      </p>
    </div>
  );
}
