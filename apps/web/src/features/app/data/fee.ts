import {
  DEFAULT_PARAMS_HYPE_USDC,
  computeFee,
  priceX18ToSqrtPriceX96,
  spotPxToX18,
  type FeeParams,
  type FeeResult,
} from "@counterbook/sdk";
import type { NetworkConfig } from "@counterbook/sdk";
import { pipsToBp } from "../lib/format";
import type { FeePanelView, FeeQuoteView, MarketView, VaultJSON } from "./types";

const REGIME_LABEL = ["Calm", "Rebalancing", "Dislocated", "Fallback"] as const;

function regimeLabel(r: number): FeeQuoteView["regime"] {
  return REGIME_LABEL[r] ?? "Fallback";
}

function fromResult(r: FeeResult, params: FeeParams): FeeQuoteView {
  const terms = {
    base: pipsToBp(r.terms.base),
    gap: pipsToBp(r.terms.gap),
    spread: pipsToBp(r.terms.spread),
    inventory: pipsToBp(r.terms.inventory),
  };
  let clamp: FeeQuoteView["clamp"] = null;
  if (r.regimeName === "FALLBACK") clamp = "fallback";
  else if (r.regimeName === "DISLOCATED") clamp = "dislocated";
  else if (r.feeRaw < BigInt(params.minFee)) clamp = "min";
  else if (r.feeRaw > BigInt(params.maxFee)) clamp = "max";
  return {
    feeBp: pipsToBp(r.fee),
    regime: regimeLabel(r.regime),
    terms: r.regimeName === "FALLBACK" ? null : terms,
    rawBp: r.regimeName === "FALLBACK" ? null : pipsToBp(r.feeRaw),
    clamp,
  };
}

function num(v: string | number | undefined | null, fallback: number): number {
  if (v == null) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** Vault params (strings from the snapshot) as FeeParams, with fallbackFee from bounds. */
export function feeParamsFromVault(v: VaultJSON): FeeParams | null {
  if (!v.params || !v.bounds) return null;
  const p = v.params;
  return {
    baseFee: num(p.baseFee, 0),
    minFee: num(p.minFee, 0),
    maxFee: num(p.maxFee, 0),
    alpha: num(p.alpha, 0),
    beta: num(p.beta, 0),
    gamma: num(p.gamma, 0),
    basisCap: num(p.basisCap, 0),
    spreadCap: num(p.spreadCap, 0),
    gapCap: num(p.gapCap, 0),
    softBand: num(p.softBand, 0),
    fallbackFee: num(v.bounds.fallbackFee, 0),
  };
}

export type FeeModel = FeePanelView & {
  /** Deployed only: does the SDK's computeFee reproduce the hook's quote from the same inputs? */
  verify: { sell: boolean; buy: boolean } | null;
};

/**
 * Before deployment: computeFee with DEFAULT_PARAMS_HYPE_USDC on the live book. There is no pool,
 * so the pool price is placed at the book mid (gap 0) and skew is 0. Labelled as a preview.
 * After deployment: hook.quoteFee for the numbers, computeFee with the vault's params for the
 * term breakdown and as a check.
 */
export function buildFeeModel(market: MarketView | null, vault: VaultJSON | null, net: NetworkConfig): FeeModel | null {
  if (!market || market.raw.bid == null || market.raw.ask == null || market.raw.oraclePx == null) return null;
  const sz = net.mandate.base.szDecimals;
  const dec0 = net.mandate.base.evmDecimals;
  const dec1 = net.mandate.quote.evmDecimals;
  const base = {
    bid: market.raw.bid,
    ask: market.raw.ask,
    oraclePx: market.raw.oraclePx,
    readFailed: !!market.error,
    szDecimalsBase: sz,
    decimals0: dec0,
    decimals1: dec1,
  };

  const deployedParams = vault ? feeParamsFromVault(vault) : null;

  if (vault && deployedParams && vault.quoteSell && vault.quoteBuy) {
    const sqrt = vault.slot0 ? BigInt(vault.slot0.sqrtPriceX96) : 0n;
    // The book words read in the same eth_call as quoteFee, so the recomputation sees the hook's inputs.
    const same = vault.market
      ? { ...base, bid: BigInt(vault.market.bid), ask: BigInt(vault.market.ask), oraclePx: BigInt(vault.market.oraclePx), readFailed: false }
      : base;
    const skewPips = vault.quoteSell ? BigInt(vault.quoteSell.skewPips) : 0n;
    const liveOrder = !!vault.liveOrder;
    const sellCalc = computeFee(deployedParams, { ...same, sqrtPriceX96: sqrt, zeroForOne: true, skewPips, liveOrder });
    const buyCalc = computeFee(deployedParams, { ...same, sqrtPriceX96: sqrt, zeroForOne: false, skewPips, liveOrder });
    const sell: FeeQuoteView = { ...fromResult(sellCalc, deployedParams), feeBp: pipsToBp(Number(vault.quoteSell.fee)), regime: regimeLabel(vault.quoteSell.regime) };
    const buy: FeeQuoteView = { ...fromResult(buyCalc, deployedParams), feeBp: pipsToBp(Number(vault.quoteBuy.fee)), regime: regimeLabel(vault.quoteBuy.regime) };
    return {
      preview: false,
      blockNumber: market.blockNumber,
      sell,
      buy,
      guards: {
        spreadBp: pipsToBp(Number(vault.quoteSell.spreadPips)),
        spreadCapBp: pipsToBp(Number(deployedParams.spreadCap)),
        basisBp: pipsToBp(sellCalc.basisPips),
        basisCapBp: pipsToBp(Number(deployedParams.basisCap)),
        gapBp: pipsToBp(Number(vault.quoteSell.gapPips)),
        gapCapBp: pipsToBp(Number(deployedParams.gapCap)),
        skewPct: Number(skewPips) / 10_000,
        softBandPct: Number(deployedParams.softBand) / 10_000,
      },
      verify: {
        sell: sellCalc.fee === Number(vault.quoteSell.fee) && sellCalc.regime === vault.quoteSell.regime,
        buy: buyCalc.fee === Number(vault.quoteBuy.fee) && buyCalc.regime === vault.quoteBuy.regime,
      },
    };
  }

  // Preview with default parameters.
  const params: FeeParams = DEFAULT_PARAMS_HYPE_USDC;
  const midRaw = (market.raw.bid + market.raw.ask) / 2n;
  const refX18 = spotPxToX18(midRaw, sz);
  const sqrtAtRef = refX18 > 0n ? priceX18ToSqrtPriceX96(refX18, dec0, dec1) : 0n;
  const sellCalc = computeFee(params, { ...base, sqrtPriceX96: sqrtAtRef, zeroForOne: true, skewPips: 0n, liveOrder: false });
  const buyCalc = computeFee(params, { ...base, sqrtPriceX96: sqrtAtRef, zeroForOne: false, skewPips: 0n, liveOrder: false });
  return {
    preview: true,
    blockNumber: market.blockNumber,
    sell: fromResult(sellCalc, params),
    buy: fromResult(buyCalc, params),
    guards: {
      spreadBp: pipsToBp(sellCalc.spreadPips),
      spreadCapBp: pipsToBp(params.spreadCap),
      basisBp: pipsToBp(sellCalc.basisPips),
      basisCapBp: pipsToBp(params.basisCap),
      gapBp: null,
      gapCapBp: pipsToBp(params.gapCap),
      skewPct: null,
      softBandPct: Number(params.softBand) / 10_000,
    },
    verify: null,
  };
}
