// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Fixture} from "../utils/Fixture.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {ICounterbookHook} from "../../src/interfaces/ICounterbookHook.sol";
import {CounterbookVault} from "../../src/CounterbookVault.sol";
import {Nav, Params} from "../../src/interfaces/CounterbookTypes.sol";
import {VaultLib} from "../../src/libraries/VaultLib.sol";
import {FeeMath} from "../../src/libraries/FeeMath.sol";
import {CoreActions} from "../../src/libraries/CoreActions.sol";

/// @notice Regression tests for the independent audit (2026-11-29). Each F-test is the auditor's
/// proof of concept with its assertion turned around: it passed before the fix and fails after.
contract AuditRegressionTest is Fixture {
    address internal carol = makeAddr("carol");
    address internal mallory = makeAddr("mallory");

    function _moveRef(uint256 num, uint256 den) internal returns (uint64 bid, uint64 ask) {
        bid = uint64(uint256(BID) * num / den);
        ask = uint64(uint256(ASK) * num / den);
        sim.setMarket(bid, ask, uint64(uint256(ORACLE) * num / den));
        _arbTo(_refSqrt(bid, ask));
    }

    function _value(Nav memory n, uint256 a0, uint256 a1) internal pure returns (uint256) {
        return FeeMath.value0X18(a0, n.priceX18, 18) + FeeMath.value1X18(a1, 6);
    }

    function _navX18(Nav memory n) internal pure returns (uint256) {
        return FeeMath.value1X18(n.navQuote, 6);
    }

    function _freePush(int24 ticks) internal {
        uint160 target = TickMath.getSqrtPriceAtTick(TickMath.getTickAtSqrtPrice(_poolSqrt()) + ticks);
        usdc.mint(address(this), 1);
        swapRouter.swap(
            key,
            SwapParams({zeroForOne: false, amountSpecified: -1, sqrtPriceLimitX96: target}),
            PoolSwapTest.TestSettings({takeClaims: false, settleUsingBurn: false}),
            ""
        );
    }

    // ------------------------------------------------------------------ H-1

    /// @notice A redeemer bears its share of a claims deficit (Core HYPE owed to claimants was sold
    /// by a resting maker order); the remaining holders are not diluted.
    function test_F1_deficitChargedToRedeemer() public {
        _deposit(alice, 1000 ether, 62_844_500_000);
        uint256 bobShares = _deposit(bob, 50 ether, 3_142_225_000);
        uint256 carolShares = _deposit(carol, 50 ether, 3_142_225_000);
        vault.sweep();
        _roll(5);
        sim.process();
        vault.recenter();

        _moveRef(99, 100);
        _roll(20);
        hook.poke();
        ICounterbookHook.LiveOrder memory lo = hook.liveOrder();
        assertTrue(lo.cloid != 0 && !lo.isBuy, "sell order");
        _roll(2);
        sim.process();

        uint256 aliceShares = vault.balanceOf(alice);
        vm.prank(alice);
        vault.redeem(aliceShares, 0, 0, alice);
        sim.fillCloid(lo.cloid);
        Nav memory n = vault.nav();
        assertGt(n.claims0, n.core0 + n.evm0, "deficit state: claims0 > core0 + idle0");

        uint256 supply = vault.totalSupply();
        uint256 bobFair = _navX18(n) * bobShares / supply;
        uint256 carolBefore = _navX18(n) * carolShares / supply;
        vm.prank(bob);
        (uint256 o0, uint256 o1, uint256 c0, uint256 c1) = vault.redeem(bobShares, 0, 0, bob);
        uint256 bobGot = _value(n, o0 + c0, o1 + c1);
        uint256 carolAfter = _navX18(vault.nav()) * carolShares / vault.totalSupply();
        assertLe(bobGot, bobFair * 10_001 / 10_000, "bob overpaid");
        assertGe(carolAfter, carolBefore * 9_999 / 10_000, "carol diluted");
    }

    /// @notice New orders never spend Core balances owed to claimants beyond EVM idle.
    function test_H1_ordersSkipClaimOwedBalances() public {
        uint256 shares = _seed();
        _moveRef(99, 100); // long base: the loop wants to sell HYPE on Core
        vm.prank(alice);
        vault.redeem(shares * 95 / 100, 0, 0, alice); // claims ~95% of Core HYPE
        _roll(20);
        hook.poke();
        ICounterbookHook.LiveOrder memory lo = hook.liveOrder();
        Nav memory n = vault.nav();
        uint256 owed = n.claims0 > n.evm0 ? n.claims0 - n.evm0 : 0;
        uint256 sellable = n.core0 - n.coreHold0 - owed - uint256(agent.coreHypeReserveWei()) * 1e10;
        if (lo.cloid != 0) assertLe(uint256(lo.sz) * 1e10, sellable);
    }

    // ------------------------------------------------------------------ M-1

    /// @notice Deposits are proportional: a deposit followed by a redemption gives back the same
    /// basket (minus rounding), never a trade at the reference mid. Single-sided deposits mint 0.
    function test_F2_depositRedeemIsNotASwap() public {
        _seed();
        vm.deal(mallory, 20_000 ether);
        usdc.mint(mallory, 20_000e6);
        vm.startPrank(mallory);
        usdc.approve(address(vault), type(uint256).max);
        vm.expectRevert(CounterbookVault.Slippage.selector);
        vault.deposit(0, 20_000e6, 0, mallory);
        (uint256 shares, uint256 used0, uint256 used1) =
            vault.deposit{value: 1_000 ether}(1_000 ether, 20_000e6, 0, mallory);
        (uint256 o0, uint256 o1, uint256 c0, uint256 c1) = vault.redeem(shares, 0, 0, mallory);
        vm.stopPrank();
        assertLe(o0 + c0, used0, "no extra HYPE");
        assertLe(o1 + c1, used1, "no extra USDC");
        Nav memory n = vault.nav();
        assertLe(_value(n, o0 + c0, o1 + c1), _value(n, used0, used1));
        assertApproxEqRel(o0 + c0, used0, 1e14);
        assertApproxEqRel(o1 + c1, used1, 1e14);
    }

    // ------------------------------------------------------------------ M-2

    /// @notice Dust redemptions plus permissionless sweeps can't lock redemptions at all, and lock
    /// deposits only while a transfer is visibly in flight, at most once per sweep cooldown.
    function test_F3_transitLockGriefingBounded() public {
        _seed();
        _deposit(mallory, 1 ether, 62_844_500);
        _roll(10);
        vault.recenter();
        uint256 lockedBlocks;
        uint256 totalBlocks;
        for (uint256 b = 0; b < 80; b++) {
            totalBlocks++;
            uint256 sh = _sharesToForcePull();
            if (sh != 0 && sh <= vault.balanceOf(mallory)) {
                vm.startPrank(mallory);
                vault.redeem(sh, 0, 0, mallory);
                try vault.sweep() {} catch {}
                vm.stopPrank();
            }
            vm.deal(bob, 1 ether);
            vm.prank(bob);
            (bool ok, bytes memory ret) =
                address(vault).call{value: 1 ether}(abi.encodeCall(vault.deposit, (1 ether, 100e6, 0, bob)));
            if (!ok && bytes4(ret) == VaultLib.InTransit.selector) lockedBlocks++;
            // redemptions are never locked by a transfer in flight
            vm.prank(alice);
            (bool okR, bytes memory retR) =
                address(vault).call(abi.encodeCall(vault.redeem, (1e15, 0, 0, alice)));
            assertTrue(okR || bytes4(retR) != VaultLib.InTransit.selector, "redeem locked");
            _roll(1);
            sim.process();
        }
        // one sweep per 20 blocks, each visibly in flight for ~2 blocks
        assertLe(lockedBlocks * 5, totalBlocks, "deposits locked more than 20% of blocks");
    }

    function _sharesToForcePull() internal view returns (uint256) {
        Nav memory n = vault.nav();
        if (n.core0 == 0 || n.core1 == 0) return 0;
        (uint256 cl0, uint256 cl1) = vault.claimsOutstanding();
        uint256 idle0 = address(vault).balance + address(agent).balance;
        uint256 idle1 = usdc.balanceOf(address(vault)) + usdc.balanceOf(address(agent));
        uint256 s0 = idle0 > cl0 ? idle0 - cl0 : 0;
        uint256 s1 = idle1 > cl1 ? idle1 - cl1 : 0;
        uint256 f0 = vault.totalSupply() * (s0 + 2e10) / n.core0 + 1;
        uint256 f1 = vault.totalSupply() * (s1 + 2) / n.core1 + 1;
        return f0 < f1 ? f0 : f1;
    }

    // ------------------------------------------------------------------ M-3

    /// @notice A free price move on the empty pool no longer blocks the first deposit, and recenter
    /// moves the pool back to the reference.
    function test_F4_emptyPoolFreeMoveDoesNotBlock() public {
        _freePush(2_000);
        assertTrue(_poolSqrt() != _refSqrt(BID, ASK));
        _deposit(alice, 10 ether, 628_445_000);
        vault.recenter();
        assertEq(_poolSqrt(), _refSqrt(BID, ASK));
        (,, uint128 liq) = vault.position();
        assertGt(liq, 0);
    }

    /// @notice With the reference outside the range, a recenter keeps liquidity in the pool, and a
    /// free move of the pool on that same side doesn't block redemptions.
    function test_F4b_recenterKeepsLiquidity() public {
        uint256 shares = _seed();
        _moveRef(106, 100); // +6%: above the +-4% range, position all USDC
        vm.prank(alice);
        vault.redeem(shares / 2, 0, 0, alice);
        // pool and reference both above the range: the pool price can't change the position's
        // composition, so the gap guard does not apply
        _freePush(2_000);
        uint256 rest = vault.balanceOf(alice);
        vm.prank(alice);
        vault.redeem(rest / 10, 0, 0, alice);
        _roll(10);
        vault.recenter();
        (,, uint128 liq) = vault.position();
        assertGt(liq, 0, "pool left empty");
        uint64 bid = uint64(uint256(BID) * 106 / 100);
        uint64 ask = uint64(uint256(ASK) * 106 / 100);
        assertEq(_poolSqrt(), _refSqrt(bid, ask));
    }

    // ------------------------------------------------------------------ L-1

    /// @notice Once the EVM -> Core credit lands, NAV counts it once: pricePerShare and the hook's
    /// cache are not inflated during the window.
    function test_F5_noTransitDoubleCount() public {
        _deposit(alice, 1000 ether, 62_844_500_000);
        uint256 pps0 = vault.pricePerShare();
        vault.sweep();
        assertEq(vault.pricePerShare(), pps0, "in flight");
        _roll(2);
        sim.process(); // credit lands while the window is open
        (,, uint64 until) = vault.transitState();
        assertLt(_bn(), until);
        assertEq(vault.pricePerShare(), pps0, "landed");
        hook.poke();
        (uint256 e0, uint256 e1,,,) = hook.cachedInventory();
        Nav memory n = vault.nav();
        assertEq(e0, n.amount0 - n.claims0);
        assertEq(e1, n.amount1 - n.claims1);
        assertEq(n.amount0, 1000 ether);
    }

    // ------------------------------------------------------------------ L-2

    /// @notice A targetWeight change re-splits the HODL benchmark at the new weight (value kept), so
    /// the curator is not paid for the new directional exposure.
    function test_F6_noFeeOnWeightChange() public {
        _seed();
        Params memory p = vault.params();
        p.targetWeight = 800_000;
        vm.prank(curator);
        vault.proposeParams(p);
        _roll(86_400);
        (uint256 b0, uint256 q0) = vault.hodlBasket();
        uint256 px = vault.nav().priceX18;
        uint256 benchBefore = b0 * px / 1e18 + q0 * 1e12;
        vault.activateParams();
        (uint256 b1, uint256 q1) = vault.hodlBasket();
        uint256 benchAfter = b1 * px / 1e18 + q1 * 1e12;
        // kept up to the basket's upward rounding (1e-6 USDC per share; rounds against the curator)
        assertGe(benchAfter, benchBefore);
        assertApproxEqRel(benchAfter, benchBefore, 1e13, "benchmark value kept");
        assertApproxEqAbs(b1 * px / 1e18 * 1e6 / benchAfter, 800_000, 2, "at the new weight");
        // the fast loop moves the vault toward 80% HYPE
        for (uint256 i = 0; i < 40; i++) {
            _roll(11);
            hook.poke();
            _roll(2);
            sim.process();
            ICounterbookHook.LiveOrder memory lo = hook.liveOrder();
            if (lo.cloid != 0 && sim.findOrder(lo.cloid) != type(uint256).max) sim.fillCloid(lo.cloid);
            _roll(20);
            try vault.sweep() {
                _roll(5);
                sim.process();
            } catch {}
            if (vault.nav().skew > -20_000) break;
        }
        _moveRef(103, 100); // HYPE +3% on HyperCore: no skill involved
        _roll(86_400);
        assertEq(vault.crystallize(), 0);
    }

    // ------------------------------------------------------------------ L-3

    /// @notice On a full exit every claim is eventually paid, per token; the Core HYPE reserve is not
    /// part of the claim.
    function test_F7_fullExitClaimPaid() public {
        uint256 shares = _seed();
        vm.prank(alice);
        (,, uint256 c0, uint256 c1) = vault.redeem(shares, 0, 0, alice);
        uint256 got0;
        uint256 got1;
        for (uint256 i = 0; i < 4; i++) {
            _roll(21);
            try vault.sweep() {} catch {}
            _roll(6);
            sim.process();
            vm.prank(alice);
            try vault.claim(alice) returns (uint256 a0, uint256 a1) {
                got0 += a0;
                got1 += a1;
            } catch {}
        }
        assertEq(got0, c0);
        assertEq(got1, c1);
        (uint256 r0, uint256 r1,) = vault.claimOf(alice);
        assertEq(r0 + r1, 0);
        (uint64 hb,) = sim.coreBalance(address(agent), 150);
        assertGe(hb + sim.transferGasWei() * 4, agent.coreHypeReserveWei(), "reserve stays on Core");
    }

    // ------------------------------------------------------------------ I-1 and coverage gaps

    /// @notice A CoreWriter delay longer than the cooldown doesn't produce a second order.
    function test_delayLongerThanCooldownNoDoubleOrder() public {
        _seed();
        sim.setDelay(15);
        _moveRef(99, 100);
        _roll(20);
        hook.poke();
        ICounterbookHook.LiveOrder memory lo = hook.liveOrder();
        assertTrue(lo.cloid != 0);
        uint256 n0 = sim.coreWriter().count();
        _roll(11); // past cooldownBlocks (10), before the order reaches HyperCore (15)
        hook.poke();
        assertEq(sim.coreWriter().count(), n0, "second order while the first is in flight");
        assertEq(hook.liveOrder().cloid, lo.cloid);
        _roll(5);
        sim.process();
        assertEq(sim.restedOrders(), 1);
    }

    /// @notice A cancel that never lands is sent again; nothing new is placed while the order rests.
    function test_cancelThatDoesNotLandIsRetried() public {
        _seed();
        _moveRef(99, 100);
        _roll(20);
        hook.poke();
        ICounterbookHook.LiveOrder memory lo = hook.liveOrder();
        _roll(2);
        sim.process(); // rests
        sim.setDropCancels(true);
        _roll(31);
        hook.poke(); // TTL cancel
        _roll(2);
        sim.process();
        assertEq(sim.droppedCancels(), 1);
        (, uint64 hold) = sim.coreBalance(address(agent), 150);
        assertGt(hold, 0, "still resting");
        uint256 n0 = sim.coreWriter().count();
        _roll(10);
        vm.expectEmit(true, false, false, true, address(hook));
        emit ICounterbookHook.MakerOrderCancelled(lo.cloid, 4); // REASON_RETRY
        hook.poke();
        assertEq(sim.coreWriter().count(), n0 + 1, "exactly one action: the retried cancel");
        (,, bytes memory data) = sim.coreWriter().actionAt(n0);
        assertEq(data, CoreActions.cancelByCloid(10_107, lo.cloid));
        sim.setDropCancels(false);
        _roll(2);
        sim.process();
        _roll(10);
        hook.poke();
        assertTrue(hook.liveOrder().cloid != lo.cloid, "replacement after the cancel landed");
    }

    /// @notice I-2: the curator can't lift the dislocation caps past the immutable ceilings.
    function test_I2_capsBounded() public {
        Params memory p = vault.params();
        p.spreadCap = 1_000_000;
        vm.prank(curator);
        vm.expectRevert();
        vault.proposeParams(p);
    }
}
