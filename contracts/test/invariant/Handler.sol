// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {console2} from "forge-std/console2.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {PoolModifyLiquidityTest} from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";

import {CounterbookHook} from "../../src/CounterbookHook.sol";
import {CounterbookVault} from "../../src/CounterbookVault.sol";
import {CoreAgent} from "../../src/CoreAgent.sol";
import {Nav, Params} from "../../src/interfaces/CounterbookTypes.sol";
import {FeeMath} from "../../src/libraries/FeeMath.sol";
import {HyperCoreReader} from "../../src/libraries/HyperCoreReader.sol";
import {HyperCoreSim} from "../utils/HyperCoreSim.sol";
import {MockUSDC, MockMode, PrecompileMock} from "../utils/Mocks.sol";
import {DeployConfig} from "../../script/DeployConfig.sol";

/// @notice Random sequences of swaps, deposits, redemptions, claims, pokes, fills, sweeps,
/// recenters, market moves and attacks. Ghost flags record any invariant violation.
contract Handler is Test {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    uint64 internal constant BID = 62_844_000;
    uint64 internal constant ASK = 62_845_000;
    uint64 internal constant ORACLE = 628_535;

    IPoolManager internal manager;
    PoolSwapTest internal router;
    PoolModifyLiquidityTest internal lpRouter;
    CounterbookHook internal hook;
    CounterbookVault internal vault;
    CoreAgent internal agent;
    HyperCoreSim internal sim;
    MockUSDC internal usdc;
    PoolKey internal key;
    address internal curator;

    address[3] internal actors;
    address public stranger = makeAddr("stranger");
    uint64 internal bid = BID;
    uint64 internal ask = ASK;

    // ghost state
    bool public ghostUnauthorizedLiquidity;
    bool public ghostGuardBypassed;
    bool public ghostPpsDropped;
    bool public ghostAgentOpen;
    bool public ghostSwapReverted;
    uint256 public calls;

    constructor(
        IPoolManager manager_,
        PoolSwapTest router_,
        CounterbookHook hook_,
        CounterbookVault vault_,
        HyperCoreSim sim_,
        MockUSDC usdc_,
        address curator_
    ) {
        manager = manager_;
        router = router_;
        hook = hook_;
        vault = vault_;
        agent = CoreAgent(payable(vault_.coreAgent()));
        sim = sim_;
        usdc = usdc_;
        key = vault_.poolKey();
        curator = curator_;
        lpRouter = new PoolModifyLiquidityTest(manager_);
        actors = [makeAddr("actor0"), makeAddr("actor1"), makeAddr("actor2")];
        usdc.approve(address(router), type(uint256).max);
        usdc.approve(address(lpRouter), type(uint256).max);
    }

    receive() external payable {}

    function _bn() internal view returns (uint256) {
        return vm.getBlockNumber();
    }

    function _ppsX18() internal view returns (bool ok, uint256 pps) {
        uint256 supply = vault.totalSupply();
        if (supply == 0) return (false, 0);
        Nav memory n = vault.nav();
        if (n.priceX18 == 0) return (false, 0);
        uint256 navX18 = FeeMath.value0X18(n.amount0 > n.claims0 ? n.amount0 - n.claims0 : 0, n.priceX18, 18)
            + FeeMath.value1X18(n.amount1 > n.claims1 ? n.amount1 - n.claims1 : 0, 6);
        return (true, navX18 * 1e18 / supply);
    }

    /// @dev I7 tolerance: NAV values the position at the reference with floor rounding, so one
    /// operation can move NAV by up to ~1 raw unit of each token (1e-6 USDC dominates). In PPS
    /// (human quote * 1e18 per share) that is 2e12 * 1e18 / supply, plus 2 for the division.
    function _ppsTol() internal view returns (uint256) {
        return 2e12 * 1e18 / vault.totalSupply() + 2;
    }

    function _arb() internal {
        uint160 target = FeeMath.refSqrtPriceX96(FeeMath.bboMid(bid, ask), 2, 18, 6);
        (uint160 sqrtP,,,) = manager.getSlot0(key.toId());
        if (sqrtP == target) return;
        bool zeroForOne = sqrtP > target;
        uint256 big = zeroForOne ? 100_000 ether : 1e13;
        if (zeroForOne) vm.deal(address(this), address(this).balance + big);
        else usdc.mint(address(this), big);
        try router.swap{value: zeroForOne ? big : 0, gas: 600_000}(
            key, SwapParams(zeroForOne, -int256(big), target), PoolSwapTest.TestSettings(false, false), ""
        ) {}
            catch {}
    }

    // ------------------------------------------------------------------ user flows

    function deposit(uint256 actorSeed, uint256 a0, uint256 a1) external {
        calls++;
        address actor = actors[actorSeed % 3];
        a0 = bound(a0, 1e15, 200 ether);
        a1 = bound(a1, 1e3, 15_000e6);
        vm.deal(actor, actor.balance + a0);
        usdc.mint(actor, a1);
        (bool okBefore, uint256 ppsBefore) = _ppsX18();
        vm.startPrank(actor);
        usdc.approve(address(vault), a1);
        try vault.deposit{value: a0}(a0, a1, 0, actor) returns (uint256 sh, uint256, uint256) {
            (bool okAfter, uint256 ppsAfter) = _ppsX18();
            if (okBefore && okAfter && ppsAfter + _ppsTol() < ppsBefore) {
                ghostPpsDropped = true;
                console2.log("deposit drop", ppsBefore, ppsAfter);
                console2.log("a0 a1 shares", a0, a1, sh);
            }
        } catch {}
        vm.stopPrank();
    }

    function redeem(uint256 actorSeed, uint256 fracSeed) external {
        calls++;
        address actor = actors[actorSeed % 3];
        uint256 bal = vault.balanceOf(actor);
        if (bal == 0) return;
        uint256 shares = bal * bound(fracSeed, 1, 100) / 100;
        if (shares == 0) return;
        (bool okBefore, uint256 ppsBefore) = _ppsX18();
        vm.prank(actor);
        Nav memory nb = vault.nav();
        try vault.redeem(shares, 0, 0, actor) returns (uint256 o0, uint256 o1, uint256 c0, uint256 c1) {
            (bool okAfter, uint256 ppsAfter) = _ppsX18();
            if (okBefore && okAfter && vault.totalSupply() > 1e15 && ppsAfter + _ppsTol() < ppsBefore) {
                ghostPpsDropped = true;
                Nav memory na = vault.nav();
                console2.log("redeem drop", ppsBefore, ppsAfter);
                console2.log("shares", shares, "supply", vault.totalSupply());
                console2.log("out", o0, o1);
                console2.log("claim", c0, c1);
                console2.log("pool0", nb.pool0, na.pool0);
                console2.log("pool1", nb.pool1, na.pool1);
                console2.log("evm0", nb.evm0, na.evm0);
                console2.log("evm1", nb.evm1, na.evm1);
                console2.log("core0", nb.core0, na.core0);
                console2.log("core1", nb.core1, na.core1);
                console2.log("claims", na.claims0, na.claims1);
            }
        } catch {}
    }

    function claim(uint256 actorSeed) external {
        calls++;
        address actor = actors[actorSeed % 3];
        vm.prank(actor);
        try vault.claim(actor) {} catch {}
    }

    function swap(bool zeroForOne, uint256 amount) external {
        calls++;
        amount = zeroForOne ? bound(amount, 1e12, 40 ether) : bound(amount, 1e4, 2_500e6);
        // A pool already pinned at the price limit (no liquidity left in that direction) makes the
        // PoolManager revert with PriceLimitAlreadyExceeded before any hook runs; skip that case.
        (uint160 sqrtP,,,) = manager.getSlot0(key.toId());
        if (zeroForOne ? sqrtP <= TickMath.MIN_SQRT_PRICE + 1 : sqrtP >= TickMath.MAX_SQRT_PRICE - 1) return;
        if (zeroForOne) vm.deal(address(this), address(this).balance + amount);
        else usdc.mint(address(this), amount);
        try router.swap{value: zeroForOne ? amount : 0}(
            key,
            SwapParams(
                zeroForOne,
                -int256(amount),
                zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            ),
            PoolSwapTest.TestSettings(false, false),
            ""
        ) {}
        catch (bytes memory reason) {
            ghostSwapReverted = true;
            console2.log("swap reverted, zeroForOne", zeroForOne, amount);
            console2.logBytes(reason);
        }
    }

    function arb() external {
        calls++;
        _arb();
    }

    // ------------------------------------------------------------------ maintenance

    function poke() external {
        calls++;
        try hook.poke() {} catch {}
    }

    function sweep() external {
        calls++;
        try vault.sweep() {} catch {}
    }

    function recenter() external {
        calls++;
        try vault.recenter() {} catch {}
    }

    function crystallize() external {
        calls++;
        try vault.crystallize() {} catch {}
    }

    function roll(uint256 blocks) external {
        calls++;
        vm.roll(_bn() + bound(blocks, 1, 40));
    }

    function process() external {
        calls++;
        sim.process();
    }

    function fill(uint256 seed) external {
        calls++;
        uint256 n = sim.ordersLength();
        if (n == 0) return;
        uint256 i = seed % n;
        (,,,, uint64 sz, bool live) = sim.orders(i);
        if (!live) return;
        sim.fill(i, uint64(bound(seed, 1, sz)) / 1e6 * 1e6);
    }

    function moveMarket(int256 bps) external {
        calls++;
        bps = bound(bps, -150, 150);
        bid = uint64(uint256(int256(uint256(bid)) * (10_000 + bps) / 10_000));
        ask = bid + uint64(uint256(bid) / 60_000) + 1;
        sim.setMarket(bid, ask, uint64(uint256(bid) / 100));
        _arb();
    }

    /// @dev Audit H-1 path: a resting maker order, a large redemption that claims the held funds,
    /// then the order fills; the redemption must not move value from the remaining holders.
    function restingThenRedeem(uint256 actorSeed, uint256 fracSeed) external {
        calls++;
        try hook.poke() {} catch {}
        vm.roll(_bn() + 2);
        sim.process();
        address actor = actors[actorSeed % 3];
        uint256 bal = vault.balanceOf(actor);
        if (bal != 0) {
            uint256 shares = bal * bound(fracSeed, 50, 100) / 100;
            (bool okBefore, uint256 ppsBefore) = _ppsX18();
            vm.prank(actor);
            try vault.redeem(shares, 0, 0, actor) {
                (bool okAfter, uint256 ppsAfter) = _ppsX18();
                if (okBefore && okAfter && vault.totalSupply() > 1e15 && ppsAfter + _ppsTol() < ppsBefore) {
                    ghostPpsDropped = true;
                    console2.log("RTR first redeem drop", ppsBefore, ppsAfter);
                }
            } catch {}
        }
        uint128 cloid = hook.liveOrder().cloid;
        if (cloid != 0 && sim.findOrder(cloid) != type(uint256).max) sim.fillCloid(cloid);
        // another holder redeems after the fill (the deficit case)
        address other = actors[(actorSeed % 3 + 1) % 3];
        uint256 obal = vault.balanceOf(other);
        if (obal != 0) {
            (bool okB, uint256 pB) = _ppsX18();
            vm.prank(other);
            Nav memory nb = vault.nav();
            try vault.redeem(obal / 2 + 1, 0, 0, other) returns (
                uint256 o0, uint256 o1, uint256 c0, uint256 c1
            ) {
                (bool okA, uint256 pA) = _ppsX18();
                if (okB && okA && vault.totalSupply() > 1e15 && pA + _ppsTol() < pB) {
                    ghostPpsDropped = true;
                    Nav memory na = vault.nav();
                    console2.log("RTR second redeem drop", pB, pA);
                    console2.log("out/claim0", o0, c0);
                    console2.log("out/claim1", o1, c1);
                    console2.log("claims0 b/a", nb.claims0, na.claims0);
                    console2.log("core0 b/a", nb.core0, na.core0);
                    console2.log("evm0 b/a", nb.evm0, na.evm0);
                    console2.log("pool0 b/a", nb.pool0, na.pool0);
                    console2.log("claims1 b/a", nb.claims1, na.claims1);
                    console2.log("core1 b/a", nb.core1, na.core1);
                    console2.log("evm1 b/a", nb.evm1, na.evm1);
                    console2.log("pool1 b/a", nb.pool1, na.pool1);
                    console2.log("transit b", nb.transit0, nb.transit1);
                }
            } catch {}
        }
    }

    // ------------------------------------------------------------------ attacks / guard probes

    /// @dev I6: with a failed read, every NAV-priced action must revert.
    function probeGuards(uint8 which, uint8 mode) external {
        calls++;
        address[3] memory pcs = [HyperCoreReader.BBO, HyperCoreReader.ORACLE_PX, HyperCoreReader.SPOT_BALANCE];
        address pc = pcs[which % 3];
        mode = uint8(bound(mode, 1, MockMode.COUNT - 1));
        if (pc == HyperCoreReader.SPOT_BALANCE && mode == MockMode.ZERO) mode = MockMode.REVERT;
        PrecompileMock(pc).setMode(mode);
        address actor = actors[0];
        vm.deal(actor, actor.balance + 1 ether);
        vm.startPrank(actor);
        try vault.deposit{value: 1 ether}(1 ether, 0, 0, actor) {
            ghostGuardBypassed = true;
        } catch {}
        if (vault.balanceOf(actor) > 0) {
            try vault.redeem(1, 0, 0, actor) {
                ghostGuardBypassed = true;
            } catch {}
        }
        vm.stopPrank();
        try vault.recenter() {
            ghostGuardBypassed = true;
        } catch {}
        try vault.crystallize() {
            ghostGuardBypassed = true;
        } catch {}
        PrecompileMock(pc).setMode(MockMode.NORMAL);
    }

    /// @dev I3: nobody but the vault can add liquidity.
    function attackAddLiquidity(int24 tickSeed, uint128 liq) external {
        calls++;
        int24 lower = int24(bound(tickSeed, -240_000, -230_000)) / 10 * 10;
        liq = uint128(bound(liq, 1e6, 1e15));
        vm.deal(address(this), address(this).balance + 100 ether);
        usdc.mint(address(this), 100_000e6);
        try lpRouter.modifyLiquidity{value: 100 ether}(
            key, ModifyLiquidityParams(lower, lower + 1_000, int256(uint256(liq)), bytes32(0)), ""
        ) {
            ghostUnauthorizedLiquidity = true;
        } catch {}
    }

    /// @dev I4 / I5: strangers (and the curator) cannot reach the agent or move vault funds.
    function attackAgent(uint64 amount, uint128 cloid) external {
        calls++;
        address[2] memory who = [stranger, curator];
        for (uint256 i = 0; i < 2; i++) {
            vm.startPrank(who[i]);
            try agent.sendToEvm(true, amount) {
                ghostAgentOpen = true;
            } catch {}
            try agent.withdrawToVault(0, 0) {
                ghostAgentOpen = true;
            } catch {}
            try agent.placeOrder(false, 6_284_700_000, 1e8, 1, cloid) {
                ghostAgentOpen = true;
            } catch {}
            try agent.cancelOrder(cloid) {
                ghostAgentOpen = true;
            } catch {}
            try hook.syncInventory(0, 0, 0, 0, 0) {
                ghostAgentOpen = true;
            } catch {}
            vm.stopPrank();
        }
    }

    /// @dev Curator powers are bounded: proposals outside Bounds revert; valid ones only take
    /// effect after the delay (and never move funds).
    function curatorPropose(uint24 baseFee, uint32 gamma) external {
        calls++;
        Params memory p = DeployConfig.mainnetParams();
        p.baseFee = uint24(bound(baseFee, p.minFee, p.maxFee));
        p.gamma = uint32(bound(gamma, 0, 40_000)); // half of the range is out of bounds (max 20_000)
        vm.prank(curator);
        try vault.proposeParams(p) {
            if (p.gamma > 20_000) ghostGuardBypassed = true;
        } catch {}
        try vault.activateParams() {} catch {}
    }

    function lpPositionLiquidity() external view returns (uint128 liq) {
        (liq,,) = manager.getPositionInfo(key.toId(), address(lpRouter), -235_000, -234_000, bytes32(0));
    }
}
