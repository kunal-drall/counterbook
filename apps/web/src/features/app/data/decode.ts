import type { MarketJSON, MarketView } from "./types";

const big = (v: string | null): bigint | null => (v == null ? null : BigInt(v));

/** Raw spot price (scaled 10^(8 - szDecimals)) to a JS number for display. */
export function spotRawToNumber(v: bigint | null, szDecimals: number): number | null {
  if (v == null || v === 0n) return null;
  return Number(v) / 10 ** (8 - szDecimals);
}

/** Raw perp price (scaled 10^(6 - szDecimals)) to a JS number for display. */
export function perpRawToNumber(v: bigint | null, szDecimals: number): number | null {
  if (v == null || v === 0n) return null;
  return Number(v) / 10 ** (6 - szDecimals);
}

export function decodeMarket(m: MarketJSON, szDecimals: number): MarketView {
  const raw = { bid: big(m.bid), ask: big(m.ask), oraclePx: big(m.oraclePx), spotPx: big(m.spotPx) };
  const bid = spotRawToNumber(raw.bid, szDecimals);
  const ask = spotRawToNumber(raw.ask, szDecimals);
  // Same reference the hook uses: floor((bid + ask) / 2) in raw units.
  const mid = raw.bid && raw.ask ? spotRawToNumber((raw.bid + raw.ask) / 2n, szDecimals) : null;
  const oracle = perpRawToNumber(raw.oraclePx, szDecimals);
  const spotPx = spotRawToNumber(raw.spotPx, szDecimals);
  return {
    chainId: m.chainId,
    blockNumber: Number(m.blockNumber),
    readAt: m.readAt,
    latencyMs: m.latencyMs,
    bid,
    ask,
    mid,
    spreadFrac: bid != null && ask != null && mid ? (ask - bid) / mid : null,
    oracle,
    spotPx,
    basisFrac: mid != null && oracle != null && mid ? Math.abs(mid - oracle) / mid : null,
    raw,
    calls: m.calls,
    error: m.error,
  };
}

/** X18 fixed point to a JS number (display only). */
export function x18ToNumber(v: string | bigint | null | undefined): number | null {
  if (v == null) return null;
  const b = typeof v === "bigint" ? v : BigInt(v);
  const whole = b / 10n ** 18n;
  const frac = b % 10n ** 18n;
  return Number(whole) + Number(frac) / 1e18;
}

export function unitsToFloat(v: string | bigint | null | undefined, decimals: number): number | null {
  if (v == null) return null;
  const b = typeof v === "bigint" ? v : BigInt(v);
  const base = 10n ** BigInt(decimals);
  const neg = b < 0n;
  const a = neg ? -b : b;
  const n = Number(a / base) + Number(a % base) / Number(base);
  return neg ? -n : n;
}
