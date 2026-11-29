// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Vm} from "forge-std/Test.sol";
import {Fixture} from "./utils/Fixture.sol";
import {Whitelist} from "./utils/Whitelist.sol";
import {MockMode, PrecompileMock} from "./utils/Mocks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BeforeSwapDelta} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolModifyLiquidityTest} from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";
import {BaseHook} from "@openzeppelin/uniswap-hooks/base/BaseHook.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";

import {CounterbookHook} from "../src/CounterbookHook.sol";
import {ICounterbookHook} from "../src/interfaces/ICounterbookHook.sol";
import {Nav, Params, Regime} from "../src/interfaces/CounterbookTypes.sol";
import {FeeMath} from "../src/libraries/FeeMath.sol";
import {CoreActions} from "../src/libraries/CoreActions.sol";
import {PxRules} from "../src/libraries/PxRules.sol";
import {HyperCoreReader} from "../src/libraries/HyperCoreReader.sol";

contract RevertingCoreWriter {
    fallback() external {
        revert("core writer down");
    }
}

/// @notice Hook: permissions and pool setup, the fee on every path, and the fast loop.
contract HookTest is Fixture {
    function _rules() internal pure returns (Whitelist.Rules memory) {
        return Whitelist.Rules(10_107, 150, 0, 0x2000000000000000000000000000000000000000);
    }

    /// @notice Moves the HyperCore reference by num/den and arbitrages the pool to it.
    function _moveRef(uint256 num, uint256 den) internal returns (uint64 bid, uint64 ask) {
        bid = uint64(uint256(BID) * num / den);
        ask = uint64(uint256(ASK) * num / den);
        sim.setMarket(bid, ask, uint64(uint256(ORACLE) * num / den));
        _arbTo(_refSqrt(bid, ask));
    }

    // ================================================================== setup / permissions

    function test_permissionsMatchAddress() public view {
        Hooks.Permissions memory p = hook.getHookPermissions();
        assertTrue(p.beforeInitialize && p.beforeAddLiquidity && p.beforeSwap && p.afterSwap);
        assertFalse(p.beforeSwapReturnDelta || p.afterSwapReturnDelta);
        assertFalse(p.afterAddLiquidityReturnDelta || p.afterRemoveLiquidityReturnDelta);
        assertFalse(p.beforeRemoveLiquidity || p.afterInitialize || p.beforeDonate || p.afterDonate);
        assertEq(uint160(address(hook)) & Hooks.ALL_HOOK_MASK, HOOK_FLAGS);
    }

    function test_wiringIsSetOnce() public {
        assertEq(hook.vault(), address(vault));
        assertEq(hook.coreAgent(), address(agent));
        assertEq(hook.fallbackFee(), 3_000);
        vm.expectRevert(CounterbookHook.AlreadyWired.selector);
        hook.wire(address(vault));
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(CounterbookHook.NotWirer.selector);
        hook.wire(address(vault));
    }

    function test_onePoolOnly() public {
        PoolKey memory k2 = key;
        k2.tickSpacing = 60;
        vm.expectRevert();
        manager.initialize(k2, _refSqrt(BID, ASK));
        // same key again
        vm.expectRevert();
        manager.initialize(key, _refSqrt(BID, ASK));
    }

    function test_rejectsStaticFeeAndForeignInitializer() public {
        PoolKey memory k2 = key;
        k2.fee = 3_000;
        vm.expectRevert();
        manager.initialize(k2, _refSqrt(BID, ASK));
        vm.prank(makeAddr("stranger"));
        vm.expectRevert();
        manager.initialize(key, _refSqrt(BID, ASK));
    }

    function test_onlyVaultAddsLiquidity() public {
        PoolModifyLiquidityTest lp = new PoolModifyLiquidityTest(IPoolManager(address(manager)));
        vm.deal(address(this), 10 ether);
        usdc.mint(address(this), 1_000e6);
        usdc.approve(address(lp), type(uint256).max);
        vm.expectRevert();
        lp.modifyLiquidity{value: 10 ether}(
            key,
            ModifyLiquidityParams({tickLower: -235_000, tickUpper: -234_000, liquidityDelta: 1e12, salt: 0}),
            ""
        );
    }

    function test_callbacksOnlyFromPoolManager() public {
        vm.expectRevert(BaseHook.NotPoolManager.selector);
        hook.beforeSwap(address(this), key, SwapParams(true, -1, 0), "");
        vm.expectRevert(BaseHook.NotPoolManager.selector);
        hook.beforeAddLiquidity(address(vault), key, ModifyLiquidityParams(0, 10, 1, 0), "");
    }

    function test_syncOnlyVault() public {
        vm.expectRevert(CounterbookHook.NotVault.selector);
        hook.syncInventory(1, 1, 0, 0, 0);
        vm.expectRevert(CounterbookHook.NotVault.selector);
        hook.syncParams();
    }

    // ================================================================== fee

    function test_swapFeeMatchesFeeMathBothDirections() public {
        _seed();
        for (uint256 j = 0; j < 2; j++) {
            bool zeroForOne = j == 0;
            (uint24 quoted, uint8 regime, int256 gap, uint256 spread, int256 skew) = hook.quoteFee(zeroForOne);
            Params memory p = hook.hookParams();
            FeeMath.Result memory r = FeeMath.quote(
                p,
                3_000,
                FeeMath.Market(2, 2, 18, 6),
                FeeMath.Inputs(true, BID, ASK, ORACLE, _poolSqrt(), zeroForOne, skew, false)
            );
            assertEq(quoted, r.fee);
            assertEq(regime, r.regime);
            assertEq(gap, r.gapPips);
            assertEq(spread, r.spreadPips);

            vm.recordLogs();
            _swap(zeroForOne, zeroForOne ? 1 ether : 60e6);
            (uint24 hookFee, uint24 poolFee) = _feesFromLogs(vm.getRecordedLogs());
            assertEq(hookFee, quoted, "SwapPriced fee");
            assertEq(poolFee, quoted, "PoolManager Swap fee");
            _arbToRef();
        }
    }

    function test_hookSkewTracksVaultNav() public {
        _seed();
        _moveRef(99, 100);
        (,,,, int256 hookSkew) = hook.quoteFee(true);
        Nav memory n = vault.nav();
        // the hook's cache values the position at the reference price, like nav()
        assertApproxEqAbs(hookSkew, n.skew, 50);
        assertGt(n.skew, 50_000);
    }

    function test_fallbackFeeOnEveryReadFailureMode() public {
        _seed();
        address[2] memory pcs = [HyperCoreReader.BBO, HyperCoreReader.ORACLE_PX];
        for (uint256 a = 0; a < 2; a++) {
            for (uint8 m = 1; m < MockMode.COUNT; m++) {
                PrecompileMock(pcs[a]).setMode(m);
                vm.recordLogs();
                _swap(true, 0.1 ether);
                (uint24 hookFee, uint24 poolFee) = _feesFromLogs(vm.getRecordedLogs());
                assertEq(hookFee, 3_000);
                assertEq(poolFee, 3_000);
                (, uint8 regime,,,) = hook.quoteFee(true);
                assertEq(regime, Regime.FALLBACK);
                PrecompileMock(pcs[a]).setMode(MockMode.NORMAL);
            }
        }
    }

    function test_readFailedEvent() public {
        _seed();
        PrecompileMock(HyperCoreReader.BBO).setMode(MockMode.GAS_BURN);
        vm.expectEmit(true, false, false, false, address(hook));
        emit ICounterbookHook.ReadFailed(HyperCoreReader.BBO);
        _swap(true, 0.1 ether);
    }

    function test_dislocatedPaysMaxFee() public {
        _seed();
        // spread 64 bp > spreadCap 30 bp
        sim.setMarket(62_600_000, 63_000_000, 628_000);
        vm.recordLogs();
        _swap(false, 10e6);
        (, uint24 poolFee) = _feesFromLogs(vm.getRecordedLogs());
        assertEq(poolFee, 10_000);
        // basis 57 bp > basisCap 50 bp
        sim.setMarket(BID, ASK, 632_000);
        (uint24 fee, uint8 regime,,,) = hook.quoteFee(true);
        assertEq(regime, Regime.DISLOCATED);
        assertEq(fee, 10_000);
    }

    function test_toxicGapIsCharged() public {
        _seed();
        // push the pool 0.5% below the reference, then quote both directions
        uint160 target = FeeMath.refSqrtPriceX96(FeeMath.bboMid(BID, ASK) * 995 / 1000, 2, 18, 6);
        _arbTo(target);
        (uint24 feeBuy,, int256 gap,,) = hook.quoteFee(false); // buying base from a cheap pool is toxic
        (uint24 feeSell,,,,) = hook.quoteFee(true);
        assertLt(gap, -4_900);
        assertGt(feeBuy, feeSell + 4_000);
    }

    function test_beforeSwapReturnsOverrideFlag() public {
        _seed();
        vm.prank(address(manager));
        (bytes4 sel, BeforeSwapDelta delta, uint24 fee) =
            hook.beforeSwap(address(this), key, SwapParams(true, -1e18, 0), "");
        assertEq(sel, IHooks.beforeSwap.selector);
        assertEq(BeforeSwapDelta.unwrap(delta), 0);
        assertTrue(fee & LPFeeLibrary.OVERRIDE_FEE_FLAG != 0);
        assertLe(fee & LPFeeLibrary.REMOVE_OVERRIDE_MASK, 10_000);
    }

    function test_starvedReadsRevertInsteadOfFallback() public {
        _seed();
        vm.prank(address(manager));
        vm.expectRevert(CounterbookHook.InsufficientGas.selector);
        hook.beforeSwap{gas: 90_000}(address(this), key, SwapParams(true, -1e18, 0), "");
    }

    // ================================================================== fast loop

    function test_makerOrderOnSwap() public {
        _seed();
        (uint64 bid, uint64 ask) = _moveRef(99, 100);
        _roll(20);
        uint256 before = sim.coreWriter().count();
        Nav memory n = vault.nav();
        assertGt(n.skew, 50_000);
        assertLt(n.skew, 150_000);

        vm.recordLogs();
        _swap(false, 10e6);
        ICounterbookHook.LiveOrder memory lo = hook.liveOrder();
        assertTrue(lo.cloid != 0);
        assertEq(lo.tif, 1);
        assertFalse(lo.isBuy); // long base -> sell
        assertEq(hook.lastDispatchBlock(), _bn());

        // price: ask + 2 ticks, rounded up to a valid tick
        uint256 ask8 = uint256(ask) * 100;
        uint256 expectedPx = PxRules.roundPx(ask8 + 2 * PxRules.tickSize(ask8, 2), 2, true);
        assertEq(lo.limitPx, expectedPx);
        // size: 2% of NAV at the reference price, rounded down to 0.01 HYPE
        n = vault.nav();
        uint256 expectedSz =
            PxRules.roundSzDown(FeeMath.value1X18(n.navQuote, 6) * 20_000 / 1e6 * 1e8 / n.priceX18, 2);
        assertApproxEqAbs(lo.sz, expectedSz, 1e6);

        assertEq(sim.coreWriter().count(), before + 1);
        (address sender,, bytes memory data) = sim.coreWriter().actionAt(before);
        assertEq(sender, address(agent));
        assertEq(data, CoreActions.limitOrder(10_107, false, lo.limitPx, lo.sz, false, 1, lo.cloid));
        assertTrue(Whitelist.allowed(_rules(), data));
        bid;
    }

    function test_onePerBlockAndCooldown() public {
        _seed();
        _moveRef(99, 100);
        _roll(20);
        _swap(false, 10e6);
        uint256 n1 = sim.coreWriter().count();
        _swap(false, 10e6);
        _swap(true, 0.1 ether);
        hook.poke();
        assertEq(sim.coreWriter().count(), n1, "second dispatch in the same block");
        _roll(5); // still inside cooldownBlocks = 10
        hook.poke();
        assertEq(sim.coreWriter().count(), n1, "dispatch inside cooldown");
    }

    function test_delayedFillThenRebalanceContinues() public {
        _seed();
        _moveRef(99, 100);
        _roll(20);
        hook.poke();
        ICounterbookHook.LiveOrder memory lo = hook.liveOrder();
        int256 skewBefore = vault.nav().skew;

        // CoreWriter delay: nothing happens on Core until the sim processes it 2 blocks later
        sim.process();
        assertEq(sim.restedOrders(), 0);
        _roll(2);
        sim.process();
        assertEq(sim.restedOrders(), 1);
        (, uint64 hold) = sim.coreBalance(address(agent), 150);
        assertEq(hold, lo.sz); // HYPE held by the resting sell

        // the order fills: NAV and skew update from balances alone
        sim.fillCloid(lo.cloid);
        (, hold) = sim.coreBalance(address(agent), 150);
        assertEq(hold, 0);
        Nav memory n = vault.nav();
        assertLt(n.skew, skewBefore);

        // next loop after the cooldown infers the fill (hold == 0) and keeps rebalancing
        _roll(10);
        vm.expectEmit(true, false, false, true, address(hook));
        emit ICounterbookHook.MakerOrderCancelled(lo.cloid, 3);
        hook.poke();
        ICounterbookHook.LiveOrder memory lo2 = hook.liveOrder();
        assertTrue(lo2.cloid != 0 && lo2.cloid != lo.cloid);
    }

    function test_silentAloRejection() public {
        _seed();
        _moveRef(99, 100);
        _roll(20);
        hook.poke();
        ICounterbookHook.LiveOrder memory lo = hook.liveOrder();
        (uint64 baseBefore,) = sim.coreBalance(address(agent), 150);
        // the book moves up through the order's price before it arrives: the ALO would cross
        uint64 newBid = uint64(uint256(lo.limitPx) / 100 + 1_000);
        sim.setMarket(newBid, newBid + 1_000, uint64(uint256(newBid) / 100));
        _roll(2);
        sim.process();
        assertEq(sim.rejectedAlo(), 1);
        (uint64 baseAfter, uint64 hold) = sim.coreBalance(address(agent), 150);
        assertEq(baseAfter, baseBefore);
        assertEq(hold, 0);
        // the hook never learns of the rejection; nothing changed, so it can't tell a rejection from
        // an order still on its way and waits out ttlBlocks before sending anything new (audit I-1)
        sim.setMarket(
            uint64(uint256(BID) * 99 / 100),
            uint64(uint256(ASK) * 99 / 100),
            uint64(uint256(ORACLE) * 99 / 100)
        );
        _roll(10);
        uint256 n0 = sim.coreWriter().count();
        hook.poke();
        assertEq(sim.coreWriter().count(), n0);
        assertEq(hook.liveOrder().cloid, lo.cloid);
        _roll(21);
        vm.expectEmit(true, false, false, true, address(hook));
        emit ICounterbookHook.MakerOrderCancelled(lo.cloid, 3);
        hook.poke();
        assertTrue(hook.liveOrder().cloid != lo.cloid);
    }

    function test_ttlCancel() public {
        _seed();
        _moveRef(99, 100);
        _roll(20);
        hook.poke();
        ICounterbookHook.LiveOrder memory lo = hook.liveOrder();
        _roll(2);
        sim.process(); // rests
        _roll(31); // ttlBlocks = 30
        uint256 n0 = sim.coreWriter().count();
        vm.expectEmit(true, false, false, true, address(hook));
        emit ICounterbookHook.MakerOrderCancelled(lo.cloid, 1);
        hook.poke();
        (,, bytes memory data) = sim.coreWriter().actionAt(n0);
        assertEq(data, CoreActions.cancelByCloid(10_107, lo.cloid));
        // the record stays until HyperCore shows the order gone (audit I-1)
        assertEq(hook.liveOrder().cloid, lo.cloid);
        assertEq(hook.cancelSentBlock(), _bn());
        _roll(2);
        sim.process();
        assertEq(sim.cancels(), 1);
        (, uint64 hold) = sim.coreBalance(address(agent), 150);
        assertEq(hold, 0);
        // next loop: the cancel landed, the record clears and a replacement goes out
        _roll(10);
        hook.poke();
        ICounterbookHook.LiveOrder memory lo2 = hook.liveOrder();
        assertTrue(lo2.cloid != 0 && lo2.cloid != lo.cloid);
        assertEq(hook.cancelSentBlock(), 0);
    }

    function test_repriceCancel() public {
        _seed();
        _moveRef(99, 100);
        _roll(20);
        hook.poke();
        ICounterbookHook.LiveOrder memory lo = hook.liveOrder();
        _roll(2);
        sim.process();
        // HyperCore moves 0.5% (repriceTol 20 bp); the pool follows
        _moveRef(985, 1000);
        _roll(10);
        vm.expectEmit(true, false, false, true, address(hook));
        emit ICounterbookHook.MakerOrderCancelled(lo.cloid, 2);
        hook.poke();
    }

    function test_iocPastHardBand() public {
        _seed();
        _moveRef(97, 100);
        assertGt(vault.nav().skew, 150_000);
        _roll(20);
        hook.poke();
        ICounterbookHook.LiveOrder memory lo = hook.liveOrder();
        assertEq(lo.tif, 3);
        assertFalse(lo.isBuy);
        // IOC limit = mid * (1 - 50 bp), rounded up
        uint256 mid8 = FeeMath.bboMid(uint64(uint256(BID) * 97 / 100), uint64(uint256(ASK) * 97 / 100)) * 100;
        assertEq(lo.limitPx, PxRules.roundPx(mid8 * (1e6 - 5_000) / 1e6, 2, true));
        _roll(2);
        sim.process();
        assertEq(sim.iocFills(), 1);
    }

    function test_shortSkewBuys() public {
        _seed();
        _moveRef(101, 100);
        assertLt(vault.nav().skew, -50_000);
        _roll(20);
        hook.poke();
        ICounterbookHook.LiveOrder memory lo = hook.liveOrder();
        assertTrue(lo.isBuy);
        assertEq(lo.tif, 1);
    }

    function test_noDispatchWhenAccountInactive() public {
        _seed();
        sim.setExists(address(agent), false);
        _moveRef(99, 100);
        _roll(20);
        uint256 n0 = sim.coreWriter().count();
        hook.poke();
        _swap(false, 10e6);
        assertEq(sim.coreWriter().count(), n0);
        assertEq(hook.liveOrder().cloid, 0);
    }

    function test_swapSucceedsWhenCoreWriterReverts() public {
        _seed();
        _moveRef(99, 100);
        vm.etch(0x3333333333333333333333333333333333333333, type(RevertingCoreWriter).runtimeCode);
        _roll(20);
        _swap(false, 10e6);
        _swap(true, 0.1 ether);
        hook.poke();
        assertEq(hook.liveOrder().cloid, 0);
    }

    function test_swapSucceedsWhenNavReadFails() public {
        _seed();
        _moveRef(99, 100);
        _roll(20);
        PrecompileMock(HyperCoreReader.SPOT_BALANCE).setMode(MockMode.GAS_BURN);
        uint256 n0 = sim.coreWriter().count();
        _swap(false, 10e6);
        assertEq(sim.coreWriter().count(), n0);
    }

    function test_gasFloorSkipsLoopButSwapSucceeds() public {
        _seed();
        _moveRef(99, 100);
        _roll(20);
        uint256 n0 = sim.coreWriter().count();
        usdc.mint(address(this), 10e6);
        swapRouter.swap{gas: 600_000}(
            key,
            SwapParams({
                zeroForOne: false,
                amountSpecified: -10e6,
                sqrtPriceLimitX96: 1461446703485210103287273052203988822378723970341
            }),
            _settings(),
            ""
        );
        assertEq(sim.coreWriter().count(), n0);
    }

    function test_noDispatchWhileInTransit() public {
        _seed();
        _moveRef(99, 100);
        _roll(20);
        _depositRatio(bob, 2_000 ether); // new idle -> the Core float is below target
        vault.sweep(); // bridges to Core and sets the transit window
        uint256 n0 = sim.coreWriter().count();
        hook.poke();
        assertEq(hook.liveOrder().cloid, 0);
        assertLe(sim.coreWriter().count(), n0);
    }

    function test_pokeRefreshesCacheAfterFill() public {
        _seed();
        _moveRef(99, 100);
        _roll(20);
        hook.poke();
        ICounterbookHook.LiveOrder memory lo = hook.liveOrder();
        _roll(2);
        sim.process();
        sim.fillCloid(lo.cloid);
        (,,,, int256 stale) = hook.quoteFee(true);
        hook.poke(); // inside the cooldown: refreshes the cache, sends nothing
        (,,,, int256 fresh) = hook.quoteFee(true);
        assertLt(fresh, stale);
        assertApproxEqAbs(fresh, vault.nav().skew, 50);
    }

    function _settings() internal pure returns (PoolSwapTest.TestSettings memory) {
        return PoolSwapTest.TestSettings({takeClaims: false, settleUsingBurn: false});
    }
}
