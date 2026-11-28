// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Vm} from "forge-std/Test.sol";
import {Fixture} from "../utils/Fixture.sol";
import {MockMode, PrecompileMock} from "../utils/Mocks.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {HyperCoreReader} from "../../src/libraries/HyperCoreReader.sol";

/// @notice I1 / I2: no read failure mode, market state or swap makes beforeSwap (or the swap)
/// revert, and every returned fee carries OVERRIDE_FEE_FLAG and stays within the caps.
contract SwapPathFuzzTest is Fixture {
    function setUp() public override {
        super.setUp();
        _seed();
    }

    function _setModes(uint8 mBbo, uint8 mOracle, uint8 mBal) internal {
        PrecompileMock(HyperCoreReader.BBO).setMode(uint8(bound(mBbo, 0, MockMode.COUNT - 1)));
        PrecompileMock(HyperCoreReader.ORACLE_PX).setMode(uint8(bound(mOracle, 0, MockMode.COUNT - 1)));
        PrecompileMock(HyperCoreReader.SPOT_BALANCE).setMode(uint8(bound(mBal, 0, MockMode.COUNT - 1)));
    }

    function testFuzz_beforeSwapNeverRevertsAndSetsOverride(
        uint8 mBbo,
        uint8 mOracle,
        uint8 mBal,
        uint64 bid,
        uint64 ask,
        uint64 oraclePx,
        bool zeroForOne,
        int256 amount
    ) public {
        _setModes(mBbo, mOracle, mBal);
        sim.setMarket(bid, ask, oraclePx);
        vm.prank(address(manager));
        (,, uint24 fee) = hook.beforeSwap(address(this), key, SwapParams(zeroForOne, amount, 0), "");
        assertTrue(fee & LPFeeLibrary.OVERRIDE_FEE_FLAG != 0, "override flag");
        uint24 lpFee = fee & LPFeeLibrary.REMOVE_OVERRIDE_MASK;
        uint24 cap = params.maxFee > bounds.fallbackFee ? params.maxFee : bounds.fallbackFee;
        assertLe(lpFee, cap);
        assertLe(lpFee, bounds.maxFeeCap);
    }

    function testFuzz_realSwapNeverRevertsOnReads(
        uint8 mBbo,
        uint8 mOracle,
        uint8 mBal,
        uint64 bidSeed,
        uint16 spreadPips,
        int16 basisBps,
        bool zeroForOne,
        uint256 amount,
        uint8 rollBlocks
    ) public {
        _setModes(mBbo, mOracle, mBal);
        // plausible-to-wild markets around the seeded price
        uint64 bid = uint64(bound(bidSeed, 1_000_000, 1_000_000_000));
        uint64 ask = uint64(uint256(bid) + uint256(bid) * bound(spreadPips, 0, 50_000) / 1e6);
        int256 orc = int256(uint256(bid) / 100) * (10_000 + int256(bound(basisBps, -2_000, 2_000))) / 10_000;
        sim.setMarket(bid, ask, uint64(uint256(orc)));
        _roll(bound(rollBlocks, 0, 40));
        amount = zeroForOne ? bound(amount, 1e9, 50 ether) : bound(amount, 1e3, 3_000e6);
        vm.recordLogs();
        _swap(zeroForOne, amount);
        (uint24 hookFee, uint24 poolFee) = _feesFromLogs(vm.getRecordedLogs());
        assertEq(hookFee, poolFee);
        assertLe(poolFee, bounds.maxFeeCap);
    }
}
