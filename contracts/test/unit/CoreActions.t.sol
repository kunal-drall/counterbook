// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {CoreActions} from "../../src/libraries/CoreActions.sol";
import {PxRules} from "../../src/libraries/PxRules.sol";
import {Mandate} from "../../src/libraries/Mandate.sol";
import {ParamsLib} from "../../src/libraries/ParamsLib.sol";
import {Params, Bounds, MandateConfig} from "../../src/interfaces/CounterbookTypes.sol";
import {DeployConfig} from "../../script/DeployConfig.sol";

contract LibHarness {
    function validateMandate(MandateConfig memory c) external pure {
        Mandate.validate(c);
    }

    function validateParams(Params memory p, Bounds memory b) external pure {
        ParamsLib.validate(p, b);
    }

    function validateBounds(Bounds memory b) external pure {
        ParamsLib.validateBounds(b);
    }
}

/// @notice Byte layout of CoreWriter actions (docs, 2026-11-28): 0x01 | uint24 action id (big
/// endian) | abi.encode(args). Cross-checked against hyper-evm-lib's CoreWriterLib encoding
/// `abi.encodePacked(uint8(1), uint24 id, abi.encode(...))`.
contract CoreActionsTest is Test {
    function test_limitOrderLayout() public pure {
        bytes memory a = CoreActions.limitOrder(10107, true, 6_284_500_000, 1e8, false, 1, 0x1234);
        assertEq(a.length, 4 + 7 * 32);
        assertEq(uint8(a[0]), 0x01);
        assertEq(uint8(a[1]), 0x00);
        assertEq(uint8(a[2]), 0x00);
        assertEq(uint8(a[3]), 0x01);
        bytes memory expected = abi.encodePacked(
            uint8(1),
            uint24(1),
            abi.encode(
                uint32(10107), true, uint64(6_284_500_000), uint64(1e8), false, uint8(1), uint128(0x1234)
            )
        );
        assertEq(a, expected);
        // exact bytes for one order, written out by hand
        assertEq(
            a,
            hex"01000001" hex"000000000000000000000000000000000000000000000000000000000000277b" // asset 10107
            hex"0000000000000000000000000000000000000000000000000000000000000001" // isBuy
            hex"000000000000000000000000000000000000000000000000000000017695dc20" // limitPx 6_284_500_000
            hex"0000000000000000000000000000000000000000000000000000000005f5e100" // sz 1e8
            hex"0000000000000000000000000000000000000000000000000000000000000000" // reduceOnly
            hex"0000000000000000000000000000000000000000000000000000000000000001" // tif ALO
            hex"0000000000000000000000000000000000000000000000000000000000001234" // cloid
        );
    }

    function test_cancelByCloidLayout() public pure {
        bytes memory a = CoreActions.cancelByCloid(10107, 0xabc);
        assertEq(a, abi.encodePacked(uint8(1), uint24(11), abi.encode(uint32(10107), uint128(0xabc))));
        assertEq(uint8(a[3]), 11);
        assertEq(a.length, 4 + 64);
    }

    function test_sendAssetLayout() public pure {
        bytes memory a = CoreActions.sendAsset(
            0x2000000000000000000000000000000000000000,
            address(0),
            type(uint32).max,
            type(uint32).max,
            0,
            12_345e2
        );
        // hyper-evm-lib CoreWriterLib.sendAsset encoding
        assertEq(
            a,
            abi.encodePacked(
                uint8(1),
                uint24(13),
                abi.encode(
                    address(0x2000000000000000000000000000000000000000),
                    address(0),
                    type(uint32).max,
                    type(uint32).max,
                    uint64(0),
                    uint64(12_345e2)
                )
            )
        );
        assertEq(uint8(a[3]), 13);
        assertEq(a.length, 4 + 6 * 32);
    }

    function testFuzz_layout(uint32 asset, bool isBuy, uint64 px, uint64 sz, uint8 tif, uint128 cloid)
        public
        pure
    {
        bytes memory a = CoreActions.limitOrder(asset, isBuy, px, sz, false, tif, cloid);
        assertEq(
            a, abi.encodePacked(uint8(1), uint24(1), abi.encode(asset, isBuy, px, sz, false, tif, cloid))
        );
    }
}

/// @notice Spot tick / lot rules (hyperliquid.gitbook.io, tick and lot size).
contract PxRulesTest is Test {
    function test_tickSizeHype() public pure {
        // HYPE szDecimals 2 -> max 6 decimals; 5 significant figures.
        assertEq(PxRules.tickSize(6_284_500_000, 2), 100_000); // $62.845: 0.001
        assertEq(PxRules.tickSize(628_450_000, 2), 10_000); // $6.2845: 0.0001
        assertEq(PxRules.tickSize(62_845_000, 2), 1_000); // $0.62845: 0.00001
        assertEq(PxRules.tickSize(6_284_500, 2), 100); // $0.062845: capped by 6 decimals
        assertEq(PxRules.tickSize(628_450_000_000, 2), 10_000_000); // $6284.5: 0.1
        assertEq(PxRules.tickSize(10_000_000_000_000, 2), 1e8); // $100000: integer prices always allowed
        assertEq(PxRules.tickSize(1e18, 2), 1e8);
        assertEq(PxRules.tickSize(17_651_000_000, 2), 1_000_000); // testnet ask $176.51: 0.01
    }

    function test_roundPx() public pure {
        assertEq(PxRules.roundPx(6_284_512_345, 2, false), 6_284_500_000);
        assertEq(PxRules.roundPx(6_284_512_345, 2, true), 6_284_600_000);
        assertEq(PxRules.roundPx(6_284_500_000, 2, true), 6_284_500_000);
        assertEq(PxRules.roundPx(9_999_950_000, 2, true), 10_000_000_000); // crosses a digit, still valid
        assertTrue(PxRules.isValidPx(10_000_000_000, 2));
        assertFalse(PxRules.isValidPx(6_284_512_345, 2));
        assertFalse(PxRules.isValidPx(0, 2));
    }

    function test_lotAndNotional() public pure {
        assertEq(PxRules.lotSize(2), 1e6); // 0.01 HYPE
        assertEq(PxRules.roundSzDown(4_022_123_456, 2), 4_022_000_000);
        assertTrue(PxRules.isValidSz(1e6, 2));
        assertFalse(PxRules.isValidSz(1e6 + 1, 2));
        assertFalse(PxRules.isValidSz(0, 2));
        // 10 USDC minimum: 0.16 HYPE at $62.845 = 10.055 USDC passes, 0.15 HYPE fails
        assertTrue(PxRules.meetsMinNotional(6_284_500_000, 16_000_000));
        assertFalse(PxRules.meetsMinNotional(6_284_500_000, 15_000_000));
    }

    function testFuzz_roundPxValidAndDirectional(uint64 px, bool up) public pure {
        // below one minimum tick (10^szDecimals) a price rounds down to 0, which callers reject
        vm.assume(px >= 100);
        uint256 r = PxRules.roundPx(px, 2, up);
        assertTrue(PxRules.isValidPx(r, 2));
        if (up) assertGe(r, px);
        else assertLe(r, px);
        // at most one tick away
        assertLe(up ? r - px : px - r, PxRules.tickSize(px, 2) + PxRules.tickSize(r, 2));
    }
}

/// @notice Unit conversions and config validation.
contract MandateAndParamsTest is Test {
    LibHarness internal h = new LibHarness();

    function test_coreToEvm() public pure {
        // HYPE: weiDecimals 8 -> EVM 18: * 1e10
        assertEq(Mandate.coreToEvm(5e8, 8, 18), 5 ether);
        // USDC: weiDecimals 8 -> EVM 6: / 100
        assertEq(Mandate.coreToEvm(12_345_678_901, 8, 6), 123_456_789);
    }

    function test_evmToCoreFloor() public pure {
        (uint256 used, uint256 w) = Mandate.evmToCoreFloor(1.5e10 + 7, 8, 18);
        assertEq(w, 1);
        assertEq(used, 1e10);
        (used, w) = Mandate.evmToCoreFloor(123_456_789, 8, 6);
        assertEq(w, 12_345_678_900);
        assertEq(used, 123_456_789);
        assertEq(Mandate.coreWeiFloor(12_345_678_901, 8, 6), 12_345_678_900);
        assertEq(Mandate.coreWeiFloor(12_345, 8, 18), 12_345);
    }

    function test_systemAddresses() public pure {
        MandateConfig memory m = DeployConfig.mainnetMandate();
        assertEq(Mandate.quoteSystemAddress(m), 0x2000000000000000000000000000000000000000);
        m.coreTokenQuote = 7;
        assertEq(Mandate.quoteSystemAddress(m), 0x2000000000000000000000000000000000000007);
        assertEq(Mandate.HYPE_SYSTEM, 0x2222222222222222222222222222222222222222);
    }

    function test_presetsValidate() public view {
        h.validateMandate(DeployConfig.mainnetMandate());
        h.validateMandate(DeployConfig.testnetMandate());
        h.validateBounds(DeployConfig.mainnetBounds());
        h.validateBounds(DeployConfig.testnetBounds());
        h.validateParams(DeployConfig.mainnetParams(), DeployConfig.mainnetBounds());
        h.validateParams(DeployConfig.testnetParams(), DeployConfig.testnetBounds());
    }

    function test_mandateRejects() public {
        MandateConfig memory m = DeployConfig.mainnetMandate();
        m.spotAsset = 10_108;
        vm.expectRevert(Mandate.InvalidMandate.selector);
        h.validateMandate(m);
        m = DeployConfig.mainnetMandate();
        m.szDecimalsBase = 7;
        vm.expectRevert(Mandate.InvalidMandate.selector);
        h.validateMandate(m);
        m = DeployConfig.mainnetMandate();
        m.decimals1 = 5; // |18 - 5| > 12
        vm.expectRevert(Mandate.InvalidMandate.selector);
        h.validateMandate(m);
        m = DeployConfig.mainnetMandate();
        m.tickSpacing = 0;
        vm.expectRevert(Mandate.InvalidMandate.selector);
        h.validateMandate(m);
    }

    function test_paramsRejectEachField() public {
        Bounds memory b = DeployConfig.mainnetBounds();
        for (uint8 f = 0; f < 18; f++) {
            if (f == 1) continue; // minFee > maxFee is always caught by the baseFee check (field 0)
            Params memory p = DeployConfig.mainnetParams();
            if (f == 0) p.baseFee = p.maxFee + 1;
            if (f == 2) (p.baseFee, p.maxFee) = (p.minFee, b.maxFeeCap + 1);
            if (f == 3) p.alpha = b.maxAlpha + 1;
            if (f == 4) p.beta = b.maxBeta + 1;
            if (f == 5) p.gamma = b.maxGamma + 1;
            if (f == 6) p.targetWeight = 199_999;
            if (f == 7) p.rangeHalfWidth = 4_999;
            if (f == 8) p.softBand = p.hardBand + 1;
            if (f == 9) (p.softBand, p.hardBand) = (300_001, 300_001);
            if (f == 10) p.coreFloatTarget = b.maxCoreFloat + 1;
            if (f == 11) p.maxOrderFraction = b.maxOrderFraction + 1;
            if (f == 12) p.offsetTicks = 1_001;
            if (f == 13) p.ttlBlocks = 0;
            if (f == 14) p.cooldownBlocks = b.minCooldownBlocks - 1;
            if (f == 15) p.basisCap = 0;
            if (f == 16) p.spreadCap = 1_000_001;
            if (f == 17) p.gapCap = 0;
            vm.expectRevert(abi.encodeWithSelector(ParamsLib.InvalidParams.selector, f));
            h.validateParams(p, b);
        }
        // minFee above maxFee
        Params memory q = DeployConfig.mainnetParams();
        q.minFee = q.maxFee + 1;
        vm.expectRevert(abi.encodeWithSelector(ParamsLib.InvalidParams.selector, uint8(0)));
        h.validateParams(q, b);
    }

    function test_boundsRejects() public {
        Bounds memory b = DeployConfig.mainnetBounds();
        b.maxFeeCap = 100_001;
        vm.expectRevert(ParamsLib.InvalidBounds.selector);
        h.validateBounds(b);
        b = DeployConfig.mainnetBounds();
        b.fallbackFee = b.maxFeeCap + 1;
        vm.expectRevert(ParamsLib.InvalidBounds.selector);
        h.validateBounds(b);
        b = DeployConfig.mainnetBounds();
        b.protocolPerfFee = 50_001;
        vm.expectRevert(ParamsLib.InvalidBounds.selector);
        h.validateBounds(b);
        b = DeployConfig.mainnetBounds();
        b.curatorPerfFee = 150_001; // protocol + curator > maxPerfFee
        vm.expectRevert(ParamsLib.InvalidBounds.selector);
        h.validateBounds(b);
        b = DeployConfig.mainnetBounds();
        b.minCooldownBlocks = 0;
        vm.expectRevert(ParamsLib.InvalidBounds.selector);
        h.validateBounds(b);
    }
}
