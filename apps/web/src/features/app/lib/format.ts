/**
 * Display formatting. Everything goes through Intl so locales group digits correctly;
 * figures are rendered with tabular numerals (`.num`) and fixed decimals per column.
 */

const cache = new Map<string, Intl.NumberFormat>();

function nf(min: number, max: number, extra?: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${min}:${max}:${JSON.stringify(extra ?? {})}`;
  let f = cache.get(key);
  if (!f) {
    f = new Intl.NumberFormat("en-US", { minimumFractionDigits: min, maximumFractionDigits: max, ...extra });
    cache.set(key, f);
  }
  return f;
}

/** HyperCore prices carry at most 5 significant figures. Decimals that fit that rule for a magnitude. */
export function priceDecimals(ref: number, maxDecimals = 6): number {
  if (!Number.isFinite(ref) || ref <= 0) return 2;
  const intDigits = Math.max(1, Math.floor(Math.log10(ref)) + 1);
  return Math.min(maxDecimals, Math.max(0, 5 - intDigits));
}

export function fmtPrice(v: number | null | undefined, decimals: number): string {
  if (v == null || !Number.isFinite(v)) return "";
  return nf(decimals, decimals).format(v);
}

export function fmtNum(v: number | null | undefined, decimals = 2): string {
  if (v == null || !Number.isFinite(v)) return "";
  return nf(decimals, decimals).format(v);
}

/** Compact for large sizes in the ladder (e.g. 10,009 -> 10.0k). */
export function fmtSize(v: number, decimals = 2): string {
  if (!Number.isFinite(v)) return "";
  if (Math.abs(v) >= 100_000) return nf(1, 1, { notation: "compact" }).format(v);
  if (Math.abs(v) >= 10_000) return nf(0, 0).format(v);
  return nf(decimals, decimals).format(v);
}

export function fmtUsd(v: number | null | undefined, decimals = 2): string {
  if (v == null || !Number.isFinite(v)) return "";
  return nf(decimals, decimals).format(v);
}

/** Basis points from a fraction (0.0001 = 1 bp). */
export function fmtBpFromFrac(frac: number | null | undefined, decimals = 2): string {
  if (frac == null || !Number.isFinite(frac)) return "";
  return nf(decimals, decimals).format(frac * 10_000);
}

/** Pips (1e-6) to basis points. 500 pips = 5 bp. */
export function pipsToBp(pips: number | bigint): number {
  return Number(pips) / 100;
}

export function fmtBp(bp: number | null | undefined, decimals = 2): string {
  if (bp == null || !Number.isFinite(bp)) return "";
  return nf(decimals, decimals).format(bp);
}

export function fmtSignedBp(bp: number | null | undefined, decimals = 2): string {
  if (bp == null || !Number.isFinite(bp)) return "";
  const s = nf(decimals, decimals).format(Math.abs(bp));
  if (bp > 0) return `+${s}`;
  if (bp < 0) return `−${s}`;
  return s;
}

export function fmtPct(frac: number | null | undefined, decimals = 1): string {
  if (frac == null || !Number.isFinite(frac)) return "";
  return `${nf(decimals, decimals).format(frac * 100)}%`;
}

export function fmtSignedPct(frac: number | null | undefined, decimals = 1): string {
  if (frac == null || !Number.isFinite(frac)) return "";
  const s = nf(decimals, decimals).format(Math.abs(frac * 100));
  // No sign on a value that rounds to zero ("−0.00%" reads as a loss).
  if (Number(s.replace(/,/g, "")) === 0) return `${s}%`;
  if (frac > 0) return `+${s}%`;
  if (frac < 0) return `−${s}%`;
  return `${s}%`;
}

export function fmtInt(v: number | bigint | null | undefined): string {
  if (v == null) return "";
  return nf(0, 0).format(typeof v === "bigint" ? Number(v) : v);
}

/** Token amount from base units, truncated (never rounded up) for balances and max buttons. */
export function unitsToNumber(v: bigint, decimals: number): number {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const base = 10n ** BigInt(decimals);
  const whole = a / base;
  const frac = a % base;
  const n = Number(whole) + Number(frac) / Number(base);
  return neg ? -n : n;
}

export function fmtUnits(v: bigint | null | undefined, decimals: number, shown = 4): string {
  if (v == null) return "";
  const n = unitsToNumber(v, decimals);
  const f = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: Math.min(2, shown),
    maximumFractionDigits: shown,
    roundingMode: "trunc",
  } as Intl.NumberFormatOptions);
  return f.format(n);
}

export function shortHex(h: string | null | undefined, head = 6, tail = 4): string {
  if (!h) return "";
  if (h.length <= head + tail + 2) return h;
  return `${h.slice(0, head)}…${h.slice(-tail)}`;
}

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const dateTimeFmt = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function fmtTime(ms: number): string {
  return timeFmt.format(new Date(ms));
}

export function fmtDateTime(ms: number): string {
  return dateTimeFmt.format(new Date(ms));
}

/** Approximate wall-clock duration for a block count (HyperEVM small blocks are ~1 s). */
export function fmtBlocksAsDuration(blocks: number, secondsPerBlock = 1): string {
  const s = Math.max(0, Math.round(blocks * secondsPerBlock));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h} h ${m} min`;
  if (m > 0) return `${m} min ${sec} s`;
  return `${sec} s`;
}

/** Parse a user-typed decimal into base units. Returns null for invalid input. */
export function parseAmount(input: string, decimals: number): bigint | null {
  const s = input.trim().replace(/,/g, "");
  if (s === "") return null;
  if (!/^\d*\.?\d*$/.test(s) || s === ".") return null;
  const [w = "0", f = ""] = s.split(".");
  if (f.length > decimals) return null;
  const whole = BigInt(w === "" ? "0" : w);
  const frac = BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
  return whole * 10n ** BigInt(decimals) + frac;
}
