"use client";

import { useEffect, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import type { CandleInterval } from "@counterbook/sdk";
import { fmtBp, fmtPrice, priceDecimals } from "../lib/format";
import { useNetwork } from "../state/network";
import { CANDLE_INTERVALS, useCandles } from "../data/useHyperCore";
import type { FeeModel } from "../data/fee";
import type { MarketView } from "../data/types";
import { ExternalLink, Pane, cx } from "./ui";

/* Hex values of the brand tokens (canvas can't read CSS variables). Keep in sync with tokens.css. */
const C = {
  slate: "#222a30",
  steel: "#8b959e",
  paper: "#ecede8",
  brass: "#c29a4e",
  transit: "#9aa8b8",
};

type Series = {
  candles: ISeriesApi<"Candlestick">;
  mid: ISeriesApi<"Line">;
  bandUp: ISeriesApi<"Line">;
  bandDn: ISeriesApi<"Line">;
  pool: ISeriesApi<"Line">;
  spread: ISeriesApi<"Histogram">;
  gap: ISeriesApi<"Line">;
};

/** One per-block observation, kept for the session so interval switches lose nothing. */
type Tick = { t: number; block: number; mid: number; up: number | null; dn: number | null; pool: number | null; spread: number | null; gap: number | null };

type View = "live" | CandleInterval;
const VIEWS: { key: View; label: string; title: string }[] = [
  { key: "live", label: "Live", title: "One point per block since this page opened" },
  ...CANDLE_INTERVALS.map((i) => ({ key: i.key as View, label: i.label, title: `${i.label} candles of HyperCore trades` })),
];
const MAX_TICKS = 7_200;

/**
 * Book vs pool. "Live" plots every block read since the page opened (book mid, fee band, pool,
 * spread). Candle views add real HyperCore trade candles for history; live points are then folded
 * into the same interval (last value per interval) so the time axis stays uniform. There is no
 * historical BBO, so book-mid history starts when the page opened.
 */

/** Live points needed before the live view draws lines instead of a warm-up note. */
const LIVE_MIN_POINTS = 6;

export function ChartPane({
  market,
  fee,
  poolPrice,
  gapBp,
  deployed,
  className,
}: {
  market: MarketView | null;
  fee: FeeModel | null;
  poolPrice: number | null;
  gapBp: number | null;
  deployed: boolean;
  className?: string;
}) {
  const { chainId, net } = useNetwork();
  const [view, setView] = useState<View>("live");
  const candleInterval: CandleInterval = view === "live" ? "1m" : view;
  const intervalSec = view === "live" ? 1 : (CANDLE_INTERVALS.find((i) => i.key === view)?.ms ?? 60_000) / 1000;
  const candles = useCandles(candleInterval, view !== "live");
  const hostRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<Series | null>(null);
  const ticks = useRef<{ chainId: number; list: Tick[] }>({ chainId, list: [] });
  const lastBucket = useRef(0);

  const dec = priceDecimals(market?.mid ?? 0);

  // Create the chart once.
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const fontFamily = getComputedStyle(document.body).fontFamily;
    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: C.steel,
        fontSize: 11,
        fontFamily,
        attributionLogo: false,
        panes: { separatorColor: C.slate, separatorHoverColor: "rgba(139,149,158,0.15)", enableResize: true },
      },
      grid: { vertLines: { color: "rgba(34,42,48,0.55)" }, horzLines: { color: "rgba(34,42,48,0.55)" } },
      rightPriceScale: { borderColor: C.slate },
      timeScale: { borderColor: C.slate, timeVisible: true, secondsVisible: true, rightOffset: 6, barSpacing: 8 },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: C.steel, labelBackgroundColor: C.slate, style: LineStyle.Dotted },
        horzLine: { color: C.steel, labelBackgroundColor: C.slate, style: LineStyle.Dotted },
      },
      localization: { locale: "en-US" },
    });

    const candlesS = chart.addSeries(CandlestickSeries, {
      upColor: "rgba(78,140,118,0.55)",
      downColor: "rgba(194,85,63,0.55)",
      wickUpColor: "rgba(78,140,118,0.75)",
      wickDownColor: "rgba(194,85,63,0.75)",
      borderVisible: false,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    const band = {
      color: C.transit,
      lineWidth: 1 as const,
      lineStyle: LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    };
    const bandUp = chart.addSeries(LineSeries, band);
    const bandDn = chart.addSeries(LineSeries, band);
    const mid = chart.addSeries(LineSeries, {
      color: C.paper,
      lineWidth: 2,
      priceLineVisible: true,
      priceLineColor: C.steel,
      priceLineStyle: LineStyle.Dotted,
      lastValueVisible: true,
      crosshairMarkerRadius: 3,
    });
    const pool = chart.addSeries(LineSeries, { color: C.brass, lineWidth: 2, priceLineVisible: false, lastValueVisible: true });
    const bpFormat = { type: "custom" as const, formatter: (v: number) => `${Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1)} bp`, minMove: 0.01 };
    const spread = chart.addSeries(
      HistogramSeries,
      { color: "rgba(139,149,158,0.42)", priceFormat: bpFormat, priceLineVisible: false, lastValueVisible: true },
      1,
    );
    const gap = chart.addSeries(LineSeries, { color: C.brass, lineWidth: 1, priceFormat: bpFormat, priceLineVisible: false, lastValueVisible: true }, 1);
    // Keep last-value labels off the pane edges (they clipped at the bottom on phones) and give the bp pane room.
    mid.priceScale().applyOptions({ scaleMargins: { top: 0.12, bottom: 0.12 } });
    spread.priceScale().applyOptions({ scaleMargins: { top: 0.22, bottom: 0.22 } });
    chart.panes()[1]?.setStretchFactor(0.34);
    chart.panes()[0]?.setStretchFactor(1);

    chartRef.current = chart;
    seriesRef.current = { candles: candlesS, mid, bandUp, bandDn, pool, spread, gap };
    return () => {
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, []);

  // Network change: per-block history belongs to the old chain.
  useEffect(() => {
    if (ticks.current.chainId !== chainId) ticks.current = { chainId, list: [] };
  }, [chainId]);

  // Rebuild every series when the view, network or price precision changes.
  useEffect(() => {
    const s = seriesRef.current;
    const chart = chartRef.current;
    if (!s || !chart) return;
    const pf = { type: "price" as const, precision: dec + 1, minMove: 1 / 10 ** (dec + 1) };
    for (const k of ["candles", "mid", "bandUp", "bandDn", "pool"] as const) s[k].applyOptions({ priceFormat: pf });
    chart.applyOptions({ timeScale: { secondsVisible: view === "live", barSpacing: view === "live" ? 8 : 7 } });

    const folded = fold(ticks.current.chainId === chainId ? ticks.current.list : [], intervalSec);
    const line = (pick: (t: Tick) => number | null) =>
      folded.flatMap((t) => {
        const v = pick(t);
        return v == null ? [] : [{ time: t.t as UTCTimestamp, value: v }];
      });
    s.mid.setData(line((t) => t.mid));
    s.bandUp.setData(line((t) => t.up));
    s.bandDn.setData(line((t) => t.dn));
    s.pool.setData(line((t) => t.pool));
    s.spread.setData(line((t) => t.spread));
    s.gap.setData(line((t) => t.gap));
    lastBucket.current = folded.length ? folded[folded.length - 1]!.t : 0;
    chart.timeScale().scrollToRealTime();
  }, [view, chainId, intervalSec, dec]);

  // Candle history (candle views only).
  useEffect(() => {
    const s = seriesRef.current;
    if (!s) return;
    if (view === "live" || !candles.data) {
      s.candles.setData([]);
      return;
    }
    s.candles.setData(candles.data.map((c) => ({ time: (c.t / 1000) as UTCTimestamp, open: c.o, high: c.h, low: c.l, close: c.c })));
    chartRef.current?.timeScale().scrollToRealTime();
  }, [candles.data, view]);

  // Each new block: record it, then update the open bucket (or append a new one).
  useEffect(() => {
    const s = seriesRef.current;
    if (!s || !market || market.mid == null || market.chainId !== chainId) return;
    const buf = ticks.current;
    if (buf.chainId !== chainId) return;
    const last = buf.list[buf.list.length - 1];
    // Skip a repeated read of the same block. A lower block number is a devnet reset (the hosted devnet reverts
    // to its seed snapshot between runs); the chart is plotted on wall-clock time, so keep appending.
    if (last && (last.block === market.blockNumber || Math.floor(market.readAt / 1000) < last.t)) return;
    const tick: Tick = {
      t: Math.floor(market.readAt / 1000),
      block: market.blockNumber,
      mid: market.mid,
      up: fee ? market.mid * (1 + fee.buy.feeBp / 10_000) : null,
      dn: fee ? market.mid * (1 - fee.sell.feeBp / 10_000) : null,
      pool: poolPrice,
      spread: market.spreadFrac != null ? market.spreadFrac * 10_000 : null,
      gap: gapBp,
    };
    buf.list.push(tick);
    if (buf.list.length > MAX_TICKS) buf.list.splice(0, buf.list.length - MAX_TICKS);

    const bucket = Math.floor(tick.t / intervalSec) * intervalSec;
    if (bucket < lastBucket.current) return;
    lastBucket.current = bucket;
    const time = bucket as UTCTimestamp;
    s.mid.update({ time, value: tick.mid });
    if (tick.up != null) s.bandUp.update({ time, value: tick.up });
    if (tick.dn != null) s.bandDn.update({ time, value: tick.dn });
    if (tick.spread != null) s.spread.update({ time, value: tick.spread });
    if (tick.pool != null) s.pool.update({ time, value: tick.pool });
    if (tick.gap != null) s.gap.update({ time, value: tick.gap });
  }, [market, fee, poolPrice, gapBp, intervalSec, chainId]);

  // Blocks observed since this page opened (derived from props, so no ref is read during render).
  const [seen, setSeen] = useState<{ chainId: number; block: number; n: number }>({ chainId, block: -1, n: 0 });
  const seenBlock = market && market.chainId === chainId && market.mid != null ? market.blockNumber : null;
  if (seenBlock != null && (seen.chainId !== chainId || seen.block !== seenBlock)) {
    setSeen(seen.chainId !== chainId ? { chainId, block: seenBlock, n: 1 } : { chainId, block: seenBlock, n: seen.n + 1 });
  }

  const summary =
    market?.mid != null
      ? `Book mid ${fmtPrice(market.mid, dec + 1)}${fee ? `, fee band ${fmtBp(fee.sell.feeBp)} bp below and ${fmtBp(fee.buy.feeBp)} bp above` : ""}${poolPrice != null ? `, pool ${fmtPrice(poolPrice, dec + 1)}` : ""}.`
      : "Waiting for the first book read.";

  const isLive = view === "live";
  // The live view has one point per block from page open; until a few blocks have arrived it would draw
  // stray fragments, so it shows a short warm-up note instead (with a shortcut to the real candle history).
  const liveCount = seen.chainId === chainId ? seen.n : 0;
  const warmingUp = isLive && liveCount < LIVE_MIN_POINTS;

  return (
    <Pane
      title={deployed ? "Book vs pool" : "Book mid and fee band"}
      source={
        isLive
          ? `Per block, eth_call${fee?.preview ? "; band is a preview with default parameters" : ""}`
          : `Candles: HyperCore ${net.mandate.coin} trades${fee?.preview ? "; band: preview" : ""}`
      }
      className={className}
      bodyClassName="flex flex-col"
      actions={
        <div role="group" aria-label="Chart range" className="flex items-center">
          {VIEWS.map((v) => (
            <button
              key={v.key}
              type="button"
              aria-pressed={view === v.key}
              title={v.title}
              onClick={() => setView(v.key)}
              className={cx(
                "num h-6 rounded-[2px] px-1.5 text-[11.5px] [font-stretch:87.5%] transition-colors duration-150",
                view === v.key ? "bg-slate font-semibold text-fog" : "font-medium text-steel hover:text-fog",
              )}
            >
              {v.label}
            </button>
          ))}
        </div>
      }
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 pt-2" aria-hidden="true">
        <Key swatch={<span className="h-[2px] w-3 bg-paper" />}>Book mid</Key>
        <Key swatch={<span className="h-0 w-3 border-t border-dashed border-transit" />}>Fee band, mid &plusmn; fee</Key>
        {deployed ? <Key swatch={<span className="h-[2px] w-3 bg-brass" />}>v4 pool</Key> : null}
        {!isLive ? <Key swatch={<span className="h-2 w-1.5 bg-patina/60" />}>Trade candles</Key> : null}
        <Key swatch={<span className="h-2 w-1.5 bg-steel/50" />}>{deployed ? "Spread and gap, bp" : "Spread, bp"}</Key>
      </div>
      <div className="relative flex min-h-[260px] flex-1 flex-col">
        <div ref={hostRef} role="img" aria-label={`Price chart. ${summary}`} className="relative min-h-[260px] flex-1" />
        {warmingUp ? (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-ink/90 px-6 text-center">
            <p className="text-sm text-fog">
              Collecting live points as blocks arrive: <span className="num">{Math.min(liveCount, LIVE_MIN_POINTS)}</span> of {LIVE_MIN_POINTS}.
            </p>
            <p className="type-label max-w-[34ch]">HyperCore keeps no bid and ask history, so the live view starts when this page opens.</p>
            <button
              type="button"
              onClick={() => setView("1m")}
              className="mt-1 rounded-xs border border-slate px-3 py-1 text-sm text-fog hover:border-steel focus-visible:outline focus-visible:outline-2 focus-visible:outline-brass"
            >
              Show 1m trade history
            </button>
          </div>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-slate px-3 py-1.5">
        <p className="type-label">
          {!isLive && candles.isError
            ? "Candle history failed to load; live points continue."
            : !isLive && candles.data && candles.data.length === 0
              ? `No ${net.mandate.coin} trades in this window.`
              : "Book-mid history starts when this page opened; HyperCore keeps no BBO history."}
        </p>
        <p className="type-label">
          Chart by{" "}
          <ExternalLink href="https://www.tradingview.com/" className="text-steel">
            TradingView Lightweight Charts
          </ExternalLink>
        </p>
      </div>
    </Pane>
  );
}

/** Last observation per interval bucket, stamped at the bucket start. */
function fold(list: Tick[], intervalSec: number): Tick[] {
  if (intervalSec <= 1) {
    const out: Tick[] = [];
    for (const t of list) {
      if (out.length && out[out.length - 1]!.t === t.t) out[out.length - 1] = t;
      else out.push(t);
    }
    return out;
  }
  const out: Tick[] = [];
  for (const t of list) {
    const b = Math.floor(t.t / intervalSec) * intervalSec;
    const row = { ...t, t: b };
    if (out.length && out[out.length - 1]!.t === b) out[out.length - 1] = row;
    else out.push(row);
  }
  return out;
}

function Key({ swatch, children }: { swatch: React.ReactNode; children: React.ReactNode }) {
  return (
    <span className="type-label flex items-center gap-1.5">
      <span className="flex h-3 w-3 items-center justify-center">{swatch}</span>
      {children}
    </span>
  );
}
