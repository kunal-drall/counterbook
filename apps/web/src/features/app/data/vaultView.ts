import { sqrtPriceX96ToPriceX18, type NetworkConfig } from "@counterbook/sdk";
import { unitsToFloat, x18ToNumber } from "./decode";
import type { VaultJSON } from "./types";

export type Leg = { base: number; quote: number; value: number };

export type VaultView = {
  ok: boolean;
  price: number | null;
  navQuote: number | null;
  legs: {
    pool: Leg;
    evm: Leg;
    core: Leg;
    coreHold: Leg;
    transit: Leg;
    claims: Leg;
    total: Leg;
  } | null;
  skewFrac: number | null;
  pricePerShare: number | null;
  benchmark: number | null;
  vsHodlFrac: number | null;
  totalSupply: number | null;
  poolPrice: number | null;
  gapBp: number | null;
  depositsPaused: boolean | null;
  inTransit: boolean | null;
  coreAccountActive: boolean | null;
  softBand: number | null;
  hardBand: number | null;
  targetWeight: number | null;
  failed: string[];
};

const SHARE_DECIMALS = 18;

export function decodeVault(v: VaultJSON, net: NetworkConfig, bookMid: number | null): VaultView {
  const d0 = net.mandate.base.evmDecimals;
  const d1 = net.mandate.quote.evmDecimals;
  const n = v.nav as Record<string, string | boolean | undefined>;
  const price = typeof n.priceX18 === "string" ? x18ToNumber(n.priceX18) : null;
  const amt = (k: string, dec: number) => (typeof n[k] === "string" ? (unitsToFloat(n[k] as string, dec) ?? 0) : 0);
  const leg = (k0: string, k1: string): Leg => {
    const base = amt(k0, d0);
    const quote = amt(k1, d1);
    return { base, quote, value: price != null ? base * price + quote : quote };
  };
  const hasNav = typeof n.navQuote === "string";
  const legs = hasNav
    ? {
        pool: leg("pool0", "pool1"),
        evm: leg("evm0", "evm1"),
        core: leg("core0", "core1"),
        coreHold: leg("coreHold0", "coreHold1"),
        transit: leg("transit0", "transit1"),
        claims: leg("claims0", "claims1"),
        total: leg("amount0", "amount1"),
      }
    : null;

  const pps = v.pricePerShare != null ? unitsToFloat(v.pricePerShare, d1) : null;
  const benchmark =
    v.hodlBasket && price != null
      ? (unitsToFloat(v.hodlBasket.base, d0) ?? 0) * price + (unitsToFloat(v.hodlBasket.quote, d1) ?? 0)
      : null;

  const poolPrice = v.slot0 ? x18ToNumber(sqrtPriceX96ToPriceX18(BigInt(v.slot0.sqrtPriceX96), d0, d1)) : null;
  const ref = bookMid ?? price;
  const frac = (k: string) => (v.params && v.params[k] != null ? Number(v.params[k]) / 1e6 : null);

  return {
    ok: n.ok === true,
    price,
    navQuote: hasNav ? unitsToFloat(n.navQuote as string, d1) : null,
    legs,
    skewFrac: typeof n.skew === "string" ? Number(n.skew) / 1e6 : null,
    pricePerShare: pps,
    benchmark,
    vsHodlFrac: pps != null && benchmark ? pps / benchmark - 1 : null,
    totalSupply: v.totalSupply != null ? unitsToFloat(v.totalSupply, SHARE_DECIMALS) : null,
    poolPrice,
    gapBp: poolPrice != null && ref ? ((poolPrice - ref) / ref) * 10_000 : null,
    depositsPaused: v.depositsPaused,
    inTransit: v.inTransit,
    coreAccountActive: v.coreAccountActive,
    softBand: frac("softBand"),
    hardBand: frac("hardBand"),
    targetWeight: frac("targetWeight"),
    failed: v.failed,
  };
}
