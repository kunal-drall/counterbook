// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Vm} from "forge-std/Test.sol";
import {Fixture} from "./utils/Fixture.sol";
import {Whitelist} from "./utils/Whitelist.sol";
import {ICounterbookHook} from "../src/interfaces/ICounterbookHook.sol";
import {Nav, Params, Bounds, HookConfig, VaultConfig, Regime} from "../src/interfaces/CounterbookTypes.sol";
import {FeeMath} from "../src/libraries/FeeMath.sol";
import {CoreActions} from "../src/libraries/CoreActions.sol";
import {DeployConfig} from "../script/DeployConfig.sol";

/// @notice The whole v0 lifecycle on a real PoolManager with simulated HyperCore:
/// deposit -> sweep -> recenter -> swaps both ways (fee == FeeMath) -> HyperCore moves -> skew ->
/// maker order with exact bytes -> delayed fill -> NAV / skew update -> redeem with a Core claim ->
/// sweep -> claim -> crystallize.
contract IntegrationTest is Fixture {
    function test_fullLifecycle() public {
        // 1. deposit 1000 HYPE + 62,844.5 USDC
        uint256 shares = _deposit(alice, 1000 ether, 62_844_500_000);
        assertEq(shares, 125_689e18 - vault.DEAD_SHARES());

        // 2. sweep funds the 20% Core float (split 50/50); credits land after the bridge delay
        vault.sweep();
        _roll(5);
        sim.process();
        Nav memory n = vault.nav();
        assertEq(n.core0, 200 ether);
        assertEq(n.core1, 12_568_900_000);

        // 3. recenter puts the rest of the EVM balances into one +-4% position
        vault.recenter();
        (,, uint128 liq) = vault.position();
        assertGt(liq, 0);
        n = vault.nav();
        assertTrue(n.ok);
        assertApproxEqAbs(n.skew, 0, 100);

        // 4. swaps in both directions pay exactly the FeeMath fee
        for (uint256 i = 0; i < 2; i++) {
            bool zeroForOne = i == 0;
            (,,,, int256 skew) = hook.quoteFee(zeroForOne);
            FeeMath.Result memory r = FeeMath.quote(
                hook.hookParams(),
                3_000,
                FeeMath.Market(2, 2, 18, 6),
                FeeMath.Inputs(
                    true, BID, ASK, ORACLE, _poolSqrt(), zeroForOne, skew, hook.liveOrder().cloid != 0
                )
            );
            vm.recordLogs();
            _swap(zeroForOne, zeroForOne ? 5 ether : 300e6);
            (uint24 hookFee, uint24 poolFee) = _feesFromLogs(vm.getRecordedLogs());
            assertEq(poolFee, r.fee, "pool fee != FeeMath");
            assertEq(hookFee, r.fee, "SwapPriced fee != FeeMath");
        }
        _arbToRef();

        // 5. HYPE falls 1% on HyperCore; arbitrage realigns the pool; the vault is now long HYPE
        uint64 bid = uint64(uint256(BID) * 99 / 100);
        uint64 ask = uint64(uint256(ASK) * 99 / 100);
        sim.setMarket(bid, ask, uint64(uint256(ORACLE) * 99 / 100));
        _arbTo(_refSqrt(bid, ask));
        n = vault.nav();
        assertGt(n.skew, 50_000); // past softBand
        assertLt(n.skew, 150_000); // inside hardBand: maker, not IOC

        // 6. the next swap dispatches a maker sell (ALO) with the documented bytes
        _roll(20);
        uint256 a0 = sim.coreWriter().count();
        _swap(false, 50e6);
        ICounterbookHook.LiveOrder memory lo = hook.liveOrder();
        assertTrue(lo.cloid != 0);
        assertEq(lo.tif, CoreActions.TIF_ALO);
        assertFalse(lo.isBuy);
        (address sender,, bytes memory raw) = sim.coreWriter().actionAt(a0);
        assertEq(sender, address(agent));
        assertEq(raw, CoreActions.limitOrder(10_107, false, lo.limitPx, lo.sz, false, 1, lo.cloid));
        assertTrue(
            Whitelist.allowed(
                Whitelist.Rules(10_107, 150, 0, 0x2000000000000000000000000000000000000000), raw
            )
        );

        // 7. delayed execution: the order rests 2 blocks later, then fills
        sim.process();
        assertEq(sim.restedOrders(), 0, "CoreWriter actions must not execute in the same block");
        _roll(2);
        sim.process();
        assertEq(sim.restedOrders(), 1);
        int256 skewBefore = vault.nav().skew;
        sim.fillCloid(lo.cloid);

        // 8. NAV and skew follow balances (no order-status feedback needed)
        n = vault.nav();
        assertLt(n.skew, skewBefore);
        assertEq(n.coreHold0, 0);

        // 9. HyperCore recovers; the pool follows; alice redeems a third and gets a Core claim
        sim.setMarket(BID, ASK, ORACLE);
        _arbToRef();
        _roll(10);
        uint256 eth0 = alice.balance;
        vm.prank(alice);
        (uint256 out0, uint256 out1, uint256 claim0, uint256 claim1) = vault.redeem(shares / 3, 0, 0, alice);
        assertEq(alice.balance - eth0, out0);
        assertEq(usdc.balanceOf(alice), out1);
        assertGt(claim0, 0);
        assertGt(claim1, 0);

        // 10. sweep brings the claim amounts back (action 13), then claim pays them
        vault.sweep();
        _roll(5);
        sim.process();
        vm.prank(alice);
        (uint256 c0, uint256 c1) = vault.claim(alice);
        assertEq(c0, claim0);
        assertEq(c1, claim1);

        // 11. crystallize: the gap fee charged to arbitrageurs beat HODL; the curator is paid in
        // shares and the high-water mark moves
        _roll(86_400);
        uint256 feeShares = vault.crystallize();
        assertGt(feeShares, 0);
        assertGt(vault.balanceOf(curator), 0);
        assertGt(vault.balanceOf(protocol), 0);

        // every action the agent ever sent is whitelisted
        uint256 total = sim.coreWriter().count();
        for (uint256 i = 0; i < total; i++) {
            (address s,, bytes memory d) = sim.coreWriter().actionAt(i);
            assertEq(s, address(agent));
            assertTrue(
                Whitelist.allowed(
                    Whitelist.Rules(10_107, 150, 0, 0x2000000000000000000000000000000000000000), d
                )
            );
        }
    }
}

/// @notice The testnet preset against the live testnet book (bbo(11035) 155_140_000 / 176_510_000,
/// oraclePx(135) 1_658_200 on 2026-11-28): swaps are not DISLOCATED and vault guards pass.
contract TestnetPresetTest is Fixture {
    uint64 internal constant T_BID = 155_140_000;
    uint64 internal constant T_ASK = 176_510_000;
    uint64 internal constant T_ORACLE = 1_658_200;

    function _initialMarket() internal pure override returns (uint64, uint64, uint64) {
        return (T_BID, T_ASK, T_ORACLE);
    }

    function _params() internal pure override returns (Params memory) {
        return DeployConfig.testnetParams();
    }

    function _bounds() internal pure override returns (Bounds memory) {
        return DeployConfig.testnetBounds();
    }

    function _hookConfig() internal pure override returns (HookConfig memory) {
        return DeployConfig.testnetHookConfig();
    }

    function _vaultConfig() internal override returns (VaultConfig memory) {
        return DeployConfig.testnetVaultConfig(curator, protocol);
    }

    function test_testnetBookIsTradable() public {
        uint256 shares = _deposit(alice, 10 ether, 1_658_250_000);
        vault.sweep();
        _roll(5);
        sim.process();
        vault.recenter();
        (uint24 fee, uint8 regime,, uint256 spread,) = hook.quoteFee(true);
        assertEq(spread, 128_870);
        assertEq(regime, Regime.CALM);
        assertLt(fee, 10_000);
        vm.recordLogs();
        _swap(true, 0.05 ether);
        (, uint24 poolFee) = _feesFromLogs(vm.getRecordedLogs());
        assertEq(poolFee, fee);

        // maker order on the wide book: the touch is ~6.4% from the mid, inside the testnet
        // maxOrderDeviation (15%) and repriceTol (10%)
        uint64 bid = uint64(uint256(T_BID) * 97 / 100);
        uint64 ask = uint64(uint256(T_ASK) * 97 / 100);
        sim.setMarket(bid, ask, uint64(uint256(T_ORACLE) * 97 / 100));
        _arbTo(_refSqrt(bid, ask));
        assertGt(vault.nav().skew, 50_000);
        _roll(20);
        hook.poke();
        assertTrue(hook.liveOrder().cloid != 0);

        sim.setMarket(T_BID, T_ASK, T_ORACLE);
        _arbTo(_refSqrt(T_BID, T_ASK));
        vm.prank(alice);
        vault.redeem(shares / 2, 0, 0, alice);
    }
}
