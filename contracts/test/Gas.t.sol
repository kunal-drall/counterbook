// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Fixture} from "./utils/Fixture.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";

/// @notice Gas of the hot paths (written to snapshots/GasTest.json by `forge test` / `forge snapshot`).
/// Precompiles and CoreWriter are mocks here: their gas differs from HyperEVM's (precompile reads
/// cost 2000 + 65 * (input + output bytes) on chain; the CoreWriter's own cost is not modelled).
contract GasTest is Fixture {
    function setUp() public override {
        super.setUp();
        _seed();
    }

    function test_gas_beforeSwapOnly() public {
        vm.prank(address(manager));
        vm.startSnapshotGas("hook_beforeSwap");
        hook.beforeSwap(address(this), key, SwapParams(true, -1e18, 0), "");
        vm.stopSnapshotGas();
    }

    function test_gas_swapCalmNoDispatch() public {
        vm.deal(address(this), 1 ether);
        vm.startSnapshotGas("swap_calm_no_dispatch");
        _swap(true, 1 ether);
        vm.stopSnapshotGas();
    }

    function test_gas_swapWithMakerDispatch() public {
        sim.setMarket(
            uint64(uint256(BID) * 99 / 100),
            uint64(uint256(ASK) * 99 / 100),
            uint64(uint256(ORACLE) * 99 / 100)
        );
        _arbTo(_refSqrt(uint64(uint256(BID) * 99 / 100), uint64(uint256(ASK) * 99 / 100)));
        _roll(20);
        usdc.mint(address(this), 10e6);
        vm.startSnapshotGas("swap_with_maker_dispatch");
        _swap(false, 10e6);
        vm.stopSnapshotGas();
        assertTrue(hook.liveOrder().cloid != 0);
    }

    function test_gas_pokeDispatch() public {
        sim.setMarket(
            uint64(uint256(BID) * 99 / 100),
            uint64(uint256(ASK) * 99 / 100),
            uint64(uint256(ORACLE) * 99 / 100)
        );
        _arbTo(_refSqrt(uint64(uint256(BID) * 99 / 100), uint64(uint256(ASK) * 99 / 100)));
        _roll(20);
        vm.startSnapshotGas("poke_dispatch");
        hook.poke();
        vm.stopSnapshotGas();
    }

    function test_gas_deposit() public {
        vm.deal(bob, 10 ether);
        usdc.mint(bob, 1_000e6);
        vm.startPrank(bob);
        usdc.approve(address(vault), 1_000e6);
        vm.startSnapshotGas("vault_deposit");
        vault.deposit{value: 10 ether}(10 ether, 1_000e6, 0, bob);
        vm.stopSnapshotGas();
        vm.stopPrank();
    }

    function test_gas_redeem() public {
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        vm.startSnapshotGas("vault_redeem");
        vault.redeem(shares / 10, 0, 0, alice);
        vm.stopSnapshotGas();
    }

    function test_gas_navView() public {
        vm.startSnapshotGas("vault_nav_view");
        vault.nav();
        vm.stopSnapshotGas();
    }

    function test_gas_recenter() public {
        _roll(20);
        vm.startSnapshotGas("vault_recenter");
        vault.recenter();
        vm.stopSnapshotGas();
    }

    function test_gas_sweep() public {
        _depositRatio(bob, 2_000 ether);
        _roll(20);
        vm.startSnapshotGas("vault_sweep");
        vault.sweep();
        vm.stopSnapshotGas();
    }
}
