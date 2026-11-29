// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Fixture} from "../utils/Fixture.sol";
import {Whitelist} from "../utils/Whitelist.sol";
import {Handler} from "./Handler.sol";
import {Nav} from "../../src/interfaces/CounterbookTypes.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolIdLibrary, PoolKey} from "@uniswap/v4-core/src/types/PoolId.sol";

/// @notice Invariants I2-I7 (PROTOCOL_DESIGN 12.1) under random handler sequences.
contract InvariantsTest is Fixture {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    Handler internal handler;

    function setUp() public override {
        super.setUp();
        _seed();
        handler = new Handler(IPoolManager(address(manager)), swapRouter, hook, vault, sim, usdc, curator);
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](19);
        selectors[0] = Handler.deposit.selector;
        selectors[1] = Handler.redeem.selector;
        selectors[2] = Handler.claim.selector;
        selectors[3] = Handler.swap.selector;
        selectors[4] = Handler.swap.selector;
        selectors[5] = Handler.arb.selector;
        selectors[6] = Handler.poke.selector;
        selectors[7] = Handler.sweep.selector;
        selectors[8] = Handler.recenter.selector;
        selectors[9] = Handler.crystallize.selector;
        selectors[10] = Handler.roll.selector;
        selectors[11] = Handler.process.selector;
        selectors[12] = Handler.fill.selector;
        selectors[13] = Handler.moveMarket.selector;
        selectors[14] = Handler.probeGuards.selector;
        selectors[15] = Handler.attackAddLiquidity.selector;
        selectors[16] = Handler.attackAgent.selector;
        selectors[17] = Handler.curatorPropose.selector;
        selectors[18] = Handler.restingThenRedeem.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    /// I1: no swap reverted (every read failure mode is reachable through probeGuards).
    function invariant_swapsNeverRevert() public view {
        assertFalse(handler.ghostSwapReverted());
    }

    /// I3: only the vault provides liquidity.
    function invariant_onlyVaultLiquidity() public view {
        assertFalse(handler.ghostUnauthorizedLiquidity());
        assertEq(handler.lpPositionLiquidity(), 0);
        (int24 lower, int24 upper, uint128 liq) = vault.position();
        uint128 active = IPoolManager(address(manager)).getLiquidity(key.toId());
        (, int24 tick,,) = IPoolManager(address(manager)).getSlot0(key.toId());
        if (tick >= lower && tick < upper) assertEq(active, liq);
        else assertEq(active, 0);
    }

    /// I4: no path moves funds to an arbitrary address. Strangers and the curator never hold
    /// tokens, and nobody but the hook / vault can reach the agent.
    function invariant_noFundsToStrangers() public view {
        assertFalse(handler.ghostAgentOpen());
        address s = handler.stranger();
        assertEq(s.balance, 0);
        assertEq(usdc.balanceOf(s), 0);
        assertEq(curator.balance, 0);
        assertEq(usdc.balanceOf(curator), 0);
        assertEq(protocol.balance, 0);
        assertEq(usdc.balanceOf(protocol), 0);
    }

    /// I5: every raw action the agent sent is whitelisted.
    function invariant_agentOnlyWhitelisted() public view {
        Whitelist.Rules memory r = Whitelist.Rules(10_107, 150, 0, 0x2000000000000000000000000000000000000000);
        uint256 n = sim.coreWriter().count();
        for (uint256 i = 0; i < n; i++) {
            (address sender,, bytes memory data) = sim.coreWriter().actionAt(i);
            assertEq(sender, address(agent));
            assertTrue(Whitelist.allowed(r, data));
        }
    }

    /// I6: NAV-priced actions never succeed with a failed read; out-of-bounds params never accepted.
    function invariant_guardsHold() public view {
        assertFalse(handler.ghostGuardBypassed());
    }

    /// I7: NAV per share is conserved across deposit and redeem (rounding favors holders).
    function invariant_navConserved() public view {
        assertFalse(handler.ghostPpsDropped());
    }

    /// Liabilities never exceed assets, per token.
    function invariant_claimsBacked() public view {
        Nav memory n = vault.nav();
        if (!n.ok) return;
        assertGe(n.amount0, n.claims0);
        assertGe(n.amount1, n.claims1);
    }

    /// The hook's fee is always inside the immutable cap (checked on the live quote).
    function invariant_feeWithinCap() public view {
        (uint24 f0,,,,) = hook.quoteFee(true);
        (uint24 f1,,,,) = hook.quoteFee(false);
        assertLe(f0, bounds.maxFeeCap);
        assertLe(f1, bounds.maxFeeCap);
    }
}
