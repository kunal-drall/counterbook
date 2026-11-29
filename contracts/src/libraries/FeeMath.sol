// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Params, Regime} from "../interfaces/CounterbookTypes.sol";

/// @title FeeMath
/// @notice Pure fee function of the Counterbook hook. packages/sdk ports this file bit for bit and
/// test/vectors/fee_vectors.json pins the expected outputs, so every step below is literal integer
/// arithmetic. Unsigned divisions floor; signed divisions truncate toward zero (Solidity semantics).
///
/// Units:
///  - bid / ask: HyperCore spot price units, human * 10^(8 - szDecimalsBase).
///  - oraclePx: HyperCore perp price units, human * 10^(6 - szDecimalsPerp).
///  - X18: human quote-per-base * 1e18 (e.g. USDC per HYPE).
///  - pips: 1e-6. skewPips is the vault skew as a 1e6-scaled signed fraction.
///
/// Fee algorithm (`quote`):
///  0. If `readsOk == false`, or bid == 0, or ask < bid, or oraclePx == 0:
///     regime = FALLBACK, fee = fallbackFee, every reported metric = 0. Stop.
///  1. bboMid         = (bid + ask) / 2
///  2. refPriceX18    = bboMid * 1e18 / 10^(8 - szDecimalsBase)
///  3. oraclePriceX18 = oraclePx * 1e18 / 10^(6 - szDecimalsPerp)
///  4. poolPriceX18   = poolPriceX18(sqrtPriceX96, decimals0, decimals1)   (see below)
///  5. gapPips        = (int(poolPriceX18) - int(refPriceX18)) * 1e6 / int(refPriceX18)
///  6. spreadPips     = (ask - bid) * 1e6 / bboMid
///  7. basisPips      = |refPriceX18 - oraclePriceX18| * 1e6 / refPriceX18
///  8. d = +1 if zeroForOne else -1
///     toxicPips t    = max(0, d * gapPips)
///     inv            = d * skewPips
///  9. termGap    = int(alpha) * t / 1e6
///     termSpread = int(beta) * int(spreadPips) / 2e6
///     termInv    = int(gamma) * inv / 1e6
///     feeRaw     = int(baseFee) + termGap + termSpread + termInv
///     fee        = clamp(feeRaw, minFee, maxFee)
/// 10. regime = DISLOCATED if basisPips > basisCap || spreadPips > spreadCap || t > gapCap
///              (and then fee = maxFee);
///     else REBALANCING if |skewPips| > softBand || liveOrder;
///     else CALM.
/// The hook returns `fee | LPFeeLibrary.OVERRIDE_FEE_FLAG` on every path.
library FeeMath {
    int256 internal constant PIPS = 1e6;

    uint256 private constant Q64 = 1 << 64;
    uint256 private constant Q128 = 1 << 128;
    uint256 private constant Q192 = 1 << 192;

    struct Market {
        uint8 szDecimalsBase; // spot szDecimals of the base, must be <= 6
        uint8 szDecimalsPerp; // szDecimals of the perp behind the oracle price, must be <= 6
        uint8 decimals0; // EVM decimals of currency0
        uint8 decimals1; // EVM decimals of currency1
    }

    struct Inputs {
        bool readsOk; // BBO and oracle reads both succeeded
        uint64 bid;
        uint64 ask;
        uint64 oraclePx;
        uint160 sqrtPriceX96; // pool slot0
        bool zeroForOne;
        int256 skewPips;
        bool liveOrder;
    }

    struct Result {
        uint24 fee; // pips, without the override flag
        uint8 regime;
        int256 gapPips;
        uint256 spreadPips;
        uint256 basisPips;
        int256 toxicPips;
        int256 feeRaw; // before clamp / regime override
        uint256 refPriceX18;
        uint256 oraclePriceX18;
        uint256 poolPriceX18;
    }

    /// @notice The fee function. See the library NatSpec for the exact steps.
    function quote(Params memory p, uint24 fallbackFee, Market memory m, Inputs memory i)
        internal
        pure
        returns (Result memory r)
    {
        if (!i.readsOk || i.bid == 0 || i.ask < i.bid || i.oraclePx == 0) {
            r.fee = fallbackFee;
            r.regime = Regime.FALLBACK;
            return r;
        }

        uint256 mid = bboMid(i.bid, i.ask);
        r.refPriceX18 = mid * 1e18 / (10 ** (8 - uint256(m.szDecimalsBase)));
        r.oraclePriceX18 = oraclePriceX18(i.oraclePx, m.szDecimalsPerp);
        r.poolPriceX18 = poolPriceX18(i.sqrtPriceX96, m.decimals0, m.decimals1);

        r.gapPips = (int256(r.poolPriceX18) - int256(r.refPriceX18)) * PIPS / int256(r.refPriceX18);
        r.spreadPips = (uint256(i.ask) - uint256(i.bid)) * 1e6 / mid;
        r.basisPips = _absDiff(r.refPriceX18, r.oraclePriceX18) * 1e6 / r.refPriceX18;

        int256 d = i.zeroForOne ? int256(1) : int256(-1);
        int256 t = d * r.gapPips;
        if (t < 0) t = 0;
        r.toxicPips = t;
        int256 inv = d * i.skewPips;

        int256 termGap = int256(uint256(p.alpha)) * t / PIPS;
        int256 termSpread = int256(uint256(p.beta)) * int256(r.spreadPips) / 2e6;
        int256 termInv = int256(uint256(p.gamma)) * inv / PIPS;
        r.feeRaw = int256(uint256(p.baseFee)) + termGap + termSpread + termInv;
        r.fee = clampFee(r.feeRaw, p.minFee, p.maxFee);

        if (r.basisPips > p.basisCap || r.spreadPips > p.spreadCap || t > int256(uint256(p.gapCap))) {
            r.regime = Regime.DISLOCATED;
            r.fee = p.maxFee;
        } else if (_abs(i.skewPips) > p.softBand || i.liveOrder) {
            r.regime = Regime.REBALANCING;
        } else {
            r.regime = Regime.CALM;
        }
    }

    /// @notice clamp(feeRaw, minFee, maxFee). Assumes minFee <= maxFee (enforced on Params).
    function clampFee(int256 feeRaw, uint24 minFee, uint24 maxFee) internal pure returns (uint24) {
        if (feeRaw <= int256(uint256(minFee))) return minFee;
        if (feeRaw >= int256(uint256(maxFee))) return maxFee;
        return uint24(uint256(feeRaw));
    }

    /// @notice (bid + ask) / 2, floored, without uint64 overflow.
    function bboMid(uint64 bid, uint64 ask) internal pure returns (uint256) {
        return (uint256(bid) + uint256(ask)) / 2;
    }

    /// @notice bboMid * 1e18 / 10^(8 - szDecimalsBase).
    function refPriceX18(uint64 bid, uint64 ask, uint8 szDecimalsBase) internal pure returns (uint256) {
        return bboMid(bid, ask) * 1e18 / (10 ** (8 - uint256(szDecimalsBase)));
    }

    /// @notice oraclePx * 1e18 / 10^(6 - szDecimalsPerp).
    function oraclePriceX18(uint64 oraclePx, uint8 szDecimalsPerp) internal pure returns (uint256) {
        return uint256(oraclePx) * 1e18 / (10 ** (6 - uint256(szDecimalsPerp)));
    }

    /// @notice Human quote-per-base price of a v4 pool, 1e18-scaled.
    /// Steps (FullMath.mulDiv floors; cannot overflow for any valid sqrtPriceX96 when
    /// |decimals0 - decimals1| <= 18):
    ///   q = mulDiv(sqrtPriceX96, sqrtPriceX96, 2^64)                    // sqrtP^2 / 2^64
    ///   if decimals0 >= decimals1:
    ///       priceX18 = mulDiv(q, 1e18 * 10^(decimals0 - decimals1), 2^128)
    ///   else:
    ///       priceX18 = mulDiv(q, 1e18, 2^128) / 10^(decimals1 - decimals0)
    function poolPriceX18(uint160 sqrtPriceX96, uint8 decimals0, uint8 decimals1)
        internal
        pure
        returns (uint256)
    {
        uint256 q = FullMath.mulDiv(sqrtPriceX96, sqrtPriceX96, Q64);
        if (decimals0 >= decimals1) {
            return FullMath.mulDiv(q, 1e18 * (10 ** (uint256(decimals0) - uint256(decimals1))), Q128);
        }
        return FullMath.mulDiv(q, 1e18, Q128) / (10 ** (uint256(decimals1) - uint256(decimals0)));
    }

    /// @notice sqrtPriceX96 of the HyperCore reference mid, for v4 math (pool init, NAV, recenter).
    /// raw price (token1 base units per token0 base unit) = bboMid * 10^e with
    /// e = decimals1 - decimals0 - (8 - szDecimalsBase).
    ///   if e < 0: sqrtPriceX96 = sqrt(mulDiv(bboMid, 2^192, 10^-e))
    ///   else:     sqrtPriceX96 = sqrt(bboMid * 10^e) * 2^96
    /// clamped to [MIN_SQRT_PRICE, MAX_SQRT_PRICE - 1]. Math.sqrt floors.
    function refSqrtPriceX96(uint256 mid, uint8 szDecimalsBase, uint8 decimals0, uint8 decimals1)
        internal
        pure
        returns (uint160)
    {
        int256 e = int256(uint256(decimals1)) - int256(uint256(decimals0))
            - (8 - int256(uint256(szDecimalsBase)));
        uint256 s;
        if (e < 0) {
            s = Math.sqrt(FullMath.mulDiv(mid, Q192, 10 ** uint256(-e)));
        } else {
            s = Math.sqrt(mid * (10 ** uint256(e))) << 96;
        }
        if (s < TickMath.MIN_SQRT_PRICE) return TickMath.MIN_SQRT_PRICE;
        if (s >= TickMath.MAX_SQRT_PRICE) return TickMath.MAX_SQRT_PRICE - 1;
        return uint160(s);
    }

    /// @notice Value of `amount0` (currency0 base units) in X18 quote at `priceX18`.
    function value0X18(uint256 amount0, uint256 priceX18, uint8 decimals0) internal pure returns (uint256) {
        return FullMath.mulDiv(amount0, priceX18, 10 ** uint256(decimals0));
    }

    /// @notice Value of `amount1` (currency1 base units) in X18 quote.
    function value1X18(uint256 amount1, uint8 decimals1) internal pure returns (uint256) {
        return FullMath.mulDiv(amount1, 1e18, 10 ** uint256(decimals1));
    }

    /// @notice Vault skew as a 1e6 fraction: (value0 * 1e6 - targetWeight * nav) / nav,
    /// truncated toward zero and clamped to [-1e6, 1e6]; 0 when nav == 0.
    /// > 0 means long base relative to `targetWeight`.
    function skewPips(uint256 value0X18_, uint256 navX18, uint32 targetWeight)
        internal
        pure
        returns (int256 s)
    {
        if (navX18 == 0) return 0;
        s = (int256(value0X18_) * PIPS - int256(uint256(targetWeight)) * int256(navX18)) / int256(navX18);
        if (s > PIPS) s = PIPS;
        if (s < -PIPS) s = -PIPS;
    }

    function _absDiff(uint256 a, uint256 b) private pure returns (uint256) {
        return a >= b ? a - b : b - a;
    }

    function _abs(int256 x) private pure returns (uint256) {
        return x >= 0 ? uint256(x) : uint256(-x);
    }
}
