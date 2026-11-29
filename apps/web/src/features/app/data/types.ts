/**
 * JSON-safe snapshot shapes. The server route and the browser's direct path both produce
 * `SnapshotJSON`; bigints travel as decimal strings and are decoded in `decode.ts`.
 */

export type Hex = `0x${string}`;

export type PrecompileCallJSON = {
  /** Plain-words name, e.g. "BBO". */
  label: string;
  address: Hex;
  input: Hex;
  output: Hex | null;
  ok: boolean;
  /** Decoded value(s) as strings, e.g. ["62536000", "62550000"]. */
  decoded: string[];
  error?: string;
};

export type MarketJSON = {
  chainId: number;
  blockNumber: string;
  /** Server or browser wall clock when the read returned (ms). */
  readAt: number;
  /** Round trip of the eth_call batch, measured where it ran (ms). */
  latencyMs: number;
  /** Raw precompile units: spot px scaled 10^(8 - szDecimals), perp oracle 10^(6 - szDecimals). */
  bid: string | null;
  ask: string | null;
  oraclePx: string | null;
  spotPx: string | null;
  calls: PrecompileCallJSON[];
  error: string | null;
};

export type ParamsJSON = Record<string, string>;

export type VaultJSON = {
  address: Hex;
  hook: Hex;
  coreAgent: Hex;
  nav: Record<string, string | boolean>;
  quoteBuy: { fee: string; regime: number; gapPips: string; spreadPips: string; skewPips: string } | null;
  quoteSell: { fee: string; regime: number; gapPips: string; spreadPips: string; skewPips: string } | null;
  liveOrder: { cloid: string; isBuy: boolean; limitPx: string; sz: string; tif: number; placedBlock: string } | null;
  lastDispatchBlock: string | null;
  params: ParamsJSON | null;
  bounds: ParamsJSON | null;
  pending: { params: ParamsJSON; activatesAt: string; exists: boolean } | null;
  pricePerShare: string | null;
  hodlBasket: { base: string; quote: string } | null;
  depositsPaused: boolean | null;
  inTransit: boolean | null;
  totalSupply: string | null;
  position: { tickLower: number; tickUpper: number; liquidity: string } | null;
  slot0: { sqrtPriceX96: string; tick: number; lpFee: number } | null;
  coreAccountActive: boolean | null;
  curator: Hex | null;
  /** Block the hook last sent a cancel for its live order (null: none, or a hook without this getter). */
  cancelSentBlock: string | null;
  /** Raw BBO and perp-oracle precompile words read in the same eth_call as the views above (null if a read failed). */
  market: { bid: string; ask: string; oraclePx: string } | null;
  /** Reads that reverted, by name, so the UI can say which one failed. */
  failed: string[];
};

export type SnapshotJSON = {
  chainId: number;
  source: "server" | "browser";
  market: MarketJSON;
  vault: VaultJSON | null;
  vaultError: string | null;
};

/* ------------------------------------------------------------------ decoded views */

export type MarketView = {
  chainId: number;
  blockNumber: number;
  readAt: number;
  latencyMs: number;
  bid: number | null;
  ask: number | null;
  mid: number | null;
  spreadFrac: number | null;
  oracle: number | null;
  spotPx: number | null;
  /** |mid - oracle| / mid */
  basisFrac: number | null;
  raw: { bid: bigint | null; ask: bigint | null; oraclePx: bigint | null; spotPx: bigint | null };
  calls: PrecompileCallJSON[];
  error: string | null;
};

export type BookLevel = { px: number; sz: number; n: number };
export type BookView = { coin: string; time: number; bids: BookLevel[]; asks: BookLevel[] };

export type Candle = { t: number; o: number; h: number; l: number; c: number; v: number };

export type FeeTermsBp = { base: number; gap: number; spread: number; inventory: number };

export type FeeQuoteView = {
  feeBp: number;
  regime: "Calm" | "Rebalancing" | "Dislocated" | "Fallback";
  terms: FeeTermsBp | null;
  rawBp: number | null;
  /** Which bound clamped the sum, if any. */
  clamp: "min" | "max" | "dislocated" | "fallback" | null;
};

export type FeePanelView = {
  /** true: computeFee with default parameters on the live book; false: hook.quoteFee on-chain. */
  preview: boolean;
  blockNumber: number | null;
  sell: FeeQuoteView;
  buy: FeeQuoteView;
  guards: {
    spreadBp: number | null;
    spreadCapBp: number;
    basisBp: number | null;
    basisCapBp: number;
    gapBp: number | null;
    gapCapBp: number;
    skewPct: number | null;
    softBandPct: number;
  };
};
