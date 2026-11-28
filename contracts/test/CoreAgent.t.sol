// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Fixture} from "./utils/Fixture.sol";
import {Whitelist} from "./utils/Whitelist.sol";
import {MockMode, PrecompileMock} from "./utils/Mocks.sol";
import {CoreAgent} from "../src/CoreAgent.sol";
import {ICoreAgent} from "../src/interfaces/ICoreAgent.sol";
import {CoreActions} from "../src/libraries/CoreActions.sol";
import {HyperCoreReader} from "../src/libraries/HyperCoreReader.sol";

/// @notice CoreAgent: access control, the action whitelist, byte layout, bridging.
contract CoreAgentTest is Fixture {
    // $62.845 ask -> 6_284_500_000 in CoreWriter units; tick 0.001 = 100_000
    uint64 internal constant PX_SELL = 6_284_700_000;
    uint64 internal constant PX_BUY = 6_284_200_000;
    uint64 internal constant SZ = 100_000_000; // 1 HYPE

    function setUp() public override {
        super.setUp();
        sim.setCoreBalance(address(agent), 150, 100e8, 0); // 100 HYPE
        sim.setCoreBalance(address(agent), 0, 10_000e8, 0); // 10,000 USDC
    }

    function _rules() internal view returns (Whitelist.Rules memory) {
        return Whitelist.Rules(10_107, 150, 0, 0x2000000000000000000000000000000000000000);
    }

    function _lastAction() internal view returns (address sender, bytes memory data) {
        uint256 n = sim.coreWriter().count();
        (sender,, data) = sim.coreWriter().actionAt(n - 1);
    }

    // ------------------------------------------------------------------ access control

    function test_onlyHookOrVault() public {
        address stranger = makeAddr("stranger");
        vm.startPrank(stranger);
        vm.expectRevert(CoreAgent.NotAuthorized.selector);
        agent.placeOrder(false, PX_SELL, SZ, 1, 1);
        vm.expectRevert(CoreAgent.NotAuthorized.selector);
        agent.cancelOrder(1);
        vm.expectRevert(CoreAgent.NotAuthorized.selector);
        agent.sendToEvm(true, 1e8);
        vm.expectRevert(CoreAgent.NotAuthorized.selector);
        agent.bridgeQuoteToCore(1e6);
        vm.expectRevert(CoreAgent.NotAuthorized.selector);
        agent.withdrawToVault(0, 0);
        vm.deal(stranger, 1 ether);
        vm.expectRevert(CoreAgent.NotAuthorized.selector);
        agent.bridgeBaseToCore{value: 1 ether}();
        vm.stopPrank();

        // the hook can trade but cannot move funds
        vm.startPrank(address(hook));
        vm.expectRevert(CoreAgent.NotAuthorized.selector);
        agent.sendToEvm(true, 1e8);
        vm.expectRevert(CoreAgent.NotAuthorized.selector);
        agent.withdrawToVault(0, 0);
        vm.stopPrank();
    }

    function test_wiring() public view {
        assertEq(agent.vault(), address(vault));
        assertEq(agent.hook(), address(hook));
        assertEq(agent.spotAsset(), 10_107);
        assertEq(agent.quoteSystem(), 0x2000000000000000000000000000000000000000);
        assertTrue(agent.coreAccountActive());
    }

    // ------------------------------------------------------------------ action 1 / 11 bytes

    function test_placeOrderBytes() public {
        vm.prank(address(hook));
        vm.expectEmit(true, false, false, true, address(agent));
        emit ICoreAgent.CoreActionSent(1, CoreActions.limitOrder(10_107, false, PX_SELL, SZ, false, 1, 77));
        agent.placeOrder(false, PX_SELL, SZ, 1, 77);
        (address sender, bytes memory data) = _lastAction();
        assertEq(sender, address(agent));
        assertEq(
            data,
            abi.encodePacked(
                uint8(1),
                uint24(1),
                abi.encode(uint32(10_107), false, PX_SELL, SZ, false, uint8(1), uint128(77))
            )
        );
        assertTrue(Whitelist.allowed(_rules(), data));
    }

    function test_iocBuy() public {
        vm.prank(address(hook));
        agent.placeOrder(true, PX_BUY, SZ, 3, 5);
        (, bytes memory data) = _lastAction();
        assertEq(data, CoreActions.limitOrder(10_107, true, PX_BUY, SZ, false, 3, 5));
    }

    function test_cancelBytes() public {
        vm.prank(address(vault));
        agent.cancelOrder(42);
        (, bytes memory data) = _lastAction();
        assertEq(data, abi.encodePacked(uint8(1), uint24(11), abi.encode(uint32(10_107), uint128(42))));
    }

    // ------------------------------------------------------------------ action 1 rejections

    function test_rejectsGtcAndUnknownTif() public {
        vm.startPrank(address(hook));
        for (uint8 tif = 0; tif < 6; tif++) {
            if (tif == 1 || tif == 3) continue;
            vm.expectRevert(CoreAgent.InvalidTif.selector);
            agent.placeOrder(false, PX_SELL, SZ, tif, 1);
        }
        vm.stopPrank();
    }

    function test_rejectsInvalidOrders() public {
        vm.startPrank(address(hook));
        vm.expectRevert(CoreAgent.InvalidOrder.selector);
        agent.placeOrder(false, PX_SELL + 1, SZ, 1, 1); // off tick
        vm.expectRevert(CoreAgent.InvalidOrder.selector);
        agent.placeOrder(false, PX_SELL, SZ + 1, 1, 1); // not a whole lot
        vm.expectRevert(CoreAgent.InvalidOrder.selector);
        agent.placeOrder(false, PX_SELL, 15_000_000, 1, 1); // 0.15 HYPE < 10 USDC notional
        vm.expectRevert(CoreAgent.InvalidOrder.selector);
        agent.placeOrder(false, PX_SELL, SZ, 1, 0); // cloid 0
        vm.expectRevert(CoreAgent.InvalidOrder.selector);
        agent.cancelOrder(0);
        vm.stopPrank();
    }

    function test_rejectsPriceOutsideBand() public {
        // maxOrderDeviation = 2%: $64.20 is 2.16% above the $62.8445 mid
        vm.prank(address(hook));
        vm.expectRevert(CoreAgent.PriceOutOfBand.selector);
        agent.placeOrder(false, 6_420_000_000, SZ, 1, 1);
        vm.prank(address(hook));
        vm.expectRevert(CoreAgent.PriceOutOfBand.selector);
        agent.placeOrder(true, 6_150_000_000, SZ, 1, 1);
        // inside the band is fine
        vm.prank(address(hook));
        agent.placeOrder(false, 6_400_000_000, SZ, 1, 1);
    }

    function test_rejectsInsufficientBalanceAndKeepsHypeReserve() public {
        vm.prank(address(hook));
        vm.expectRevert(CoreAgent.InsufficientCoreBalance.selector);
        agent.placeOrder(true, PX_BUY, 200e8, 1, 1); // 200 HYPE * $62.842 > 10,000 USDC
        // selling the whole 100 HYPE would spend the transfer-gas reserve
        vm.prank(address(hook));
        vm.expectRevert(CoreAgent.InsufficientCoreBalance.selector);
        agent.placeOrder(false, PX_SELL, 100e8, 1, 1);
        vm.prank(address(hook));
        agent.placeOrder(false, PX_SELL, 99e8, 1, 1);
        // held funds are not free
        sim.setCoreBalance(address(agent), 150, 100e8, 100e8);
        vm.prank(address(hook));
        vm.expectRevert(CoreAgent.InsufficientCoreBalance.selector);
        agent.placeOrder(false, PX_SELL, SZ, 1, 2);
    }

    function test_rejectsWhenReadsFail() public {
        PrecompileMock(HyperCoreReader.BBO).setMode(MockMode.REVERT);
        vm.prank(address(hook));
        vm.expectRevert(CoreAgent.CoreReadFailed.selector);
        agent.placeOrder(false, PX_SELL, SZ, 1, 1);
        PrecompileMock(HyperCoreReader.BBO).setMode(MockMode.NORMAL);
        PrecompileMock(HyperCoreReader.SPOT_BALANCE).setMode(MockMode.EMPTY);
        vm.prank(address(hook));
        vm.expectRevert(CoreAgent.CoreReadFailed.selector);
        agent.placeOrder(false, PX_SELL, SZ, 1, 1);
    }

    function test_coreAccountActive() public {
        sim.setExists(address(agent), false);
        assertFalse(agent.coreAccountActive());
        sim.setExists(address(agent), true);
        PrecompileMock(HyperCoreReader.CORE_USER_EXISTS).setMode(MockMode.GAS_BURN);
        assertFalse(agent.coreAccountActive());
    }

    // ------------------------------------------------------------------ action 13 and bridging

    function test_sendToEvmBytes() public {
        vm.startPrank(address(vault));
        agent.sendToEvm(true, 5e8);
        (, bytes memory data) = _lastAction();
        assertEq(
            data,
            abi.encodePacked(
                uint8(1),
                uint24(13),
                abi.encode(
                    Whitelist.HYPE_SYSTEM,
                    address(0),
                    type(uint32).max,
                    type(uint32).max,
                    uint64(150),
                    uint64(5e8)
                )
            )
        );
        agent.sendToEvm(false, 1234e8);
        (, data) = _lastAction();
        assertEq(
            data,
            abi.encodePacked(
                uint8(1),
                uint24(13),
                abi.encode(
                    address(0x2000000000000000000000000000000000000000),
                    address(0),
                    type(uint32).max,
                    type(uint32).max,
                    uint64(0),
                    uint64(1234e8)
                )
            )
        );
        vm.expectRevert(CoreAgent.ZeroAmount.selector);
        agent.sendToEvm(true, 0);
        vm.stopPrank();
    }

    function test_bridgeBase() public {
        vm.deal(address(vault), 3 ether);
        vm.prank(address(vault));
        agent.bridgeBaseToCore{value: 3 ether}();
        assertEq(Whitelist.HYPE_SYSTEM.balance, 3 ether);
        (address from, uint256 amount,) = sim.hypeSystem().creditAt(0);
        assertEq(from, address(agent));
        assertEq(amount, 3 ether);
    }

    function test_bridgeQuote() public {
        usdc.mint(address(agent), 500e6);
        vm.prank(address(vault));
        agent.bridgeQuoteToCore(500e6);
        (address from, uint256 amount, uint32 dex,) = cdw.depositAt(0);
        assertEq(from, address(agent));
        assertEq(amount, 500e6);
        assertEq(dex, type(uint32).max);
        assertEq(usdc.balanceOf(address(cdw)), 500e6);
    }

    function test_withdrawGoesOnlyToVault() public {
        vm.deal(address(agent), 1 ether);
        usdc.mint(address(agent), 7e6);
        uint256 v0 = address(vault).balance;
        vm.prank(address(vault));
        agent.withdrawToVault(1 ether, 7e6);
        assertEq(address(vault).balance, v0 + 1 ether);
        assertEq(usdc.balanceOf(address(vault)), 7e6);
    }

    // ------------------------------------------------------------------ whitelist fuzz (I5)

    /// @notice For any input, from either authorized caller, the agent either reverts or sends an
    /// action that satisfies the whitelist. Nothing else ever reaches CoreWriter.
    function testFuzz_onlyWhitelistedActions(
        uint8 which,
        bool fromVault,
        bool isBuy,
        uint64 px,
        uint64 sz,
        uint8 tif,
        uint128 cloid,
        uint64 amount
    ) public {
        address caller = fromVault ? address(vault) : address(hook);
        // half the time use a plausible price/size so the success path is exercised too
        if (which % 2 == 0) {
            px = uint64(bound(px, 6_180_000_000, 6_400_000_000)) / 100_000 * 100_000;
            sz = uint64(bound(sz, 16_000_000, 50e8)) / 1e6 * 1e6;
        }
        uint256 before = sim.coreWriter().count();
        vm.prank(caller);
        if (which % 3 == 0) {
            try agent.placeOrder(isBuy, px, sz, tif, cloid) {} catch {}
        } else if (which % 3 == 1) {
            try agent.cancelOrder(cloid) {} catch {}
        } else {
            try agent.sendToEvm(isBuy, amount) {} catch {}
        }
        uint256 n = sim.coreWriter().count();
        assertLe(n - before, 1);
        for (uint256 i = before; i < n; i++) {
            (address sender,, bytes memory data) = sim.coreWriter().actionAt(i);
            assertEq(sender, address(agent));
            assertTrue(Whitelist.allowed(_rules(), data), "non-whitelisted action");
        }
    }
}
