#!/usr/bin/env python3
"""Independent reference implementation of FeeMath (src/libraries/FeeMath.sol) used to generate
test/vectors/fee_vectors.json. The Solidity test FeeVectors.t.sol asserts FeeMath against this file,
and packages/sdk runs the same file against its TypeScript port.

Written from the integer spec in FeeMath's NatSpec, not from the Solidity code. Unsigned divisions
floor; signed divisions truncate toward zero. Every number is written as a decimal string.

Usage: python3 test/vectors/gen_fee_vectors.py > test/vectors/fee_vectors.json
"""
import json
from math import isqrt

CALM, REBALANCING, DISLOCATED, FALLBACK = 0, 1, 2, 3
Q64, Q128, Q192 = 1 << 64, 1 << 128, 1 << 192
MIN_SQRT_PRICE = 4295128739
MAX_SQRT_PRICE = 1461446703485210103287273052203988822378723970342


def tdiv(a, b):
    """Signed division truncating toward zero (Solidity int semantics)."""
    q = abs(a) // abs(b)
    return q if (a >= 0) == (b > 0) else -q


def pool_price_x18(sqrt_p, dec0, dec1):
    q = sqrt_p * sqrt_p // Q64
    if dec0 >= dec1:
        return q * (10**18 * 10 ** (dec0 - dec1)) // Q128
    return (q * 10**18 // Q128) // 10 ** (dec1 - dec0)


def ref_sqrt_price_x96(mid, sz, dec0, dec1):  # the spot szDecimals only
    e = dec1 - dec0 - (8 - sz)
    if e < 0:
        s = isqrt(mid * Q192 // 10 ** (-e))
    else:
        s = isqrt(mid * 10**e) << 96
    return max(MIN_SQRT_PRICE, min(s, MAX_SQRT_PRICE - 1))


def clamp_fee(raw, lo, hi):
    if raw <= lo:
        return lo
    if raw >= hi:
        return hi
    return raw


def quote(p, fallback_fee, m, i):
    out = dict(fee=0, regime=0, gapPips=0, spreadPips=0, basisPips=0, toxicPips=0, feeRaw=0,
               refPriceX18=0, oraclePriceX18=0, poolPriceX18=0)
    if (not i["readsOk"]) or i["bid"] == 0 or i["ask"] < i["bid"] or i["oraclePx"] == 0:
        out["fee"] = fallback_fee
        out["regime"] = FALLBACK
        return out
    sz, szp, dec0, dec1 = m["szDecimalsBase"], m["szDecimalsPerp"], m["decimals0"], m["decimals1"]
    mid = (i["bid"] + i["ask"]) // 2
    ref = mid * 10**18 // 10 ** (8 - sz)
    orc = i["oraclePx"] * 10**18 // 10 ** (6 - szp)
    pool = pool_price_x18(i["sqrtPriceX96"], dec0, dec1)
    gap = tdiv((pool - ref) * 10**6, ref)
    spread = (i["ask"] - i["bid"]) * 10**6 // mid
    basis = abs(ref - orc) * 10**6 // ref
    d = 1 if i["zeroForOne"] else -1
    t = max(0, d * gap)
    inv = d * i["skewPips"]
    term_gap = tdiv(p["alpha"] * t, 10**6)
    term_spread = tdiv(p["beta"] * spread, 2 * 10**6)
    term_inv = tdiv(p["gamma"] * inv, 10**6)
    fee_raw = p["baseFee"] + term_gap + term_spread + term_inv
    fee = clamp_fee(fee_raw, p["minFee"], p["maxFee"])
    if basis > p["basisCap"] or spread > p["spreadCap"] or t > p["gapCap"]:
        regime, fee = DISLOCATED, p["maxFee"]
    elif abs(i["skewPips"]) > p["softBand"] or i["liveOrder"]:
        regime = REBALANCING
    else:
        regime = CALM
    out.update(fee=fee, regime=regime, gapPips=gap, spreadPips=spread, basisPips=basis, toxicPips=t,
               feeRaw=fee_raw, refPriceX18=ref, oraclePriceX18=orc, poolPriceX18=pool)
    return out


MAINNET = dict(baseFee=500, minFee=100, maxFee=10_000, alpha=1_000_000, beta=500_000, gamma=5_000,
               softBand=50_000, basisCap=5_000, spreadCap=3_000, gapCap=20_000)
TESTNET = dict(MAINNET, maxFee=30_000, beta=50_000, basisCap=200_000, spreadCap=200_000, gapCap=200_000)
HYPE_USDC = dict(szDecimalsBase=2, szDecimalsPerp=2, decimals0=18, decimals1=6)
FALLBACK_FEE = 3_000

BID, ASK, ORACLE = 62_844_000, 62_845_000, 628_535  # live mainnet reads, 2026-11-28
T_BID, T_ASK, T_ORACLE = 155_140_000, 176_510_000, 1_658_200  # live testnet reads, 2026-11-28


def sqrt_at(mid, m=HYPE_USDC):
    return ref_sqrt_price_x96(mid, m["szDecimalsBase"], m["decimals0"], m["decimals1"])


def sqrt_scaled(mid, num, den, m=HYPE_USDC):
    """sqrtPriceX96 for a pool price of mid * num / den (pool displaced from the reference)."""
    return sqrt_at(mid * num // den, m)


MID = (BID + ASK) // 2


def case(name, *, p=MAINNET, m=HYPE_USDC, readsOk=True, bid=BID, ask=ASK, oraclePx=ORACLE, sqrtPriceX96=None,
         zeroForOne=True, skewPips=0, liveOrder=False, fallbackFee=FALLBACK_FEE):
    if sqrtPriceX96 is None:
        sqrtPriceX96 = sqrt_at((bid + ask) // 2, m) if bid and ask else sqrt_at(MID)
    i = dict(readsOk=readsOk, bid=bid, ask=ask, oraclePx=oraclePx, sqrtPriceX96=sqrtPriceX96,
             zeroForOne=zeroForOne, skewPips=skewPips, liveOrder=liveOrder)
    return dict(name=name, market=m, params=p, fallbackFee=fallbackFee, inputs=i,
                expected=quote(p, fallbackFee, m, i))


CASES = [
    case("live mainnet, pool at reference, sell base"),
    case("live mainnet, pool at reference, buy base", zeroForOne=False),
    case("pool 0.5% above reference, sell base (toxic)", sqrtPriceX96=sqrt_scaled(MID, 1005, 1000)),
    case("pool 0.5% above reference, buy base (benign)", sqrtPriceX96=sqrt_scaled(MID, 1005, 1000), zeroForOne=False),
    case("pool 1% below reference, buy base (toxic)", sqrtPriceX96=sqrt_scaled(MID, 990, 1000), zeroForOne=False),
    case("pool 1% below reference, sell base (benign)", sqrtPriceX96=sqrt_scaled(MID, 990, 1000)),
    case("long skew 10%, sell base worsens it", skewPips=100_000),
    case("long skew 10%, buy base improves it", skewPips=100_000, zeroForOne=False),
    case("short skew 20%, sell base improves it", skewPips=-200_000),
    case("short skew 20%, buy base worsens it", skewPips=-200_000, zeroForOne=False),
    case("live order flag only", liveOrder=True),
    case("skew exactly at softBand is CALM", skewPips=50_000),
    case("skew one pip past softBand is REBALANCING", skewPips=-50_001),
    case("spread above spreadCap is DISLOCATED", bid=62_600_000, ask=63_000_000, oraclePx=628_000),
    case("spread exactly at spreadCap is not DISLOCATED", bid=99_850_000, ask=100_150_000, oraclePx=1_000_000),
    case("basis above basisCap is DISLOCATED", oraclePx=632_000),
    case("toxic gap above gapCap is DISLOCATED", sqrtPriceX96=sqrt_scaled(MID, 1030, 1000)),
    case("benign gap above gapCap is not DISLOCATED", sqrtPriceX96=sqrt_scaled(MID, 1030, 1000), zeroForOne=False),
    case("read failed: FALLBACK", readsOk=False),
    case("bid zero: FALLBACK", bid=0),
    case("crossed book (ask < bid): FALLBACK", bid=62_845_000, ask=62_844_000),
    case("oracle zero: FALLBACK", oraclePx=0),
    case("negative feeRaw clamps to minFee", p=dict(MAINNET, gamma=20_000), skewPips=1_000_000, zeroForOne=False),
    case("feeRaw above maxFee clamps to maxFee", p=dict(MAINNET, alpha=1_500_000, gapCap=1_000_000),
         sqrtPriceX96=sqrt_scaled(MID, 1080, 1000)),
    case("live testnet book (13% wide) with testnet params", p=TESTNET, bid=T_BID, ask=T_ASK, oraclePx=T_ORACLE),
    case("live testnet book with mainnet params is DISLOCATED", bid=T_BID, ask=T_ASK, oraclePx=T_ORACLE),
    case("pool at MIN_SQRT_PRICE, buy base", sqrtPriceX96=MIN_SQRT_PRICE, zeroForOne=False),
    case("pool at MAX_SQRT_PRICE - 1, sell base", sqrtPriceX96=MAX_SQRT_PRICE - 1),
    case("zero spread (bid == ask)", bid=62_845_000, ask=62_845_000),
    case("minimal prices (bid = ask = 1)", bid=1, ask=1, oraclePx=1, sqrtPriceX96=sqrt_at(1)),
    case("odd bid + ask floors the mid", bid=62_844_001, ask=62_845_000),
    case("uint64-scale prices", bid=(1 << 63), ask=(1 << 63) + 1_000_000, oraclePx=(1 << 63) // 100,
         sqrtPriceX96=sqrt_at((1 << 63) + 500_000)),
    case("szDecimals 0, equal EVM decimals", m=dict(szDecimalsBase=0, szDecimalsPerp=0, decimals0=18, decimals1=18),
         bid=12_345_000_000, ask=12_346_000_000, oraclePx=123_455_000,
         sqrtPriceX96=sqrt_at(12_345_500_000, dict(szDecimalsBase=0, szDecimalsPerp=0, decimals0=18, decimals1=18))),
    case("decimals0 < decimals1 branch", m=dict(szDecimalsBase=2, szDecimalsPerp=2, decimals0=6, decimals1=18),
         sqrtPriceX96=sqrt_at(MID, dict(szDecimalsBase=2, szDecimalsPerp=2, decimals0=6, decimals1=18))),
    case("small negative gap truncates toward zero", sqrtPriceX96=sqrt_at(MID) - 1),
    case("perp szDecimals differs from spot (oracle scale 10^(6-1))",
         m=dict(szDecimalsBase=2, szDecimalsPerp=1, decimals0=18, decimals1=6), oraclePx=6_285_350),
]

SKEW_CASES = []
for v0, nav, w in [(0, 0, 500_000), (50, 100, 500_000), (100, 100, 500_000), (0, 100, 500_000),
                   (123_456_789, 1_000_000_000, 500_000), (333, 1000, 200_000), (1, 3, 800_000), (7, 3, 500_000)]:
    v0x, navx = v0 * 10**18, nav * 10**18
    if navx == 0:
        expected = 0
    else:
        expected = max(-10**6, min(10**6, tdiv(v0x * 10**6 - w * navx, navx)))
    SKEW_CASES.append(dict(value0X18=str(v0x), navX18=str(navx), targetWeight=str(w), expected=str(expected)))

REF_SQRT_CASES = [dict(mid=str(mid), szDecimalsBase=str(sz), decimals0=str(d0), decimals1=str(d1),
                       expected=str(ref_sqrt_price_x96(mid, sz, d0, d1)))
                  for mid, sz, d0, d1 in [(62_844_500, 2, 18, 6), (62_845_000, 2, 18, 6), (165_825_000, 2, 18, 6),
                                          (1, 2, 18, 6), (12_345_500_000, 0, 18, 18), (62_844_500, 2, 6, 18)]]


def stringify(x):
    if isinstance(x, bool):
        return x
    if isinstance(x, int):
        return str(x)
    if isinstance(x, dict):
        return {k: stringify(v) for k, v in x.items()}
    if isinstance(x, list):
        return [stringify(v) for v in x]
    return x


if __name__ == "__main__":
    doc = {
        "description": "FeeMath vectors. Generated by test/vectors/gen_fee_vectors.py from the integer spec in "
                       "src/libraries/FeeMath.sol. All integers are decimal strings. Regime: 0 CALM, 1 REBALANCING, "
                       "2 DISLOCATED, 3 FALLBACK. Units: pips = 1e-6, X18 = human quote per base * 1e18. "
                       "v2: market.szDecimalsPerp scales the oracle price (10^(6 - szDecimalsPerp)).",
        "version": 2,
        "caseCount": len(CASES),
        "skewCaseCount": len(SKEW_CASES),
        "refSqrtCaseCount": len(REF_SQRT_CASES),
        "cases": stringify(CASES),
        "skewCases": SKEW_CASES,
        "refSqrtCases": REF_SQRT_CASES,
    }
    print(json.dumps(doc, indent=2))
