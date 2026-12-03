"use client";

import { useState } from "react";
import { toFunctionSelector, type AbiFunction } from "viem";
import { counterbookVaultAbi } from "@counterbook/sdk";
import { fmtBp, fmtDateTime, fmtInt, fmtUnits, shortHex } from "../lib/format";
import { explorerTxUrl } from "../lib/links";
import { NETWORK_LABEL } from "../state/chain";
import { useNetwork } from "../state/network";
import type { ChainEvent, EventsState } from "../data/useEvents";
import { ExternalLink, Note, cx } from "./ui";

type Filter = "all" | "swaps" | "orders" | "vault";
const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "swaps", label: "Swaps" },
  { key: "orders", label: "Orders" },
  { key: "vault", label: "Vault" },
];

const REGIME = ["Calm", "Rebalancing", "Dislocated", "Fallback"];

/** CounterbookHook REASON_* codes on MakerOrderCancelled. */
const CANCEL_REASON: Record<number, string> = {
  1: "Past its lifetime (TTL): cancel sent through CoreWriter",
  2: "Too far from the book mid: cancel sent to reprice",
  3: "Gone from the book (hold is 0): filled or rejected, inferred from balances",
  4: "Still resting after a cancel: cancel sent again",
};

export function ActivityPane({ state }: { state: EventsState }) {
  const { net, chainId } = useNetwork();
  const [filter, setFilter] = useState<Filter>("all");
  const dep = net.deployment;

  if (!dep) {
    return (
      <div className="p-3">
        <Note tone="transit" title={`Nothing to show on ${NETWORK_LABEL[chainId].long} yet`}>
          After deployment this tab lists the vault&rsquo;s and hook&rsquo;s events from the deployment block on: swaps with the fee each paid,
          maker orders, deposits, redemptions, recenters, sweeps, performance-fee crystallizations and parameter changes, each linked to its
          transaction.
        </Note>
      </div>
    );
  }

  const rows = state.events.filter((e) => e.source !== "coreWriter").filter((e) => matches(e, filter));

  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate px-3 py-1.5">
        <div role="group" aria-label="Filter events" className="flex">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
              className={cx(
                "h-6 rounded-[2px] px-2 text-[12px] [font-stretch:87.5%]",
                filter === f.key ? "bg-slate font-semibold text-fog" : "font-medium text-steel hover:text-fog",
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
        <p className="type-label" role="status">
          {state.error
            ? `getLogs failed (${state.error}); retrying`
            : state.fromBlock != null
              ? `Blocks ${fmtInt(state.fromBlock)} to ${fmtInt(state.toBlock ?? 0)}${state.backfillDone ? "" : ", loading older…"}`
              : "Scanning recent blocks…"}
        </p>
      </div>
      <div className="pane-scroll">
        <table className="w-full min-w-[620px]">
          <thead>
            <tr className="type-label text-left">
              <th scope="col" className="px-3 py-1 font-medium">Block</th>
              <th scope="col" className="px-2 py-1 font-medium">Event</th>
              <th scope="col" className="px-2 py-1 font-medium">Details</th>
              <th scope="col" className="px-3 py-1 font-medium">Tx</th>
            </tr>
          </thead>
          <tbody className="type-dense num">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-3 py-2 text-steel">
                  {state.fromBlock == null ? "Scanning…" : "No events of this kind in the scanned blocks."}
                </td>
              </tr>
            ) : (
              rows.slice(0, 200).map((e) => {
                const url = explorerTxUrl(net, e.txHash);
                const t = state.blockTimes[e.blockNumber];
                return (
                  <tr key={e.key} className={cx("align-top", state.liveFrom != null && e.blockNumber > state.liveFrom && "row-flash")}>
                    <td className="whitespace-nowrap px-3 py-1 text-steel">
                      {fmtInt(e.blockNumber)}
                      {t ? <span className="block text-[11px] text-steel/80">{fmtDateTime(t)}</span> : null}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1 text-fog">{label(e)}</td>
                    <td className="px-2 py-1 text-fog/90">{details(e, net.mandate.base.symbol, net.mandate.quote.symbol, net.mandate.base.evmDecimals, net.mandate.quote.evmDecimals)}</td>
                    <td className="px-3 py-1">
                      {url ? (
                        <ExternalLink href={url} className="font-mono text-[11px] text-fog">
                          {shortHex(e.txHash, 6, 4)}
                        </ExternalLink>
                      ) : (
                        <span className="font-mono text-[11px] text-fog" title={e.txHash} translate="no">
                          {shortHex(e.txHash, 6, 4)}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function matches(e: ChainEvent, f: Filter): boolean {
  if (f === "all") return true;
  if (f === "swaps") return e.name === "SwapPriced" || e.name === "ReadFailed";
  if (f === "orders") return e.name === "MakerOrderPlaced" || e.name === "MakerOrderCancelled";
  return e.source === "vault" || e.source === "curator";
}

const LABELS: Record<string, string> = {
  SwapPriced: "Swap priced",
  ReadFailed: "HyperCore read failed",
  MakerOrderPlaced: "Maker order placed",
  MakerOrderCancelled: "Order cancelled",
  Deposited: "Deposit",
  Redeemed: "Redemption",
  Claimed: "Claim paid",
  Recentered: "Range recentered",
  Swept: "Sweep",
  Crystallized: "Performance fee",
  ParamsProposed: "Parameters proposed",
  ParamsActivated: "Parameters activated",
  DepositsPausedSet: "Deposit pause changed",
  Executed: "Curator action, hash-signed",
  KeysRotated: "Curator keys rotated",
};

/** Vault functions a PostQuantumCurator calls, by selector (from the SDK's vault ABI). */
const CURATOR_CALLS: Record<string, string> = Object.fromEntries(
  counterbookVaultAbi
    .filter((x) => x.type === "function" && ["proposeParams", "setDepositsPaused", "transfer", "approve"].includes(x.name))
    .map((x) => [toFunctionSelector(x as AbiFunction), (x as AbiFunction).name]),
);

function label(e: ChainEvent): string {
  return LABELS[e.name] ?? e.name;
}

function details(e: ChainEvent, base: string, quote: string, d0: number, d1: number) {
  const a = e.args as Record<string, unknown>;
  const b = (k: string) => (typeof a[k] === "bigint" ? (a[k] as bigint) : 0n);
  switch (e.name) {
    case "SwapPriced":
      return (
        <>
          {a.zeroForOne ? `Sells ${base}` : `Buys ${base}`}, fee {fmtBp(Number(a.fee) / 100)} bp, {REGIME[Number(a.regime)] ?? "?"}; gap{" "}
          {fmtBp(Number(b("gapPips")) / 100)} bp, spread {fmtBp(Number(b("spreadPips")) / 100)} bp
        </>
      );
    case "MakerOrderPlaced":
      return (
        <span className="text-brass-bright">
          {a.isBuy ? "Buy" : "Sell"} {fmtUnits(b("sz"), 8, 4)} at {fmtUnits(b("limitPx"), 8, 6)} ({Number(a.tif) === 1 ? "ALO" : Number(a.tif) === 3 ? "IOC" : `tif ${String(a.tif)}`})
        </span>
      );
    case "MakerOrderCancelled":
      return <>{CANCEL_REASON[Number(a.reason)] ?? `Reason code ${String(a.reason)}`}</>;
    case "Deposited":
      return (
        <>
          {fmtUnits(b("amount0"), d0, 4)} {base} + {fmtUnits(b("amount1"), d1, 2)} {quote} for {fmtUnits(b("shares"), 18, 4)} shares
        </>
      );
    case "Redeemed":
      return (
        <>
          {fmtUnits(b("shares"), 18, 4)} shares: {fmtUnits(b("out0"), d0, 4)} {base} + {fmtUnits(b("out1"), d1, 2)} {quote} now, claim{" "}
          {fmtUnits(b("claim0"), d0, 4)} {base} + {fmtUnits(b("claim1"), d1, 2)} {quote}
        </>
      );
    case "Claimed":
      return (
        <>
          {fmtUnits(b("amount0"), d0, 4)} {base} + {fmtUnits(b("amount1"), d1, 2)} {quote}
        </>
      );
    case "Recentered":
      return <>Ticks {String(a.tickLower)} to {String(a.tickUpper)}</>;
    case "Swept": {
      // The mandate has two tokens: native base (address 0) and the quote ERC-20.
      const isBase = /^0x0{40}$/i.test(String(a.token));
      return (
        <>
          {a.toCore ? "To HyperCore" : "To HyperEVM"}: {fmtUnits(b("amount"), isBase ? d0 : d1, isBase ? 4 : 2)} {isBase ? base : quote}
        </>
      );
    }
    case "Crystallized":
      return <>{fmtUnits(b("feeShares"), 18, 4)} fee shares minted</>;
    case "ParamsProposed":
      return <>Activates at block {fmtInt(Number(a.activatesAt))}</>;
    case "ParamsActivated":
      return <span className="font-mono text-[11px]">{shortHex(String(a.paramsHash), 10, 6)}</span>;
    case "Executed": {
      const sel = String(a.selector ?? "");
      return (
        <span className="text-brass-bright">
          One-time key #{fmtInt(Number(a.leaf))} verified on-chain, then {CURATOR_CALLS[sel] ?? sel}
        </span>
      );
    }
    case "KeysRotated":
      return <>Epoch {fmtInt(Number(a.epoch))}, new root {shortHex(String(a.root), 6, 4)}</>;
    case "DepositsPausedSet":
      return <>{a.paused ? "Deposits paused" : "Deposits resumed"}</>;
    case "ReadFailed":
      return <span className="font-mono text-[11px]">{String(a.precompile)}</span>;
    default:
      return null;
  }
}
