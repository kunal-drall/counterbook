// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {HyperCoreReader} from "../../src/libraries/HyperCoreReader.sol";
import {BboMock, PxMock, SpotBalanceMock, UserExistsMock, MockMode, PrecompileMock} from "../utils/Mocks.sol";

contract ReaderHarness {
    function bbo(uint32 a) external view returns (bool, uint64, uint64) {
        return HyperCoreReader.bbo(a);
    }

    function oraclePx(uint32 i) external view returns (bool, uint64) {
        return HyperCoreReader.oraclePx(i);
    }

    function spotPx(uint32 i) external view returns (bool, uint64) {
        return HyperCoreReader.spotPx(i);
    }

    function spotBalance(address u, uint64 t) external view returns (bool ok, uint64 total, uint64 hold) {
        (ok, total, hold,) = HyperCoreReader.spotBalance(u, t);
    }

    function exists(address u) external view returns (bool, bool) {
        return HyperCoreReader.coreUserExists(u);
    }

    function bboGas(uint32 a) external view returns (uint256 used) {
        uint256 g = gasleft();
        HyperCoreReader.bbo(a);
        used = g - gasleft();
    }
}

/// @notice HyperCoreReader against every mock failure mode. A read never reverts; it returns
/// ok == false for: revert, empty data, all gas burned, zero price, wrong length, oversized word.
contract HyperCoreReaderTest is Test {
    ReaderHarness internal r = new ReaderHarness();
    BboMock internal bbo = BboMock(HyperCoreReader.BBO);
    PxMock internal oracle = PxMock(HyperCoreReader.ORACLE_PX);
    PxMock internal spot = PxMock(HyperCoreReader.SPOT_PX);
    SpotBalanceMock internal bal = SpotBalanceMock(HyperCoreReader.SPOT_BALANCE);
    UserExistsMock internal ex = UserExistsMock(HyperCoreReader.CORE_USER_EXISTS);
    address internal user = makeAddr("user");

    function setUp() public {
        vm.etch(address(bbo), type(BboMock).runtimeCode);
        vm.etch(address(oracle), type(PxMock).runtimeCode);
        vm.etch(address(spot), type(PxMock).runtimeCode);
        vm.etch(address(bal), type(SpotBalanceMock).runtimeCode);
        vm.etch(address(ex), type(UserExistsMock).runtimeCode);
        bbo.setBbo(10107, 62_844_000, 62_845_000);
        oracle.setPx(159, 628_535);
        spot.setPx(107, 62_844_500);
        bal.setBalance(user, 150, 5e8, 1e8);
        ex.setExists(user, true);
    }

    function test_normalReads() public view {
        (bool ok, uint64 bid, uint64 ask) = r.bbo(10107);
        assertTrue(ok);
        assertEq(bid, 62_844_000);
        assertEq(ask, 62_845_000);
        (bool ok2, uint64 px) = r.oraclePx(159);
        assertTrue(ok2);
        assertEq(px, 628_535);
        (bool ok3, uint64 spx) = r.spotPx(107);
        assertTrue(ok3);
        assertEq(spx, 62_844_500);
        (bool ok4, uint64 total, uint64 hold) = r.spotBalance(user, 150);
        assertTrue(ok4);
        assertEq(total, 5e8);
        assertEq(hold, 1e8);
        (bool ok5, bool e) = r.exists(user);
        assertTrue(ok5 && e);
    }

    function test_zeroBalanceAndMissingUserAreValid() public {
        (bool ok, uint64 total,) = r.spotBalance(makeAddr("nobody"), 150);
        assertTrue(ok);
        assertEq(total, 0);
        (bool ok2, bool e) = r.exists(makeAddr("nobody"));
        assertTrue(ok2);
        assertFalse(e);
    }

    function test_unsetPriceIsFailure() public view {
        (bool ok,,) = r.bbo(99);
        assertFalse(ok);
        (bool ok2,) = r.oraclePx(99);
        assertFalse(ok2);
    }

    function test_crossedBookIsFailure() public {
        bbo.setBbo(10107, 62_845_000, 62_844_000);
        (bool ok,,) = r.bbo(10107);
        assertFalse(ok);
    }

    function test_allFailureModes() public {
        for (uint8 m = 1; m < MockMode.COUNT; m++) {
            _setAll(m);
            (bool okB, uint64 bid, uint64 ask) = r.bbo(10107);
            assertFalse(okB, "bbo");
            assertEq(bid, 0);
            assertEq(ask, 0);
            (bool okO, uint64 px) = r.oraclePx(159);
            assertFalse(okO, "oracle");
            assertEq(px, 0);
            (bool okS,) = r.spotPx(107);
            assertFalse(okS, "spotPx");
            (bool okBal,,) = r.spotBalance(user, 150);
            (bool okE, bool e) = r.exists(user);
            if (m == MockMode.ZERO) {
                // zero balance / non-existent account are legitimate values
                assertTrue(okBal, "balance zero");
                assertTrue(okE, "exists zero");
                assertFalse(e);
            } else {
                assertFalse(okBal, "balance");
                assertFalse(okE, "exists");
            }
        }
    }

    /// @notice A gas-burning precompile costs the caller at most READ_GAS (+ call overhead).
    function test_gasBurnIsCapped() public {
        bbo.setMode(MockMode.GAS_BURN);
        uint256 used = r.bboGas(10107);
        assertLt(used, HyperCoreReader.READ_GAS + 5_000);
        assertGe(used, HyperCoreReader.READ_GAS);
    }

    /// @notice Random return data never makes a read revert.
    function testFuzz_neverReverts(uint8 mode, uint32 asset) public {
        mode = uint8(bound(mode, 0, MockMode.COUNT - 1));
        _setAll(mode);
        r.bbo(asset);
        r.oraclePx(asset);
        r.spotPx(asset);
        r.spotBalance(user, uint64(asset));
        r.exists(user);
    }

    function _setAll(uint8 m) internal {
        PrecompileMock(address(bbo)).setMode(m);
        PrecompileMock(address(oracle)).setMode(m);
        PrecompileMock(address(spot)).setMode(m);
        PrecompileMock(address(bal)).setMode(m);
        PrecompileMock(address(ex)).setMode(m);
    }
}
