"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { fmtBpFromFrac, fmtPrice, fmtSize, priceDecimals } from "../lib/format";
import { useNetwork } from "../state/network";
import type { FeedStatus } from "../data/useHyperCore";
import type { BookLevel, BookView } from "../data/types";
import { Pane, cx } from "./ui";

export type VaultOrderMark = {
  side: "B" | "A";
  px: number;
  sz: number;
  cloid?: string;
  /**
   * resting: seen in HyperCore openOrders; dispatched: CoreWriter action sent, not on the book yet;
   * filled: in the CoreAgent's fills; gone: off the book (filled, rejected or cancelled) while the hook
   * still holds its record (it clears it on its next loop).
   */
  status: "resting" | "dispatched" | "filled" | "gone";
};

const ROW_H = 20;

export function LadderPane({
  book,
  status,
  error,
  deployed,
  vaultOrders,
  poolPrice,
  className,
}: {
  book: BookView | null;
  status: FeedStatus;
  error: string | null;
  deployed: boolean;
  vaultOrders: VaultOrderMark[];
  poolPrice: number | null;
  className?: string;
}) {
  const { net } = useNetwork();
  const bodyRef = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState(10);

  // Fit as many levels as the pane can show (fixed-height desktop layout); 10 per side otherwise.
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const h = entry?.contentRect.height ?? 0;
      const fit = Math.floor((h - ROW_H * 3) / ROW_H / 2);
      setRows(Math.max(6, Math.min(20, fit > 0 ? fit : 10)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const view = useMemo(() => {
    if (!book) return null;
    const asks = book.asks.slice(0, rows);
    const bids = book.bids.slice(0, rows);
    const cum = (ls: BookLevel[]) => {
      let t = 0;
      return ls.map((l) => (t += l.sz));
    };
    const askCum = cum(asks);
    const bidCum = cum(bids);
    const max = Math.max(askCum[askCum.length - 1] ?? 0, bidCum[bidCum.length - 1] ?? 0, 1e-12);
    const bestBid = bids[0]?.px ?? null;
    const bestAsk = asks[0]?.px ?? null;
    const mid = bestBid != null && bestAsk != null ? (bestBid + bestAsk) / 2 : null;
    return { asks, bids, askCum, bidCum, max, bestBid, bestAsk, mid };
  }, [book, rows]);

  const dec = priceDecimals(view?.mid ?? view?.bestBid ?? 0);
  const sizeDec = net.mandate.base.szDecimals;

  const source = net.localDevnet
    ? status === "error"
      ? "Simulated HyperCore read failed"
      : "Simulated HyperCore: mainnet book plus simulated orders, polling"
    : status === "live"
      ? "HyperCore WebSocket, per block"
      : status === "polling"
        ? "HyperCore info API, polling"
        : status === "error"
          ? "HyperCore read failed"
          : "Connecting to HyperCore…";

  const onBook = (o: VaultOrderMark) => o.status === "resting" || o.status === "dispatched";
  const markAt = (side: "B" | "A", px: number) => vaultOrders.find((o) => onBook(o) && o.side === side && Math.abs(o.px - px) < 1e-9);
  const offBook = vaultOrders.filter((o) => {
    if (!view) return false;
    if (!onBook(o)) return true;
    const levels = o.side === "B" ? view.bids : view.asks;
    return !levels.some((l) => Math.abs(l.px - o.px) < 1e-9);
  });

  // Where the pool price falls relative to the visible levels.
  const poolSlot = (() => {
    if (poolPrice == null || !view) return null;
    if (view.bestAsk != null && poolPrice >= view.bestAsk) {
      const i = view.asks.findIndex((l) => l.px > poolPrice);
      return { side: "A" as const, before: i === -1 ? view.asks.length : i };
    }
    if (view.bestBid != null && poolPrice <= view.bestBid) {
      const i = view.bids.findIndex((l) => l.px < poolPrice);
      return { side: "B" as const, before: i === -1 ? view.bids.length : i };
    }
    return { side: "mid" as const, before: 0 };
  })();

  return (
    <Pane
      title={
        <>
          Book <span translate="no">{net.mandate.coin}</span>
        </>
      }
      source={source}
      className={className}
      bodyClassName="flex flex-col"
    >
      <div className="type-label grid grid-cols-[1fr_1fr_1fr] border-b border-slate px-3 py-1">
        <span>Price</span>
        <span className="text-right">Size {net.mandate.base.symbol}</span>
        <span className="text-right">Total</span>
      </div>

      <div ref={bodyRef} className="relative min-h-[260px] flex-1 overflow-hidden" aria-live="off">
        {error && !book ? (
          <p className="px-3 py-3 text-[12.5px] text-oxide-bright">HyperCore book read failed: {error}. Retrying.</p>
        ) : !view ? (
          <p className="px-3 py-3 text-[12.5px] text-steel">Reading the book…</p>
        ) : (
          <table className="w-full table-fixed">
            <caption className="sr-only">
              Top {rows} levels each side of the {net.mandate.coin} spot book on HyperCore
            </caption>
            <thead className="sr-only">
              <tr>
                <th scope="col">Price</th>
                <th scope="col">Size</th>
                <th scope="col">Cumulative size</th>
              </tr>
            </thead>
            <tbody className="type-dense num">
              {poolSlot?.side === "A" && poolSlot.before === view.asks.length ? <PoolRow px={poolPrice!} dec={dec} /> : null}
              {/* asks, worst first so the best ask sits on the spread line */}
              {view.asks
                .map((l, i) => ({ l, i }))
                .reverse()
                .flatMap(({ l, i }) => {
                  const rowsOut = [
                    <LevelRow
                      key={`a${l.px}`}
                      side="A"
                      level={l}
                      cum={view.askCum[i] ?? 0}
                      max={view.max}
                      dec={dec}
                      sizeDec={sizeDec}
                      mark={markAt("A", l.px)}
                    />,
                  ];
                  // Descending listing: the pool sits just below the first ask priced above it.
                  if (poolSlot?.side === "A" && poolSlot.before === i) rowsOut.push(<PoolRow key="pool" px={poolPrice!} dec={dec} />);
                  return rowsOut;
                })}
              <tr className="border-y border-slate bg-ink/40">
                <td colSpan={3} className="px-3 py-[3px]">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-fog">
                      {view.mid != null ? fmtPrice(view.mid, dec + 1) : ""}
                      <span className="ml-1.5 text-steel">mid</span>
                    </span>
                    <span className="text-steel">
                      {view.bestAsk != null && view.bestBid != null ? (
                        <>
                          {fmtPrice(view.bestAsk - view.bestBid, dec)}{" "}
                          <span className="text-steel/70">
                            ({fmtBpFromFrac((view.bestAsk - view.bestBid) / (view.mid || 1), 1)} bp)
                          </span>
                        </>
                      ) : null}
                    </span>
                  </div>
                </td>
              </tr>
              {poolSlot?.side === "mid" ? <PoolRow px={poolPrice!} dec={dec} /> : null}
              {view.bids.flatMap((l, i) => {
                const out = [
                  <LevelRow
                    key={`b${l.px}`}
                    side="B"
                    level={l}
                    cum={view.bidCum[i] ?? 0}
                    max={view.max}
                    dec={dec}
                    sizeDec={sizeDec}
                    mark={markAt("B", l.px)}
                  />,
                ];
                if (poolSlot?.side === "B" && poolSlot.before === i) out.unshift(<PoolRow key="pool" px={poolPrice!} dec={dec} />);
                return out;
              })}
              {poolSlot?.side === "B" && poolSlot.before === view.bids.length ? <PoolRow px={poolPrice!} dec={dec} /> : null}
            </tbody>
          </table>
        )}
      </div>

      <div className="border-t border-slate px-3 py-2">
        {!deployed ? (
          <p className="text-[12px] leading-[1.5] text-steel">
            After deployment the vault&rsquo;s maker orders and the v4 pool price are marked here in{" "}
            <span className="text-brass-bright">brass</span>.
          </p>
        ) : vaultOrders.length === 0 ? (
          <p className="text-[12px] leading-[1.5] text-steel">
            No vault order is resting right now. The hook places one when inventory skew passes the soft band.
          </p>
        ) : offBook.length > 0 ? (
          <ul className="flex flex-col gap-1">
            {offBook.map((o) => (
              <li
                key={`${o.side}${o.px}`}
                className={cx(
                  "type-dense num flex justify-between gap-2 rounded-[2px] px-2 py-1",
                  o.status === "resting" ? "border border-brass/60 text-brass-bright" : "transit-outline text-transit",
                )}
              >
                <span>
                  Vault {o.side === "B" ? "bid" : "ask"} {fmtPrice(o.px, dec)}
                </span>
                <span>
                  {o.status === "dispatched"
                    ? "Sent via CoreWriter, not on the book yet"
                    : o.status === "filled"
                      ? "Filled; the hook clears its record on its next loop"
                      : o.status === "gone"
                        ? "Off the book (filled, rejected or cancelled); the hook clears its record on its next loop"
                        : `${fmtSize(o.sz, sizeDec)} ${net.mandate.base.symbol}, deeper than shown`}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[12px] leading-[1.5] text-steel">
            <span className="text-brass-bright">Brass rows</span> are the vault&rsquo;s own orders, placed by the hook through CoreWriter.
          </p>
        )}
      </div>
    </Pane>
  );
}

function LevelRow({
  side,
  level,
  cum,
  max,
  dec,
  sizeDec,
  mark,
}: {
  side: "A" | "B";
  level: BookLevel;
  cum: number;
  max: number;
  dec: number;
  sizeDec: number;
  mark: VaultOrderMark | undefined;
}) {
  const w = `${Math.max(0.5, (cum / max) * 100)}%`;
  return (
    <tr
      className={cx("relative h-5", mark && (mark.status === "resting" ? "outline outline-1 -outline-offset-1 outline-brass" : "transit-outline"))}
    >
      <td className="px-3 py-0">
        <span className={cx("relative z-[1]", side === "A" ? "text-oxide-bright" : "text-patina-bright")}>{fmtPrice(level.px, dec)}</span>
      </td>
      <td className="relative px-3 py-0 text-right text-fog/90">
        <span className="relative z-[1]">
          {mark ? (
            <span className="mr-1.5 rounded-[2px] bg-brass px-1 text-[10.5px] font-semibold text-ink [font-stretch:87.5%]">Vault</span>
          ) : null}
          {fmtSize(level.sz, sizeDec)}
        </span>
      </td>
      <td className="relative px-3 py-0 text-right text-steel">
        {/* cumulative depth, anchored right and spanning the row (3 equal columns) */}
        <span
          aria-hidden="true"
          className={cx("pointer-events-none absolute inset-y-[2px] right-0 z-0", side === "A" ? "bg-oxide/[0.13]" : "bg-patina/[0.15]")}
          style={{ width: `calc(${w} * 3)` }}
        />
        <span className="relative z-[1]">{fmtSize(cum, sizeDec)}</span>
      </td>
    </tr>
  );
}

function PoolRow({ px, dec }: { px: number; dec: number }) {
  return (
    <tr className="h-5">
      <td colSpan={3} className="px-3 py-0">
        <div className="flex items-center gap-2 text-brass-bright">
          <span className="h-px flex-1 bg-brass/70" aria-hidden="true" />
          <span className="text-[11.5px] font-semibold [font-stretch:87.5%]">v4 pool {fmtPrice(px, dec + 1)}</span>
          <span className="h-px w-6 bg-brass/70" aria-hidden="true" />
        </div>
      </td>
    </tr>
  );
}
