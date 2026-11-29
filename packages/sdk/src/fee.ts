/**
 * Bit-exact BigInt port of contracts/src/libraries/FeeMath.sol (`quote`, `skewPips`, `value0X18`,
 * `value1X18`). Every step below mirrors the Solidity line for line.
 *
 * All arithmetic is integer. Unsigned divisions floor; signed divisions truncate toward zero in
 * both Solidity (int256) and BigInt, so the two agree term by term. Units: "pips" = 1e-6;
 * alpha/beta/gamma are 1e6-scaled multipliers; skew and bands are 1e6-scaled fractions; prices
 * are 1e18-scaled ("X18").
 */
import { MANDATE_HYPE_USDC } from './mandate';
import { perpPxToX18, spotPxToX18, sqrtPriceX96ToPriceX18 } from './units';

export const REGIME = { CALM: 0, REBALANCING: 1, DISLOCATED: 2, FALLBACK: 3 } as const;
export type Regime = (typeof REGIME)[keyof typeof REGIME];
export const REGIME_NAMES = ['CALM', 'REBALANCING', 'DISLOCATED', 'FALLBACK'] as const;
export type RegimeName = (typeof REGIME_NAMES)[number];

type IntLike = bigint | number;

/**
 * Fee parameters. Field names and units match `Params` in contracts/src/interfaces/CounterbookTypes.sol,
 * plus `fallbackFee` (from `Bounds`, also `hook.fallbackFee()`). Numbers or bigints are accepted, so
 * `vault.params()` / `hook.hookParams()` decoded by viem (uint16/24/32 -> number) can be passed directly;
 * see `feeParamsFromChain`.
 */
export interface FeeParams {
  baseFee: IntLike; // pips
  minFee: IntLike; // pips
  maxFee: IntLike; // pips
  alpha: IntLike; // mult (1e6 = 1.0) on toxic gap
  beta: IntLike; // mult on half-spread
  gamma: IntLike; // mult on skew
  basisCap: IntLike; // pips
  spreadCap: IntLike; // pips
  gapCap: IntLike; // pips
  softBand: IntLike; // frac (1e6 = 100%)
  fallbackFee: IntLike; // pips
  // Strategy parameters carried for completeness; computeFee does not read them.
  targetWeight?: IntLike;
  rangeHalfWidth?: IntLike;
  hardBand?: IntLike;
  coreFloatTarget?: IntLike;
  maxOrderFraction?: IntLike;
  offsetTicks?: IntLike;
  ttlBlocks?: IntLike;
  cooldownBlocks?: IntLike;
}

/** FeeMath.Inputs + FeeMath.Market in one object. */
export interface FeeInputs {
  /** BBO bid from precompile 0x80e, spot price units (human x 10^(8 - szDecimals)). */
  bid: IntLike;
  /** BBO ask from precompile 0x80e. */
  ask: IntLike;
  /** Perp oracle price from precompile 0x807, perp price units (human x 10^(6 - szDecimals)). */
  oraclePx: IntLike;
  /** Pool sqrtPriceX96 from StateView.getSlot0. */
  sqrtPriceX96: IntLike;
  /** true when the swapper sells token0 (HYPE) into the pool. */
  zeroForOne: boolean;
  /** Vault inventory skew, 1e6-scaled signed fraction (> 0 = long base). */
  skewPips: IntLike;
  /** A maker order is live on HyperCore (hook.liveOrder().cloid != 0). */
  liveOrder?: boolean;
  /**
   * FeeMath `readsOk == false`: the BBO or oracle read failed. Independently of this flag,
   * bid == 0, ask < bid or oraclePx == 0 also yield FALLBACK (same as FeeMath).
   */
  readFailed?: boolean;
  /** Market.szDecimalsBase. Default: HYPE (2). */
  szDecimalsBase?: number;
  /** Market.szDecimalsPerp: szDecimals of the perp used for the oracle price. Default: szDecimalsBase. */
  szDecimalsPerp?: number;
  /** Market.decimals0. Default: 18 (native HYPE). */
  decimals0?: number;
  /** Market.decimals1. Default: 6 (USDC). */
  decimals1?: number;
}

/** FeeMath.Result plus the individual additive terms. */
export interface FeeResult {
  /** LP fee in pips (uint24), what beforeSwap returns OR'd with OVERRIDE_FEE_FLAG. */
  fee: number;
  regime: Regime;
  regimeName: RegimeName;
  /** (pool - ref) * 1e6 / ref, signed. */
  gapPips: bigint;
  /** (ask - bid) * 1e6 / bboMid. */
  spreadPips: bigint;
  /** |ref - oracle| * 1e6 / ref. */
  basisPips: bigint;
  /** t = max(0, d * gapPips): the part of the gap the trade profits from. */
  toxicPips: bigint;
  /** Additive terms in pips (signed) before clamping. All 0 in FALLBACK. */
  terms: { base: bigint; gap: bigint; spread: bigint; inventory: bigint };
  /** base + gap + spread + inventory, before clamp / regime override. */
  feeRaw: bigint;
  /** BBO mid as X18 (USDC per HYPE x 1e18). */
  refPriceX18: bigint;
  /** Perp oracle as X18. */
  oraclePriceX18: bigint;
  /** Pool price as X18 (FeeMath.poolPriceX18). */
  poolPriceX18: bigint;
}

/**
 * Illustrative HYPE/USDC defaults from PROTOCOL_DESIGN 9.2 (mainnet book). The testnet book is
 * much thinner, so testnet deployments set their own params; read them from `hook.hookParams()`.
 */
export const DEFAULT_PARAMS_HYPE_USDC = {
  baseFee: 500,
  minFee: 100,
  maxFee: 10_000,
  alpha: 1_000_000,
  beta: 500_000,
  gamma: 5_000,
  targetWeight: 500_000,
  rangeHalfWidth: 40_000,
  softBand: 50_000,
  hardBand: 150_000,
  coreFloatTarget: 200_000,
  maxOrderFraction: 20_000,
  offsetTicks: 2,
  ttlBlocks: 30,
  cooldownBlocks: 10,
  basisCap: 5_000,
  spreadCap: 3_000,
  gapCap: 20_000,
  fallbackFee: 3_000,
} as const satisfies FeeParams;

/** Build FeeParams from on-chain `Params` (vault.params() / hook.hookParams()) and the fallback fee. */
export function feeParamsFromChain(params: Omit<FeeParams, 'fallbackFee'>, fallbackFee: IntLike | { fallbackFee: IntLike }): FeeParams {
  return { ...params, fallbackFee: typeof fallbackFee === 'object' ? fallbackFee.fallbackFee : fallbackFee };
}

const PIPS = 1_000_000n;
const ZERO_TERMS = { base: 0n, gap: 0n, spread: 0n, inventory: 0n } as const;

const big = (v: IntLike): bigint => (typeof v === 'bigint' ? v : BigInt(v));
const absBig = (v: bigint): bigint => (v < 0n ? -v : v);

/** FeeMath.clampFee. Assumes minFee <= maxFee. */
export function clampFee(feeRaw: bigint, minFee: IntLike, maxFee: IntLike): bigint {
  const lo = big(minFee);
  const hi = big(maxFee);
  if (feeRaw <= lo) return lo;
  if (feeRaw >= hi) return hi;
  return feeRaw;
}

/**
 * Compute the swap fee exactly as FeeMath.quote does (see contracts/src/libraries/FeeMath.sol):
 *  0. readFailed, bid == 0, ask < bid or oraclePx == 0 -> FALLBACK, fee = fallbackFee, all metrics 0.
 *  1. bboMid = (bid + ask) / 2
 *  2. refPriceX18 = bboMid * 1e18 / 10^(8 - sz)      3. oraclePriceX18 = oraclePx * 1e18 / 10^(6 - szPerp)
 *  4. poolPriceX18 = sqrtPriceX96ToPriceX18(sqrtP, dec0, dec1)
 *  5. gapPips = (pool - ref) * 1e6 / ref            6. spreadPips = (ask - bid) * 1e6 / bboMid
 *  7. basisPips = |ref - oracle| * 1e6 / ref
 *  8. d = zeroForOne ? 1 : -1; t = max(0, d * gap); inv = d * skew
 *  9. feeRaw = baseFee + alpha*t/1e6 + beta*spread/2e6 + gamma*inv/1e6; fee = clamp(feeRaw, minFee, maxFee)
 * 10. DISLOCATED (fee = maxFee) if basis > basisCap || spread > spreadCap || t > gapCap;
 *     else REBALANCING if |skew| > softBand || liveOrder; else CALM.
 */
export function computeFee(params: FeeParams, inputs: FeeInputs): FeeResult {
  const sz = inputs.szDecimalsBase ?? MANDATE_HYPE_USDC.base.szDecimals;
  const szPerp = inputs.szDecimalsPerp ?? sz;
  const dec0 = inputs.decimals0 ?? MANDATE_HYPE_USDC.base.evmDecimals;
  const dec1 = inputs.decimals1 ?? MANDATE_HYPE_USDC.quote.evmDecimals;

  const bid = big(inputs.bid);
  const ask = big(inputs.ask);
  const oraclePx = big(inputs.oraclePx);

  // Step 0.
  if (inputs.readFailed === true || bid === 0n || ask < bid || oraclePx === 0n) {
    return {
      fee: Number(big(params.fallbackFee)),
      regime: REGIME.FALLBACK,
      regimeName: 'FALLBACK',
      gapPips: 0n,
      spreadPips: 0n,
      basisPips: 0n,
      toxicPips: 0n,
      terms: { ...ZERO_TERMS },
      feeRaw: 0n,
      refPriceX18: 0n,
      oraclePriceX18: 0n,
      poolPriceX18: 0n,
    };
  }

  // Steps 1-4.
  const mid = (bid + ask) / 2n;
  const refPriceX18 = spotPxToX18(mid, sz);
  const oraclePriceX18 = perpPxToX18(oraclePx, szPerp);
  const poolPriceX18 = sqrtPriceX96ToPriceX18(big(inputs.sqrtPriceX96), dec0, dec1);

  // Steps 5-7.
  const gapPips = ((poolPriceX18 - refPriceX18) * PIPS) / refPriceX18;
  const spreadPips = ((ask - bid) * PIPS) / mid;
  const basisPips = (absBig(refPriceX18 - oraclePriceX18) * PIPS) / refPriceX18;

  // Step 8.
  const d = inputs.zeroForOne ? 1n : -1n;
  let t = d * gapPips;
  if (t < 0n) t = 0n;
  const skew = big(inputs.skewPips);
  const inv = d * skew;

  // Step 9.
  const base = big(params.baseFee);
  const termGap = (big(params.alpha) * t) / PIPS;
  const termSpread = (big(params.beta) * spreadPips) / 2_000_000n;
  const termInv = (big(params.gamma) * inv) / PIPS;
  const feeRaw = base + termGap + termSpread + termInv;
  let fee = clampFee(feeRaw, params.minFee, params.maxFee);

  // Step 10.
  let regime: Regime;
  if (basisPips > big(params.basisCap) || spreadPips > big(params.spreadCap) || t > big(params.gapCap)) {
    regime = REGIME.DISLOCATED;
    fee = big(params.maxFee);
  } else if (absBig(skew) > big(params.softBand) || inputs.liveOrder === true) {
    regime = REGIME.REBALANCING;
  } else {
    regime = REGIME.CALM;
  }

  return {
    fee: Number(fee),
    regime,
    regimeName: REGIME_NAMES[regime],
    gapPips,
    spreadPips,
    basisPips,
    toxicPips: t,
    terms: { base, gap: termGap, spread: termSpread, inventory: termInv },
    feeRaw,
    refPriceX18,
    oraclePriceX18,
    poolPriceX18,
  };
}

/** FeeMath.value0X18: value of `amount0` (token0 base units) in X18 quote at `priceX18` (floored). */
export function value0X18(amount0: bigint, priceX18: bigint, decimals0: number): bigint {
  return (amount0 * priceX18) / 10n ** BigInt(decimals0);
}

/** FeeMath.value1X18: value of `amount1` (token1 base units) in X18 quote (floored). */
export function value1X18(amount1: bigint, decimals1: number): bigint {
  return (amount1 * 10n ** 18n) / 10n ** BigInt(decimals1);
}

/**
 * FeeMath.skewPips: (value0 * 1e6 - targetWeight * nav) / nav, truncated toward zero, clamped
 * to [-1e6, 1e6]; 0 when nav == 0. > 0 means long base relative to `targetWeight`.
 */
export function computeSkewPips(value0X18_: bigint, navX18: bigint, targetWeight: IntLike): bigint {
  if (navX18 === 0n) return 0n;
  let s = (value0X18_ * PIPS - big(targetWeight) * navX18) / navX18;
  if (s > PIPS) s = PIPS;
  if (s < -PIPS) s = -PIPS;
  return s;
}

/** Fields of the hook's `SwapPriced` event (as decoded by viem from `counterbookHookAbi`). */
export interface SwapPricedArgs {
  zeroForOne: boolean;
  fee: IntLike;
  gapPips: IntLike;
  spreadPips: IntLike;
  skewPips: IntLike;
  regime: IntLike;
  bid?: IntLike;
  ask?: IntLike;
}

/**
 * Off-chain verifier (PROTOCOL_DESIGN 11): recompute the fee from a `SwapPriced` event and the
 * active params, using FeeMath steps 8-10. The event has no oracle price or pool price, so the
 * basis leg of DISLOCATED cannot be re-derived; the emitted regime is trusted for FALLBACK and
 * DISLOCATED (fee must then equal fallbackFee / maxFee), and the formula is checked otherwise.
 * Compare `expectedFee` with both `event.fee` and the PoolManager `Swap.fee` of the same tx.
 */
export function verifySwapPriced(params: FeeParams, ev: SwapPricedArgs): { expectedFee: number; matches: boolean; regimeConsistent: boolean } {
  const regime = Number(big(ev.regime));
  const gap = big(ev.gapPips);
  const spread = big(ev.spreadPips);
  const skew = big(ev.skewPips);
  const d = ev.zeroForOne ? 1n : -1n;
  let t = d * gap;
  if (t < 0n) t = 0n;
  const feeRaw = big(params.baseFee) + (big(params.alpha) * t) / PIPS + (big(params.beta) * spread) / 2_000_000n + (big(params.gamma) * d * skew) / PIPS;
  const formulaFee = clampFee(feeRaw, params.minFee, params.maxFee);
  const capsHit = spread > big(params.spreadCap) || t > big(params.gapCap);
  let expected: bigint;
  let regimeConsistent: boolean;
  if (regime === REGIME.FALLBACK) {
    expected = big(params.fallbackFee);
    regimeConsistent = true;
  } else if (regime === REGIME.DISLOCATED) {
    expected = big(params.maxFee);
    regimeConsistent = true; // may be from basis, which the event does not carry
  } else {
    expected = formulaFee;
    const shouldRebalance = absBig(skew) > big(params.softBand);
    regimeConsistent = !capsHit && (regime === REGIME.REBALANCING || !shouldRebalance);
  }
  return { expectedFee: Number(expected), matches: expected === big(ev.fee), regimeConsistent };
}

/** Fee in pips to a basis-point string, e.g. 500 -> "5.00 bp". */
export function formatFeeBps(feePips: number | bigint, fractionDigits = 2): string {
  return `${(Number(feePips) / 100).toFixed(fractionDigits)} bp`;
}
