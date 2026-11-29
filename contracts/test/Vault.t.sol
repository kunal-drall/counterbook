// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Fixture} from "./utils/Fixture.sol";
import {MockMode, PrecompileMock} from "./utils/Mocks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";

import {CounterbookVault} from "../src/CounterbookVault.sol";
import {ICounterbookVault} from "../src/interfaces/ICounterbookVault.sol";
import {Nav, Params, Bounds, VaultConfig} from "../src/interfaces/CounterbookTypes.sol";
import {VaultLib} from "../src/libraries/VaultLib.sol";
import {ParamsLib} from "../src/libraries/ParamsLib.sol";
import {FeeMath} from "../src/libraries/FeeMath.sol";
import {HyperCoreReader} from "../src/libraries/HyperCoreReader.sol";
import {DeployConfig} from "../script/DeployConfig.sol";

/// @notice Vault: shares, guards (I6), async claims, sweep, recenter, performance fee, curator.
contract VaultTest is Fixture {
    uint256 internal constant HYPE_IN = 1000 ether;
    uint256 internal constant USDC_IN = 62_844_500_000; // 62,844.5 USDC

    // ================================================================== deposit

    function test_firstDepositMintsDeadShares() public {
        uint256 shares = _deposit(alice, HYPE_IN, USDC_IN);
        // value = 1000 * 62.8445 + 62,844.5 = 125,689 USDC -> 1 share per quote unit (X18)
        assertEq(shares + vault.DEAD_SHARES(), 125_689e18);
        assertEq(vault.balanceOf(vault.DEAD()), vault.DEAD_SHARES());
        assertApproxEqAbs(vault.pricePerShare(), 1e6, 1); // 1 USDC per share
        (uint256 b, uint256 q) = vault.hodlBasket();
        // basket per 1e18 shares at 50/50: 0.5 USDC of HYPE and 0.5 USDC
        assertEq(q, 0.5e6);
        assertApproxEqRel(b * 628_445 / 1e4, 0.5e18, 1e12);
    }

    function test_secondDepositIsProRata() public {
        _deposit(alice, HYPE_IN, USDC_IN);
        uint256 preview = vault.previewDeposit(10 ether, 628_445_000);
        uint256 ppsBefore = vault.pricePerShare();
        uint256 shares = _deposit(bob, 10 ether, 628_445_000);
        assertEq(shares, preview);
        assertApproxEqRel(shares, 1_256.89e18, 1e12);
        assertGe(vault.pricePerShare(), ppsBefore);
    }

    function test_depositIsProportionalAndRefundsExcess() public {
        _deposit(alice, HYPE_IN, USDC_IN); // composition 1000 HYPE : 62,844.5 USDC
        vm.deal(bob, 60 ether);
        usdc.mint(bob, 10_000e6);
        vm.startPrank(bob);
        usdc.approve(address(vault), type(uint256).max);
        // HYPE is the limiting side: only 628.445 USDC of the 10,000 offered is taken
        (uint256 qShares, uint256 q0, uint256 q1) = vault.quoteDeposit(10 ether, 10_000e6);
        (uint256 shares, uint256 used0, uint256 used1) =
            vault.deposit{value: 10 ether}(10 ether, 10_000e6, 0, bob);
        assertEq(shares, qShares);
        assertEq(used0, q0);
        assertEq(used1, q1);
        assertEq(used0, 10 ether);
        assertApproxEqAbs(used1, 628_445_000, 1);
        assertEq(usdc.balanceOf(bob), 10_000e6 - used1);
        // USDC is the limiting side: the unused HYPE comes back
        uint256 ethBefore = bob.balance;
        (, uint256 u0,) = vault.deposit{value: 50 ether}(50 ether, 62_844_500, 0, bob);
        assertApproxEqAbs(u0, 1 ether, 1e3);
        assertEq(ethBefore - bob.balance, u0);
        // a single-sided deposit into a two-sided vault mints nothing
        vm.expectRevert(CounterbookVault.Slippage.selector);
        vault.deposit{value: 1 ether}(1 ether, 0, 0, bob);
        vm.stopPrank();
    }

    function test_depositRejections() public {
        vm.deal(alice, 2 ether);
        vm.startPrank(alice);
        vm.expectRevert(CounterbookVault.NativeAmountMismatch.selector);
        vault.deposit{value: 1 ether}(2 ether, 0, 0, alice);
        vm.expectRevert(CounterbookVault.ZeroAmount.selector);
        vault.deposit(0, 0, 0, alice);
        vm.expectRevert(CounterbookVault.ZeroAddress.selector);
        vault.deposit{value: 1 ether}(1 ether, 0, 0, address(0));
        vm.expectRevert(CounterbookVault.DepositTooSmall.selector);
        vault.deposit{value: 1e9}(1e9, 0, 0, alice);
        vm.expectRevert(CounterbookVault.Slippage.selector);
        vault.deposit{value: 1 ether}(1 ether, 0, 1_000e18, alice);
        vm.stopPrank();
    }

    function test_nativeExcludedFromNavDuringDeposit() public {
        _deposit(alice, HYPE_IN, USDC_IN);
        uint256 supply = vault.totalSupply();
        // 500 HYPE is half the vault's base: half the supply again. If msg.value were priced into
        // NAV the depositor would get a third instead.
        uint256 shares = _depositRatio(bob, 500 ether);
        assertApproxEqRel(shares, supply / 2, 1e12);
    }

    // ================================================================== guards (I6)

    function _guardedActions() internal returns (bytes[4] memory calls) {
        calls[0] = abi.encodeCall(ICounterbookVault.deposit, (1 ether, 0, 0, alice));
        calls[1] = abi.encodeCall(ICounterbookVault.redeem, (1e18, 0, 0, alice));
        calls[2] = abi.encodeCall(ICounterbookVault.recenter, ());
        calls[3] = abi.encodeCall(ICounterbookVault.crystallize, ());
    }

    function _expectAllRevert(bytes4 err) internal {
        bytes[4] memory calls = _guardedActions();
        for (uint256 i = 0; i < 4; i++) {
            vm.deal(alice, 1 ether);
            vm.prank(alice);
            (bool ok, bytes memory ret) = address(vault).call{value: i == 0 ? 1 ether : 0}(calls[i]);
            assertFalse(ok, "guarded action succeeded");
            assertEq(bytes4(ret), err, "wrong guard error");
        }
    }

    function test_guardsRevertOnEveryReadFailure() public {
        _seed();
        _roll(100_000);
        address[3] memory pcs = [HyperCoreReader.BBO, HyperCoreReader.ORACLE_PX, HyperCoreReader.SPOT_BALANCE];
        for (uint256 a = 0; a < 3; a++) {
            for (uint8 m = 1; m < MockMode.COUNT; m++) {
                if (a == 2 && m == MockMode.ZERO) continue; // a zero balance is a valid read
                PrecompileMock(pcs[a]).setMode(m);
                _expectAllRevert(VaultLib.ReadsFailed.selector);
                PrecompileMock(pcs[a]).setMode(MockMode.NORMAL);
            }
        }
    }

    function _expectReverts(uint256 mask, bytes4 err) internal {
        bytes[4] memory calls = _guardedActions();
        for (uint256 i = 0; i < 4; i++) {
            if (mask & (1 << i) == 0) continue;
            vm.deal(alice, 1 ether);
            vm.prank(alice);
            (bool ok, bytes memory ret) = address(vault).call{value: i == 0 ? 1 ether : 0}(calls[i]);
            assertFalse(ok, "guarded action succeeded");
            assertEq(bytes4(ret), err, "wrong guard error");
        }
    }

    function test_guardsRevertOnBasisSpreadGapTransit() public {
        _seed();
        _roll(100_000);
        sim.setMarket(BID, ASK, 632_000); // basis 57 bp > 50 bp
        _expectAllRevert(VaultLib.BasisTooWide.selector);
        sim.setMarket(62_600_000, 63_000_000, 628_000); // spread 64 bp > 30 bp
        _expectAllRevert(VaultLib.SpreadTooWide.selector);
        sim.setMarket(BID, ASK, ORACLE);
        // gap 60 bp > 50 bp with the pool inside the position: deposit, redeem, crystallize revert;
        // recenter realigns the pool to the reference instead (audit M-3)
        _arbTo(FeeMath.refSqrtPriceX96(FeeMath.bboMid(BID, ASK) * 1006 / 1000, 2, 18, 6));
        _expectReverts(1 | 2 | 8, VaultLib.GapTooWide.selector);
        vault.recenter();
        assertEq(_poolSqrt(), _refSqrt(BID, ASK));
        // a sweep in flight locks deposits and crystallize only; redemptions go through (audit M-2)
        _depositRatio(bob, 2_000 ether);
        vault.sweep();
        assertTrue(vault.inTransit());
        _expectReverts(1 | 8, VaultLib.InTransit.selector);
        vm.prank(alice);
        vault.redeem(1e18, 0, 0, alice);
        // the lock ends when HyperCore shows the credit, before the window's deadline
        _roll(2);
        sim.process();
        (,, uint64 until) = vault.transitState();
        assertLt(_bn(), until);
        assertFalse(vault.inTransit());
        _depositRatio(bob, 1 ether);
    }

    // ================================================================== redeem / claim

    function test_redeemPaysEvmLegsAndRecordsCoreClaim() public {
        uint256 shares = _seed();
        Nav memory n0 = vault.nav();
        uint256 supply = vault.totalSupply();
        uint256 half = shares / 2;
        uint256 eth0 = alice.balance;

        vm.prank(alice);
        (uint256 out0, uint256 out1, uint256 claim0, uint256 claim1) = vault.redeem(half, 0, 0, alice);

        assertEq(alice.balance - eth0, out0);
        assertEq(usdc.balanceOf(alice), out1);
        // the claim is the redeemer's share of the Core float, minus the Core HYPE reserve
        uint256 reserveEvm = uint256(agent.coreHypeReserveWei()) * 1e10;
        assertApproxEqRel(claim0, (n0.core0 - reserveEvm) * half / supply, 1e9);
        assertApproxEqRel(claim1, n0.core1 * half / supply, 1e9);
        // EVM legs are the pool principal + idle share; total value matches NAV share within rounding
        uint256 valueOut =
            FeeMath.value0X18(out0 + claim0, n0.priceX18, 18) + FeeMath.value1X18(out1 + claim1, 6);
        uint256 navShare = FeeMath.value1X18(n0.navQuote, 6) * half / supply;
        assertApproxEqRel(valueOut, navShare, 1e14); // 0.01%: pool principal is taken at the pool price
        (uint256 c0, uint256 c1, bool ready) = vault.claimOf(alice);
        assertEq(c0, claim0);
        assertEq(c1, claim1);
        assertFalse(ready); // the EVM side holds no idle to cover it yet
        Nav memory n1 = vault.nav();
        assertEq(n1.claims0, claim0);
        assertEq(n1.claims1, claim1);
    }

    function test_claimAfterSweepBringsCoreFundsBack() public {
        uint256 shares = _seed();
        vm.prank(alice);
        (,, uint256 claim0, uint256 claim1) = vault.redeem(shares / 4, 0, 0, alice);
        // claims are paid per token as far as EVM balances reach (audit L-3): part of the HYPE now
        vm.prank(alice);
        (uint256 p0, uint256 p1) = vault.claim(alice);
        assertLt(p0, claim0);
        assertLt(p1, claim1);
        (uint256 r0, uint256 r1, bool readyNow) = vault.claimOf(alice);
        assertEq(r0, claim0 - p0);
        assertEq(r1, claim1 - p1);
        assertFalse(readyNow);

        _roll(20);
        vault.sweep(); // action 13 for both tokens, claims shortfall first
        assertTrue(vault.inTransit());
        _roll(5);
        sim.process();
        assertEq(sim.sendAssets(), 2);
        (,, bool ready) = vault.claimOf(alice);
        assertTrue(ready);

        uint256 eth0 = alice.balance;
        uint256 usdc0 = usdc.balanceOf(alice);
        vm.prank(alice);
        (uint256 a0, uint256 a1) = vault.claim(alice);
        assertEq(p0 + a0, claim0);
        assertEq(p1 + a1, claim1);
        assertEq(alice.balance - eth0, a0);
        assertEq(usdc.balanceOf(alice) - usdc0, a1);
        (uint256 c0, uint256 c1,) = vault.claimOf(alice);
        assertEq(c0 + c1, 0);
        vm.prank(alice);
        vm.expectRevert(CounterbookVault.NoClaim.selector);
        vault.claim(alice);
    }

    function test_quoteTransferNeedsCoreHypeReserve() public {
        uint256 shares = _seed();
        vm.prank(alice);
        vault.redeem(shares / 4, 0, 0, alice);
        // all Core HYPE is held (e.g. a resting sell): no HYPE to pay for a USDC transfer, and no
        // free HYPE to send either, so the sweep moves nothing rather than sending a doomed action
        (uint64 hb,) = sim.coreBalance(address(agent), 150);
        sim.setCoreBalance(address(agent), 150, hb, hb);
        _roll(20);
        vm.expectRevert(VaultLib.NothingToSweep.selector);
        vault.sweep();
        assertEq(sim.coreWriter().count(), 0);
        // with HYPE free above the reserve both legs go out, and the reserve stays on Core
        sim.setCoreBalance(address(agent), 150, hb, 0);
        vault.sweep();
        assertEq(sim.coreWriter().count(), 2);
        _roll(5);
        sim.process();
        assertEq(sim.failedSends(), 0);
        (uint64 hb2,) = sim.coreBalance(address(agent), 150);
        assertGe(hb2, agent.coreHypeReserveWei() - sim.transferGasWei());
    }

    function test_redeemSlippageAndZero() public {
        uint256 shares = _seed();
        vm.startPrank(alice);
        vm.expectRevert(CounterbookVault.ZeroAmount.selector);
        vault.redeem(0, 0, 0, alice);
        vm.expectRevert(CounterbookVault.Slippage.selector);
        vault.redeem(shares / 10, 1_000_000 ether, 0, alice);
        vm.stopPrank();
    }

    function test_navConservedAcrossDepositAndRedeem() public {
        uint256 shares = _seed();
        uint256 pps0 = _ppsX18();
        _deposit(bob, 3 ether, 100e6);
        uint256 pps1 = _ppsX18();
        vm.prank(alice);
        vault.redeem(shares / 3, 0, 0, alice);
        uint256 pps2 = _ppsX18();
        // rounding always favors remaining holders: PPS never drops by more than 1 wei per share
        assertGe(pps1 + 1, pps0);
        assertGe(pps2 + 1, pps1);
    }

    function _ppsX18() internal view returns (uint256) {
        Nav memory n = vault.nav();
        uint256 navX18 = FeeMath.value0X18(n.amount0 - n.claims0, n.priceX18, 18)
            + FeeMath.value1X18(n.amount1 - n.claims1, 6);
        return navX18 * 1e18 / vault.totalSupply();
    }

    // ================================================================== sweep / recenter

    function test_sweepFundsCoreFloat() public {
        _deposit(alice, HYPE_IN, USDC_IN);
        vault.sweep();
        // 20% float split 50/50: 200 HYPE and 12,568.9 USDC bridged
        assertEq(vault.inTransit(), true);
        (uint256 t0, uint256 t1,) = vault.transitState();
        assertEq(t0, 200 ether);
        assertEq(t1, 12_568_900_000);
        Nav memory n = vault.nav();
        assertEq(n.transit0, 200 ether);
        uint256 pps0 = vault.pricePerShare();
        _roll(2);
        sim.process();
        // credited: counted once, on HyperCore, while the window is still open (audit L-1)
        n = vault.nav();
        assertEq(n.transit0, 0);
        assertEq(n.transit1, 0);
        assertEq(n.core0, 200 ether);
        assertEq(n.core1, 12_568_900_000);
        assertEq(vault.pricePerShare(), pps0);
        assertFalse(vault.inTransit());
        vm.expectRevert(VaultLib.SweepCooldown.selector);
        vault.sweep();
        _roll(20);
        vm.expectRevert(VaultLib.NothingToSweep.selector);
        vault.sweep();
    }

    function test_recenterCentersRangeAndNeverSwaps() public {
        _deposit(alice, HYPE_IN, USDC_IN);
        uint160 sqrtBefore = _poolSqrt();
        vault.recenter();
        assertEq(_poolSqrt(), sqrtBefore, "recenter moved the pool price");
        (int24 lower, int24 upper, uint128 liq) = vault.position();
        assertGt(liq, 0);
        assertEq(lower % 10, 0);
        assertEq(upper % 10, 0);
        int24 center = TickMath.getTickAtSqrtPrice(_refSqrt(BID, ASK));
        // +-4% is about +-392 ticks
        assertApproxEqAbs(int256(center - lower), 410, 20);
        assertApproxEqAbs(int256(upper - center), 392, 20);
        vm.expectRevert(VaultLib.RecenterCooldown.selector);
        vault.recenter();
        _roll(10);
        vault.recenter();
    }

    function test_recenterKeepsClaimsIdle() public {
        uint256 shares = _seed();
        vm.prank(alice);
        (,, uint256 claim0, uint256 claim1) = vault.redeem(shares / 2, 0, 0, alice);
        // after the sweep brings the claim amounts back, a recenter must not deploy them
        _roll(20);
        vault.sweep();
        _roll(10);
        sim.process();
        vault.recenter();
        assertGe(address(vault).balance + address(agent).balance, claim0);
        assertGe(usdc.balanceOf(address(vault)) + usdc.balanceOf(address(agent)), claim1);
        (,, bool ready) = vault.claimOf(alice);
        assertTrue(ready);
    }

    function test_recenterFundsClaimShortfallFromPosition() public {
        uint256 shares = _seed();
        vm.prank(alice);
        (,, uint256 claim0,) = vault.redeem(shares / 2, 0, 0, alice);
        // HyperCore no longer holds the HYPE (sold), so the pool leg is the only source: a recenter
        // must reserve the claim out of the liquidity it removes instead of redeploying it
        sim.setCoreBalance(address(agent), 150, agent.coreHypeReserveWei(), 0);
        _roll(10);
        vault.recenter();
        assertGe(address(vault).balance, claim0);
        (,, uint128 liq) = vault.position();
        assertGt(liq, 0);
        vm.prank(alice);
        (uint256 a0,) = vault.claim(alice);
        assertEq(a0, claim0);
    }

    // ================================================================== performance fee

    function test_crystallizeNoFeeWithoutOutperformance() public {
        _seed();
        _roll(86_400);
        // HYPE moves 0.4% on HyperCore with no flow through the pool: the LP position (valued at
        // the reference) underperforms HODL, so no fee is due. (|gap| = 0.4% < gapTolerance.)
        sim.setMarket(
            uint64(uint256(BID) * 996 / 1000),
            uint64(uint256(ASK) * 996 / 1000),
            uint64(uint256(ORACLE) * 996 / 1000)
        );
        uint256 supply = vault.totalSupply();
        (uint256 b0, uint256 q0) = vault.hodlBasket();
        assertEq(vault.crystallize(), 0);
        assertEq(vault.totalSupply(), supply);
        (uint256 b1, uint256 q1) = vault.hodlBasket();
        assertEq(b1, b0, "basket unchanged without a fee");
        assertEq(q1, q0);
    }

    function test_gapFeeKeepsStaleValueForLps() public {
        _seed();
        _roll(86_400);
        // HyperCore falls 1% and an arbitrageur realigns the pool. The toxic-gap fee charges the
        // arbitrage roughly the stale value it takes, so the vault beats HODL over the move.
        uint64 bid = uint64(uint256(BID) * 99 / 100);
        uint64 ask = uint64(uint256(ASK) * 99 / 100);
        sim.setMarket(bid, ask, uint64(uint256(ORACLE) * 99 / 100));
        _arbTo(_refSqrt(bid, ask));
        assertGt(vault.crystallize(), 0);
    }

    function test_crystallizeChargesOnFeeIncome() public {
        _seed();
        (uint256 b0, uint256 q0) = vault.hodlBasket();
        // round trips earn LP fees at an unchanged reference price: PPS rises above HODL
        for (uint256 i = 0; i < 5; i++) {
            _swap(true, 300 ether);
            _arbToRef();
        }
        _roll(86_400);
        uint256 supply = vault.totalSupply();
        uint256 feeShares = vault.crystallize();
        assertGt(feeShares, 0);
        assertEq(vault.totalSupply(), supply + feeShares);
        // 10% curator / 5% protocol of the fee shares
        assertApproxEqAbs(vault.balanceOf(protocol) * 3, feeShares, 3);
        assertApproxEqAbs(vault.balanceOf(curator) * 3, feeShares * 2, 3);
        // high-water mark moved: the basket was reset
        (uint256 b1, uint256 q1) = vault.hodlBasket();
        assertTrue(b1 != b0 || q1 != q0);
        // too early for the next one
        vm.expectRevert(CounterbookVault.CrystallizeTooEarly.selector);
        vault.crystallize();
        // and no fee again until PPS beats the new benchmark
        _roll(86_400);
        assertEq(vault.crystallize(), 0);
    }

    // ================================================================== curator

    function test_curatorDelayAndBounds() public {
        Params memory p = DeployConfig.mainnetParams();
        p.baseFee = 800;
        vm.expectRevert(CounterbookVault.NotCurator.selector);
        vault.proposeParams(p);

        Params memory bad = DeployConfig.mainnetParams();
        bad.maxFee = 50_001; // above maxFeeCap
        vm.prank(curator);
        vm.expectRevert(abi.encodeWithSelector(ParamsLib.InvalidParams.selector, uint8(2)));
        vault.proposeParams(bad);
        bad = DeployConfig.mainnetParams();
        bad.gamma = 20_001; // above maxGamma
        vm.prank(curator);
        vm.expectRevert(abi.encodeWithSelector(ParamsLib.InvalidParams.selector, uint8(5)));
        vault.proposeParams(bad);

        vm.prank(curator);
        vm.expectEmit(true, false, false, true, address(vault));
        emit ICounterbookVault.ParamsProposed(keccak256(abi.encode(p)), uint64(_bn() + 86_400));
        vault.proposeParams(p);
        (Params memory pend, uint64 at, bool exists) = vault.pendingParams();
        assertTrue(exists);
        assertEq(at, _bn() + 86_400);
        assertEq(pend.baseFee, 800);

        vm.expectRevert(CounterbookVault.ParamsDelayNotElapsed.selector);
        vault.activateParams();
        _roll(86_399);
        vm.expectRevert(CounterbookVault.ParamsDelayNotElapsed.selector);
        vault.activateParams();
        _roll(1);
        vault.activateParams(); // anyone
        assertEq(vault.params().baseFee, 800);
        assertEq(hook.hookParams().baseFee, 800, "hook copy synced");
        vm.expectRevert(CounterbookVault.NoPendingParams.selector);
        vault.activateParams();
    }

    function test_depositsPausedButRedeemWorks() public {
        uint256 shares = _seed();
        vm.expectRevert(CounterbookVault.NotCurator.selector);
        vault.setDepositsPaused(true);
        vm.prank(curator);
        vault.setDepositsPaused(true);
        assertTrue(vault.depositsPaused());
        vm.deal(bob, 1 ether);
        vm.prank(bob);
        vm.expectRevert(CounterbookVault.DepositsArePaused.selector);
        vault.deposit{value: 1 ether}(1 ether, 0, 0, bob);
        vm.prank(alice);
        (uint256 out0,,,) = vault.redeem(shares / 10, 0, 0, alice);
        assertGt(out0, 0);
    }

    function test_noStrayNativeTransfers() public {
        vm.deal(address(this), 1 ether);
        (bool ok,) = address(vault).call{value: 1 ether}("");
        assertFalse(ok);
    }

    function test_constructorRejectsBadConfig() public {
        VaultConfig memory vc = DeployConfig.mainnetVaultConfig(address(0), protocol);
        vm.expectRevert(CounterbookVault.InvalidConfig.selector);
        new CounterbookVault(
            IPoolManager(address(manager)), address(hook), mandate, vc, bounds, params, "x", "x"
        );
        Bounds memory b = bounds;
        b.maxFeeCap = 200_000;
        vm.expectRevert(ParamsLib.InvalidBounds.selector);
        new CounterbookVault(
            IPoolManager(address(manager)),
            address(hook),
            mandate,
            DeployConfig.mainnetVaultConfig(curator, protocol),
            b,
            params,
            "x",
            "x"
        );
    }
}
