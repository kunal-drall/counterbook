"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { priceDecimals, retryBook, type Level } from "../live/book-store";
import { useBook } from "../live/use-book";

const ROWS = 5; // per side; the narrow layout hides the outermost level with CSS

function fmt(n: number, d: number) {
  return n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}

function useTimeFormat() {
  return useMemo(
    () => new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
    [],
  );
}

/**
 * The book leg's pan: the live HyperCore HYPE/USDC book stacked like weight plates.
 * Asks above the mid, bids below; bar width is the square root of size.
 */
export function BookPan({ live = true, idPrefix }: { live?: boolean; idPrefix: string }) {
  const ref = useRef<HTMLDivElement>(null);
  // A static copy of the scene skips the subscription when the motion layout is active.
  const [enabled, setEnabled] = useState(live);
  useEffect(() => {
    const el = ref.current;
    if (!el || !live) return;
    const inHiddenStatic =
      document.documentElement.classList.contains("cb-motion") && el.closest("[data-static-copy]") !== null;
    if (inHiddenStatic) setEnabled(false);
  }, [live]);

  const book = useBook(enabled);
  const timeFmt = useTimeFormat();

  const asks = book.asks.slice(0, ROWS);
  const bids = book.bids.slice(0, ROWS);
  const has = asks.length > 0 && bids.length > 0;
  const bestBid = bids[0]?.px ?? 0;
  const bestAsk = asks[0]?.px ?? 0;
  const mid = has ? (bestBid + bestAsk) / 2 : 0;
  const spreadBp = has ? ((bestAsk - bestBid) / mid) * 1e4 : 0;
  const d = has ? priceDecimals(mid) : 3;
  const maxSz = Math.max(1e-9, ...asks.map((l) => l.sz), ...bids.map((l) => l.sz));
  const scale = (l: Level | undefined) => (l ? Math.max(0.04, Math.sqrt(l.sz / maxSz)) : 0);

  // Asks render farthest first, so the best ask sits just above the mid.
  const askRows = Array.from({ length: ROWS }, (_, i) => asks[ROWS - 1 - i]);
  const bidRows = Array.from({ length: ROWS }, (_, i) => bids[i]);

  // Only the status word sits in the live region; the ticking time stays out of it.
  const statusText =
    book.status === "connecting"
      ? "Connecting to HyperCore…"
      : book.status === "failed"
        ? "HyperCore read failed."
        : book.status === "stale"
          ? "Stale, last update"
          : "Live";
  const timeText = book.time && (book.status === "live" || book.status === "stale") ? timeFmt.format(book.time) : "";

  return (
    <div ref={ref} className="cb-book" data-status={book.status}>
      <table className="cb-book-table">
        <caption className="cb-sr">
          Live HyperCore HYPE/USDC spot order book, top {ROWS} levels each side. {has ? `Mid ${fmt(mid, d + 1)} USDC.` : statusText}
        </caption>
        <thead className="cb-sr">
          <tr>
            <th scope="col">Side</th>
            <th scope="col">Size (HYPE)</th>
            <th scope="col">Price (USDC)</th>
          </tr>
        </thead>
        <tbody className="cb-book-asks">
          {askRows.map((l, i) => (
            <tr key={`a${i}`} className="cb-row" data-depth={ROWS - 1 - i}>
              <th scope="row" className="cb-sr">
                Ask
              </th>
              <td className="cb-row-bar">
                <span className="cb-bar cb-bar--ask" style={{ transform: `scaleX(${scale(l)})` }} />
                <span className="cb-sr">{l ? fmt(l.sz, 2) : ""}</span>
              </td>
              <td className="cb-row-px num">{l ? fmt(l.px, d) : ""}</td>
            </tr>
          ))}
        </tbody>
        <tbody className="cb-book-mid">
          <tr className="cb-mid">
            <th scope="row" className="cb-mid-label">
              mid
            </th>
            <td className="cb-mid-gap" aria-hidden="true" />
            <td className="cb-mid-px num">{has ? fmt(mid, d + 1) : "–"}</td>
          </tr>
        </tbody>
        <tbody className="cb-book-bids">
          {bidRows.map((l, i) => (
            <tr key={`b${i}`} className="cb-row" data-depth={i}>
              <th scope="row" className="cb-sr">
                Bid
              </th>
              <td className="cb-row-bar">
                <span className="cb-bar cb-bar--bid" style={{ transform: `scaleX(${scale(l)})` }} />
                <span className="cb-sr">{l ? fmt(l.sz, 2) : ""}</span>
              </td>
              <td className="cb-row-px num">{l ? fmt(l.px, d) : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="cb-spread" data-note="priced" id={`${idPrefix}-spread`}>
        <span className="cb-spread-bracket" aria-hidden="true" />
        <span className="cb-spread-label">
          spread <span className="num">{has ? `${fmt(spreadBp, 1)} bp` : "–"}</span>
        </span>
      </div>

      <p className="cb-book-status" data-status={book.status}>
        <span className="cb-book-status-text" role="status">
          {statusText}
          {book.status === "live" ? <span className="cb-book-status-long"> from HyperCore</span> : null}
        </span>
        {timeText ? (
          <>
            {" "}
            <time className="cb-book-time num" dateTime={new Date(book.time ?? 0).toISOString()}>
              {timeText}
            </time>
          </>
        ) : null}
        {book.status === "failed" ? (
          <button type="button" className="cb-retry" onClick={retryBook}>
            Retry
          </button>
        ) : null}
      </p>
    </div>
  );
}
