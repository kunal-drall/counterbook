"use client";

import { fmtBpFromFrac, fmtInt, fmtPrice, priceDecimals, shortHex } from "../lib/format";
import { useNetwork } from "../state/network";
import { DEVNET_HOSTED } from "../state/chain";
import type { SnapshotState } from "../data/useSnapshot";
import type { ReferenceMid } from "../data/useHyperCore";
import { Note, Tick, cx } from "./ui";

/**
 * The hero: the HyperCore book exactly as the hook reads it, by eth_call to the same precompiles,
 * with the block it was read at.
 */
export function MarketStrip({ snap, reference }: { snap: SnapshotState; reference: ReferenceMid | null }) {
  const { net, isTestnet } = useNetwork();
  const m = snap.market;
  const dec = priceDecimals(m?.mid ?? m?.bid ?? 0);
  const spreadBp = m?.spreadFrac != null ? m.spreadFrac * 10_000 : null;
  const thin = spreadBp != null && spreadBp > 100;

  return (
    <section aria-label="HyperCore market, read in-block" className="border-b border-slate">
      <div className="grid grid-cols-3 gap-x-3 gap-y-2 px-3 py-2.5 sm:px-4 md:flex md:flex-wrap md:items-end md:gap-x-6 2xl:flex-nowrap">
        <div className="col-span-3 flex min-w-0 items-end justify-between gap-4 md:col-span-1 md:block md:shrink-0">
          <div className="min-w-0">
            <span className="type-label block whitespace-nowrap">
              Book mid{" "}
              <span translate="no">
                {net.mandate.base.symbol}/{net.mandate.quote.symbol} {net.mandate.coin}
              </span>
            </span>
            <span className="type-fig-xl block min-w-[7ch] text-paper" aria-live="off">
              {m?.mid != null ? (
                <Tick value={m.mid}>{fmtPrice(m.mid, dec + 1)}</Tick>
              ) : (
                <span className="text-steel/60">{snap.isPending ? "Reading…" : "No read"}</span>
              )}
            </span>
          </div>
          <div className="flex shrink-0 gap-4 md:hidden">
            <Cell label="Bid" className="text-right">
              <span className="text-patina-bright">{m?.bid != null ? fmtPrice(m.bid, dec) : ""}</span>
            </Cell>
            <Cell label="Ask" className="text-right">
              <span className="text-oxide-bright">{m?.ask != null ? fmtPrice(m.ask, dec) : ""}</span>
            </Cell>
          </div>
        </div>

        <Cell label="Bid" className="hidden md:flex" width="w-[9ch]">
          <Tick value={m?.bid} className="text-patina-bright">
            {m?.bid != null ? fmtPrice(m.bid, dec) : ""}
          </Tick>
        </Cell>
        <Cell label="Ask" className="hidden md:flex" width="w-[9ch]">
          <Tick value={m?.ask} className="text-oxide-bright">
            {m?.ask != null ? fmtPrice(m.ask, dec) : ""}
          </Tick>
        </Cell>
        <Cell label="Spread" width="w-[10ch]">
          {spreadBp != null ? (
            <>
              {fmtBpFromFrac(m?.spreadFrac, spreadBp >= 100 ? 0 : 2)}
              <span className="ml-1 text-steel">bp</span>
            </>
          ) : (
            ""
          )}
        </Cell>
        <Cell label="Perp oracle" width="w-[9ch]">
          {m?.oracle != null ? fmtPrice(m.oracle, Math.min(6 - net.mandate.base.szDecimals, dec + 1)) : ""}
        </Cell>
        <Cell label={<><span className="sm:hidden">Basis</span><span className="max-sm:hidden">Basis to oracle</span></>} width="w-[10ch]">
          {m?.basisFrac != null ? (
            <>
              {fmtBpFromFrac(m.basisFrac, m.basisFrac * 10_000 >= 100 ? 0 : 2)}
              <span className="ml-1 text-steel">bp</span>
            </>
          ) : (
            ""
          )}
        </Cell>
        <Cell label="Spot price" width="w-[9ch]" className="hidden sm:flex">
          {m?.spotPx != null ? fmtPrice(m.spotPx, dec) : ""}
        </Cell>
        <Cell label="Block" width="w-[11ch]" className="sm:hidden">
          {m && m.blockNumber > 0 ? fmtInt(m.blockNumber) : ""}
        </Cell>

        {isTestnet ? (
          <Cell
            label={
              <>
                Mainnet mid <span translate="no">{reference?.coin ?? "@107"}</span>, reference
              </>
            }
            width="w-[9ch]"
            className="col-span-2 md:col-span-1 md:border-l md:border-slate md:pl-6"
          >
            <span className="text-steel">
              {reference ? fmtPrice(reference.mid, priceDecimals(reference.mid) + 1) : reference === null ? "" : ""}
            </span>
          </Cell>
        ) : null}

        <div className="col-span-3 min-w-0 md:ml-auto md:max-w-[340px] md:text-right">
          <Provenance snap={snap} />
        </div>
      </div>

      {snap.error && !snap.data ? (
        <div className="px-3 pb-2.5 sm:px-4">
          <Note tone="error" title="HyperEVM read failed">
            {snap.error.message}. Retrying every second.
          </Note>
        </div>
      ) : snap.isStale ? (
        <p role="status" className="px-3 pb-2 text-[12px] text-brass-bright sm:px-4">
          Showing block {m ? fmtInt(m.blockNumber) : ""}; the latest read failed ({snap.error?.message}). Retrying.
        </p>
      ) : m?.error ? (
        <p role="status" className="px-3 pb-2 text-[12px] text-oxide-bright sm:px-4">
          Precompile read failed: {m.error}
        </p>
      ) : thin && isTestnet ? (
        <p className="px-3 pb-2 text-[12px] text-steel sm:px-4">
          The testnet {net.mandate.base.symbol} book is thin; this spread is what the precompile returns right now.
        </p>
      ) : null}
    </section>
  );
}

function Cell({
  label,
  children,
  className,
  width,
}: {
  label: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  width?: string;
}) {
  return (
    <div className={cx("flex min-w-0 flex-col", className)}>
      <span className="type-label whitespace-nowrap">{label}</span>
      <span className={cx("num whitespace-nowrap text-[14px] font-medium text-fog [font-stretch:100%]", width)}>{children}</span>
    </div>
  );
}

function Provenance({ snap }: { snap: SnapshotState }) {
  const { net } = useNetwork();
  const m = snap.market;
  if (!m) return null;
  const addrs = m.calls.map((c) => shortHex(c.address, 2, 3));
  return (
    <p className="type-label leading-[1.45]">
      {net.localDevnet ? <span className="text-brass-bright">{DEVNET_HOSTED ? "Hosted" : "Local"} devnet mocks, mirrored from mainnet every second. </span> : null}
      <span className="hidden lg:inline">
        eth_call to{" "}
        {addrs.map((a, i) => (
          <span key={a}>
            <span className="font-mono text-[11px] text-fog/80" translate="no">
              {a}
            </span>
            {i < addrs.length - 1 ? ", " : " "}
          </span>
        ))}
        at block <span className="num text-fog/80">{fmtInt(m.blockNumber)}</span>,{" "}
      </span>
      <span className="num">{m.latencyMs} ms</span> via {snap.path === "server" ? "server cache" : "your browser"}
    </p>
  );
}
