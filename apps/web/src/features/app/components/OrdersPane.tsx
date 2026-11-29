"use client";

import { cloidToHex, type FrontendOpenOrder, type UserFill } from "@counterbook/sdk";
import { fmtDateTime, fmtInt, fmtNum, fmtPrice, priceDecimals, shortHex } from "../lib/format";
import { coreAddressUrl, coreTxUrl, explorerTxUrl } from "../lib/links";
import { NETWORK_LABEL } from "../state/chain";
import { useNetwork } from "../state/network";
import { liveOrderStatus } from "../data/orders";
import type { ChainEvent } from "../data/useEvents";
import type { VaultJSON } from "../data/types";
import { ExternalLink, Note, cx } from "./ui";

/** When this page opened; fills after it flash once as they arrive. */
const OPENED_AT = typeof window === "undefined" ? 0 : Date.now();

type Placed = { cloid: string; txHash: string; blockNumber: number; isBuy: boolean; limitPx: bigint; sz: bigint; tif: number };

/** MakerOrderPlaced events keyed by 16-byte hex cloid (lowercase), to join with HyperCore orders. */
export function placedByCloid(events: ChainEvent[]): Map<string, Placed> {
  const m = new Map<string, Placed>();
  for (const e of events) {
    if (e.name !== "MakerOrderPlaced") continue;
    const a = e.args as { cloid?: bigint; isBuy?: boolean; limitPx?: bigint; sz?: bigint; tif?: number };
    if (a.cloid == null) continue;
    const hex = cloidToHex(a.cloid).toLowerCase();
    m.set(hex, {
      cloid: hex,
      txHash: e.txHash,
      blockNumber: e.blockNumber,
      isBuy: !!a.isBuy,
      limitPx: a.limitPx ?? 0n,
      sz: a.sz ?? 0n,
      tif: Number(a.tif ?? 0),
    });
  }
  return m;
}

export function OrdersPane({
  vault,
  orders,
  fills,
  ordersError,
  events,
  mid,
  blockNumber,
}: {
  vault: VaultJSON | null;
  orders: FrontendOpenOrder[] | undefined;
  fills: UserFill[] | undefined;
  ordersError: string | null;
  events: ChainEvent[];
  mid: number | null;
  blockNumber: number | null;
}) {
  const { net, chainId } = useNetwork();
  const dep = net.deployment;
  const dec = priceDecimals(mid ?? 0);

  if (!dep) {
    return (
      <div className="flex flex-col gap-3 p-3">
        <Note tone="transit" title={`No CoreAgent on ${NETWORK_LABEL[chainId].long} yet`}>
          After deployment this tab lists the CoreAgent&rsquo;s open orders and fills on HyperCore, read from the info API every few
          seconds. Each order is joined by its client order id (cloid) to the <code className="font-mono text-[11px] text-fog">MakerOrderPlaced</code>{" "}
          event the hook emitted when it sent the order through CoreWriter: a Uniswap hook&rsquo;s order, resting on Hyperliquid&rsquo;s book.
        </Note>
      </div>
    );
  }

  const placed = placedByCloid(events);
  const live = vault?.liveOrder ?? null;
  const liveHex = live ? cloidToHex(BigInt(live.cloid)).toLowerCase() : null;
  const liveOnBook = !!liveHex && !!orders?.some((o) => o.cloid?.toLowerCase() === liveHex);
  const liveStatus = live && liveHex && !liveOnBook ? liveOrderStatus(liveHex, Number(live.placedBlock), blockNumber, fills) : null;
  const coreUrl = coreAddressUrl(net, dep.coreAgent);

  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 border-b border-slate px-3 py-2">
        <span className="type-label">CoreAgent</span>
        {coreUrl ? (
          <ExternalLink href={coreUrl} className="font-mono text-[12px] text-fog" title="Open the CoreAgent's HyperCore account">
            {shortHex(dep.coreAgent, 8, 6)}
          </ExternalLink>
        ) : (
          <span className="font-mono text-[12px] text-fog" translate="no">
            {shortHex(dep.coreAgent, 8, 6)}
          </span>
        )}
        <span className="type-label">
          HyperCore account{" "}
          {vault?.coreAccountActive == null ? "" : vault.coreAccountActive ? <span className="text-patina-bright">active</span> : <span className="text-brass-bright">not active</span>}
        </span>
        {ordersError ? <span className="text-[12px] text-oxide-bright">HyperCore read failed: {ordersError}</span> : null}
      </div>

      <h3 className="type-title px-3 pb-1 pt-2.5">Resting on HyperCore{net.localDevnet ? " (simulated)" : ""}</h3>
      {live && vault?.cancelSentBlock ? (
        <div className="transit-outline mx-3 mb-2 rounded-[2px] px-2.5 py-1.5 text-[12px] text-transit">
          The hook sent a cancel for its order (cloid <span className="font-mono text-[11px]">{shortHex(liveHex, 8, 6)}</span>) at block{" "}
          {fmtInt(Number(vault.cancelSentBlock))}. It keeps the record until HyperCore shows the order gone, and sends the cancel again if
          the order still rests after the cooldown.
        </div>
      ) : null}
      {live && liveStatus && !vault?.cancelSentBlock ? (
        <div className="transit-outline mx-3 mb-2 rounded-[2px] px-2.5 py-1.5 text-[12px] text-transit">
          The hook sent a {live.isBuy ? "buy" : "sell"} order at block {fmtInt(Number(live.placedBlock))} (cloid{" "}
          <span className="font-mono text-[11px]">{shortHex(liveHex, 8, 6)}</span>).{" "}
          {liveStatus === "filled"
            ? "It filled (see Fills below). The hook infers that from balances and clears its record on its next loop."
            : liveStatus === "gone"
              ? "It is no longer on the book: filled, rejected or cancelled. The hook clears its record on its next loop."
              : "HyperCore runs CoreWriter actions a few seconds after the EVM block, so it is not on the book yet."}
        </div>
      ) : null}
      <div className="pane-scroll">
        <table className="w-full min-w-[640px]">
          <thead>
            <tr className="type-label text-left">
              <th scope="col" className="px-3 py-1 font-medium">Side</th>
              <th scope="col" className="px-2 py-1 text-right font-medium">Price</th>
              <th scope="col" className="px-2 py-1 text-right font-medium">Size</th>
              <th scope="col" className="px-2 py-1 font-medium">Type</th>
              <th scope="col" className="px-2 py-1 font-medium">Cloid</th>
              <th scope="col" className="px-3 py-1 font-medium">Placed by</th>
            </tr>
          </thead>
          <tbody className="type-dense num">
            {orders == null ? (
              <tr>
                <td colSpan={6} className="px-3 py-2 text-steel">Reading HyperCore openOrders…</td>
              </tr>
            ) : orders.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-3 py-2 text-steel">No resting orders. The hook places one when skew passes the soft band.</td>
              </tr>
            ) : (
              orders.map((o) => {
                const p = o.cloid ? placed.get(o.cloid.toLowerCase()) : undefined;
                const txUrl = p ? explorerTxUrl(net, p.txHash) : null;
                return (
                  <tr key={o.oid} className="outline outline-1 -outline-offset-1 outline-brass/50">
                    <td className={cx("px-3 py-1", o.side === "B" ? "text-patina-bright" : "text-oxide-bright")}>{o.side === "B" ? "Buy" : "Sell"}</td>
                    <td className="px-2 py-1 text-right text-fog">{fmtPrice(Number(o.limitPx), dec)}</td>
                    <td className="px-2 py-1 text-right text-fog">
                      {o.sz}
                      {o.origSz && o.origSz !== o.sz ? <span className="text-steel"> of {o.origSz}</span> : null}
                    </td>
                    <td className="px-2 py-1 text-steel">{o.tif ?? o.orderType}</td>
                    <td className="px-2 py-1 font-mono text-[11px] text-fog/90">{o.cloid ? shortHex(o.cloid, 8, 6) : "none"}</td>
                    <td className="px-3 py-1">
                      {p ? (
                        <span className="text-brass-bright">
                          MakerOrderPlaced, block {fmtInt(p.blockNumber)}
                          {txUrl ? (
                            <>
                              {" "}
                              <ExternalLink href={txUrl} className="font-mono text-[11px] text-fog">
                                {shortHex(p.txHash, 6, 4)}
                              </ExternalLink>
                            </>
                          ) : (
                            <span className="ml-1 font-mono text-[11px] text-fog">{shortHex(p.txHash, 6, 4)}</span>
                          )}
                        </span>
                      ) : (
                        <span className="text-steel">No matching event in the scanned blocks</span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <h3 className="type-title px-3 pb-1 pt-3">Fills{net.localDevnet ? " (simulated)" : ""}</h3>
      <div className="pane-scroll">
        <table className="w-full min-w-[640px]">
          <thead>
            <tr className="type-label text-left">
              <th scope="col" className="px-3 py-1 font-medium">Time</th>
              <th scope="col" className="px-2 py-1 font-medium">Side</th>
              <th scope="col" className="px-2 py-1 text-right font-medium">Price</th>
              <th scope="col" className="px-2 py-1 text-right font-medium">Size</th>
              <th scope="col" className="px-2 py-1 text-right font-medium">Fee</th>
              <th scope="col" className="px-2 py-1 font-medium">Role</th>
              <th scope="col" className="px-3 py-1 font-medium">{net.localDevnet ? "Simulated fill" : "HyperCore tx"}</th>
            </tr>
          </thead>
          <tbody className="type-dense num">
            {fills == null ? (
              <tr>
                <td colSpan={7} className="px-3 py-2 text-steel">Reading HyperCore userFills…</td>
              </tr>
            ) : fills.filter((f) => f.coin === net.mandate.coin).length === 0 ? (
              <tr>
                <td colSpan={7} className="px-3 py-2 text-steel">No fills yet for {net.mandate.coin}.</td>
              </tr>
            ) : (
              fills
                .filter((f) => f.coin === net.mandate.coin)
                .slice(0, 50)
                .map((f) => (
                  <tr key={`${f.tid}`} className={cx(OPENED_AT > 0 && f.time > OPENED_AT && "row-flash")}>
                    <td className="px-3 py-1 text-steel">{fmtDateTime(f.time)}</td>
                    <td className={cx("px-2 py-1", f.side === "B" ? "text-patina-bright" : "text-oxide-bright")}>{f.side === "B" ? "Buy" : "Sell"}</td>
                    <td className="px-2 py-1 text-right text-fog">{fmtPrice(Number(f.px), dec)}</td>
                    <td className="px-2 py-1 text-right text-fog">{f.sz}</td>
                    <td className="px-2 py-1 text-right text-steel">
                      {fmtNum(Number(f.fee), 4)} {f.feeToken}
                    </td>
                    <td className="px-2 py-1 text-steel">{f.crossed ? "Taker" : "Maker"}</td>
                    <td className="px-3 py-1">
                      <FillRef url={coreTxUrl(net, f.hash)} hash={f.hash} />
                    </td>
                  </tr>
                ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function FillRef({ url, hash }: { url: string | null; hash: string }) {
  if (url) {
    return (
      <ExternalLink href={url} className="font-mono text-[11px] text-fog">
        {shortHex(hash, 6, 4)}
      </ExternalLink>
    );
  }
  // Local devnet: a simulator fill id, shown as is.
  return (
    <span className="font-mono text-[11px] text-fog" translate="no">
      {hash.startsWith("0x") ? shortHex(hash, 6, 4) : hash}
    </span>
  );
}
