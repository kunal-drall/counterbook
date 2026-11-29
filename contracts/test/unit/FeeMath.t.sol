// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FeeMath} from "../../src/libraries/FeeMath.sol";
import {Params, Regime} from "../../src/interfaces/CounterbookTypes.sol";
import {DeployConfig} from "../../script/DeployConfig.sol";

/// @dev External wrapper so reverts surface as call failures in tests.
contract FeeMathHarness {
    function quote(Params memory p, uint24 fallbackFee, FeeMath.Market memory m, FeeMath.Inputs memory i)
        external
        pure
        returns (FeeMath.Result memory)
    {
        return FeeMath.quote(p, fallbackFee, m, i);
    }

    function poolPriceX18(uint160 sqrtP, uint8 d0, uint8 d1) external pure returns (uint256) {
        return FeeMath.poolPriceX18(sqrtP, d0, d1);
    }
}

contract FeeMathTest is Test {
    FeeMathHarness internal h = new FeeMathHarness();
    string internal json;

    uint64 internal constant BID = 62_844_000;
    uint64 internal constant ASK = 62_845_000;
    uint64 internal constant ORACLE = 628_535;

    function setUp() public {
        json = vm.readFile(string.concat(vm.projectRoot(), "/test/vectors/fee_vectors.json"));
    }

    // ------------------------------------------------------------------ live values (PROTOCOL_DESIGN 4.3)

    function test_liveMainnetUnits() public pure {
        // bbo(10107) = 62_844_000 / 62_845_000 -> $62.844 / $62.845 (scale 10^(8-2) = 1e6)
        assertEq(FeeMath.bboMid(BID, ASK), 62_844_500);
        assertEq(FeeMath.refPriceX18(BID, ASK, 2), 62.8445e18);
        // oraclePx(159) = 628_535 -> $62.8535 (scale 10^(6-2) = 1e4)
        assertEq(FeeMath.oraclePriceX18(ORACLE, 2), 62.8535e18);
    }

    function test_refSqrtPriceX96_pinned() public pure {
        // PROTOCOL_DESIGN 4.3: P_int = 62_845_000 -> sqrtPriceX96 ~ 6.28e23, pinned exactly.
        assertEq(FeeMath.refSqrtPriceX96(62_845_000, 2, 18, 6), 628_079_977_837_517_084_947_467);
        assertEq(FeeMath.refSqrtPriceX96(62_844_500, 2, 18, 6), 628_077_479_304_510_853_325_909);
        // and the pool price at that sqrt reads back as the reference within 1e-18 relative
        uint256 back = FeeMath.poolPriceX18(628_077_479_304_510_853_325_909, 18, 6);
        assertApproxEqRel(back, 62.8445e18, 1e3);
    }

    function test_liveMainnetQuote_calm() public pure {
        FeeMath.Result memory r = FeeMath.quote(
            DeployConfig.mainnetParams(),
            3_000,
            FeeMath.Market(2, 2, 18, 6),
            FeeMath.Inputs(
                true, BID, ASK, ORACLE, FeeMath.refSqrtPriceX96(62_844_500, 2, 18, 6), true, 0, false
            )
        );
        assertEq(r.regime, Regime.CALM);
        assertEq(r.gapPips, 0);
        assertEq(r.spreadPips, 15); // 1000 * 1e6 / 62_844_500
        assertEq(r.basisPips, 143); // |62.8445 - 62.8535| / 62.8445
        assertEq(r.fee, 503); // 500 + 0 + 0.5 * 15 / 2 + 0
    }

    function test_liveTestnetQuote() public pure {
        // bbo(11035) = 155_140_000 / 176_510_000, oraclePx(135) = 1_658_200 (testnet, 2026-11-28)
        Params memory p = DeployConfig.testnetParams();
        FeeMath.Result memory r = FeeMath.quote(
            p,
            3_000,
            FeeMath.Market(2, 2, 18, 6),
            FeeMath.Inputs(
                true,
                155_140_000,
                176_510_000,
                1_658_200,
                FeeMath.refSqrtPriceX96(165_825_000, 2, 18, 6),
                true,
                0,
                false
            )
        );
        assertEq(r.spreadPips, 128_870);
        assertEq(r.regime, Regime.CALM);
        // with mainnet caps the same book is DISLOCATED
        r = FeeMath.quote(
            DeployConfig.mainnetParams(),
            3_000,
            FeeMath.Market(2, 2, 18, 6),
            FeeMath.Inputs(
                true,
                155_140_000,
                176_510_000,
                1_658_200,
                FeeMath.refSqrtPriceX96(165_825_000, 2, 18, 6),
                true,
                0,
                false
            )
        );
        assertEq(r.regime, Regime.DISLOCATED);
        assertEq(r.fee, 10_000);
    }

    // ------------------------------------------------------------------ JSON vectors (shared with packages/sdk)

    function test_feeVectors() public view {
        uint256 n = vm.parseJsonUint(json, ".caseCount");
        assertGt(n, 30);
        for (uint256 i = 0; i < n; i++) {
            string memory k = string.concat(".cases[", vm.toString(i), "]");
            FeeMath.Result memory r =
                h.quote(_params(k), uint24(_u(k, ".fallbackFee")), _market(k), _inputs(k));
            string memory e = string.concat(k, ".expected");
            string memory name = vm.parseJsonString(json, string.concat(k, ".name"));
            assertEq(r.fee, _u(e, ".fee"), name);
            assertEq(r.regime, _u(e, ".regime"), name);
            assertEq(r.gapPips, _i(e, ".gapPips"), name);
            assertEq(r.spreadPips, _u(e, ".spreadPips"), name);
            assertEq(r.basisPips, _u(e, ".basisPips"), name);
            assertEq(r.toxicPips, _i(e, ".toxicPips"), name);
            assertEq(r.feeRaw, _i(e, ".feeRaw"), name);
            assertEq(r.refPriceX18, _u(e, ".refPriceX18"), name);
            assertEq(r.oraclePriceX18, _u(e, ".oraclePriceX18"), name);
            assertEq(r.poolPriceX18, _u(e, ".poolPriceX18"), name);
        }
    }

    function test_skewVectors() public view {
        uint256 n = vm.parseJsonUint(json, ".skewCaseCount");
        for (uint256 i = 0; i < n; i++) {
            string memory k = string.concat(".skewCases[", vm.toString(i), "]");
            int256 s = FeeMath.skewPips(_u(k, ".value0X18"), _u(k, ".navX18"), uint32(_u(k, ".targetWeight")));
            assertEq(s, _i(k, ".expected"));
        }
    }

    function test_refSqrtVectors() public view {
        uint256 n = vm.parseJsonUint(json, ".refSqrtCaseCount");
        for (uint256 i = 0; i < n; i++) {
            string memory k = string.concat(".refSqrtCases[", vm.toString(i), "]");
            uint160 s = FeeMath.refSqrtPriceX96(
                _u(k, ".mid"),
                uint8(_u(k, ".szDecimalsBase")),
                uint8(_u(k, ".decimals0")),
                uint8(_u(k, ".decimals1"))
            );
            assertEq(s, _u(k, ".expected"));
        }
    }

    // ------------------------------------------------------------------ properties

    function test_signedDivisionTruncatesTowardZero() public pure {
        // gap of -0.5 pip truncates to 0, not -1
        uint160 s = FeeMath.refSqrtPriceX96(62_844_500, 2, 18, 6);
        FeeMath.Result memory r = FeeMath.quote(
            DeployConfig.mainnetParams(),
            3_000,
            FeeMath.Market(2, 2, 18, 6),
            FeeMath.Inputs(true, BID, ASK, ORACLE, s - 1, false, 0, false)
        );
        assertEq(r.gapPips, 0);
    }

    function test_clampFee() public pure {
        assertEq(FeeMath.clampFee(-5, 100, 1000), 100);
        assertEq(FeeMath.clampFee(100, 100, 1000), 100);
        assertEq(FeeMath.clampFee(555, 100, 1000), 555);
        assertEq(FeeMath.clampFee(1000, 100, 1000), 1000);
        assertEq(FeeMath.clampFee(type(int256).max, 100, 1000), 1000);
    }

    function test_skewClamp() public pure {
        assertEq(FeeMath.skewPips(10e18, 1e18, 500_000), 1e6);
        assertEq(FeeMath.skewPips(0, 1e18, 500_000), -500_000);
        assertEq(FeeMath.skewPips(1e18, 0, 500_000), 0);
    }

    /// @notice Fee is always within [minFee, maxFee] (or the fallback fee) and never reverts, for
    /// any valid Params and any market input (FeeMath never overflows inside the config ranges).
    function testFuzz_feeWithinBounds(
        uint24 minFee,
        uint24 baseFee,
        uint24 maxFee,
        uint32 alpha,
        uint32 beta,
        uint32 gamma,
        uint64 bid,
        uint64 ask,
        uint64 oraclePx,
        uint160 sqrtP,
        bool zeroForOne,
        int256 skew,
        bool liveOrder,
        bool readsOk
    ) public view {
        Params memory p = DeployConfig.mainnetParams();
        p.maxFee = uint24(bound(maxFee, 1, 100_000));
        p.minFee = uint24(bound(minFee, 0, p.maxFee));
        p.baseFee = uint24(bound(baseFee, p.minFee, p.maxFee));
        p.alpha = uint32(bound(alpha, 0, 10_000_000));
        p.beta = uint32(bound(beta, 0, 10_000_000));
        p.gamma = uint32(bound(gamma, 0, 1_000_000));
        sqrtP = uint160(bound(sqrtP, TickMath.MIN_SQRT_PRICE, TickMath.MAX_SQRT_PRICE - 1));
        skew = bound(skew, -1e6, 1e6);
        FeeMath.Result memory r = h.quote(
            p,
            3_000,
            FeeMath.Market(2, 2, 18, 6),
            FeeMath.Inputs(readsOk, bid, ask, oraclePx, sqrtP, zeroForOne, skew, liveOrder)
        );
        if (r.regime == Regime.FALLBACK) {
            assertEq(r.fee, 3_000);
            assertTrue(!readsOk || bid == 0 || ask < bid || oraclePx == 0);
        } else {
            assertGe(r.fee, p.minFee);
            assertLe(r.fee, p.maxFee);
            if (r.regime == Regime.DISLOCATED) assertEq(r.fee, p.maxFee);
            assertGe(r.toxicPips, 0);
        }
    }

    /// @notice poolPriceX18 never reverts across the full sqrt price range for the allowed decimals.
    function testFuzz_poolPriceNoRevert(uint160 sqrtP, uint8 d0, uint8 d1) public view {
        sqrtP = uint160(bound(sqrtP, TickMath.MIN_SQRT_PRICE, TickMath.MAX_SQRT_PRICE - 1));
        d0 = uint8(bound(d0, 0, 18));
        d1 = uint8(bound(d1, 0, 18));
        h.poolPriceX18(sqrtP, d0, d1);
    }

    /// @notice A higher skew in the trade's direction never lowers the fee (monotone inventory term).
    function testFuzz_inventoryTermMonotone(int256 s1, int256 s2, bool zeroForOne) public pure {
        s1 = bound(s1, -1e6, 1e6);
        s2 = bound(s2, s1, 1e6);
        Params memory p = DeployConfig.mainnetParams();
        uint160 sq = FeeMath.refSqrtPriceX96(62_844_500, 2, 18, 6);
        FeeMath.Result memory a = FeeMath.quote(
            p,
            3_000,
            FeeMath.Market(2, 2, 18, 6),
            FeeMath.Inputs(true, BID, ASK, ORACLE, sq, zeroForOne, s1, false)
        );
        FeeMath.Result memory b = FeeMath.quote(
            p,
            3_000,
            FeeMath.Market(2, 2, 18, 6),
            FeeMath.Inputs(true, BID, ASK, ORACLE, sq, zeroForOne, s2, false)
        );
        if (zeroForOne) assertGe(b.fee, a.fee);
        else assertLe(b.fee, a.fee);
    }

    // ------------------------------------------------------------------ JSON helpers

    function _u(string memory k, string memory f) internal view returns (uint256) {
        return vm.parseUint(vm.parseJsonString(json, string.concat(k, f)));
    }

    function _i(string memory k, string memory f) internal view returns (int256) {
        return vm.parseInt(vm.parseJsonString(json, string.concat(k, f)));
    }

    function _b(string memory k, string memory f) internal view returns (bool) {
        return vm.parseJsonBool(json, string.concat(k, f));
    }

    function _params(string memory k) internal view returns (Params memory p) {
        p = DeployConfig.mainnetParams();
        string memory q = string.concat(k, ".params");
        p.baseFee = uint24(_u(q, ".baseFee"));
        p.minFee = uint24(_u(q, ".minFee"));
        p.maxFee = uint24(_u(q, ".maxFee"));
        p.alpha = uint32(_u(q, ".alpha"));
        p.beta = uint32(_u(q, ".beta"));
        p.gamma = uint32(_u(q, ".gamma"));
        p.softBand = uint32(_u(q, ".softBand"));
        p.basisCap = uint32(_u(q, ".basisCap"));
        p.spreadCap = uint32(_u(q, ".spreadCap"));
        p.gapCap = uint32(_u(q, ".gapCap"));
    }

    function _market(string memory k) internal view returns (FeeMath.Market memory m) {
        string memory q = string.concat(k, ".market");
        m.szDecimalsBase = uint8(_u(q, ".szDecimalsBase"));
        m.szDecimalsPerp = uint8(_u(q, ".szDecimalsPerp"));
        m.decimals0 = uint8(_u(q, ".decimals0"));
        m.decimals1 = uint8(_u(q, ".decimals1"));
    }

    function _inputs(string memory k) internal view returns (FeeMath.Inputs memory i) {
        string memory q = string.concat(k, ".inputs");
        i.readsOk = _b(q, ".readsOk");
        i.bid = uint64(_u(q, ".bid"));
        i.ask = uint64(_u(q, ".ask"));
        i.oraclePx = uint64(_u(q, ".oraclePx"));
        i.sqrtPriceX96 = uint160(_u(q, ".sqrtPriceX96"));
        i.zeroForOne = _b(q, ".zeroForOne");
        i.skewPips = _i(q, ".skewPips");
        i.liveOrder = _b(q, ".liveOrder");
    }
}
