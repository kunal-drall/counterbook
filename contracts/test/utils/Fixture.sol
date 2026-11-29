// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, Vm} from "forge-std/Test.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {HookMiner} from "@uniswap/v4-periphery/src/utils/HookMiner.sol";

import {CounterbookHook} from "../../src/CounterbookHook.sol";
import {CounterbookVault} from "../../src/CounterbookVault.sol";
import {CoreAgent} from "../../src/CoreAgent.sol";
import {FeeMath} from "../../src/libraries/FeeMath.sol";
import {
    Params,
    Bounds,
    Nav,
    MandateConfig,
    HookConfig,
    VaultConfig
} from "../../src/interfaces/CounterbookTypes.sol";
import {DeployConfig} from "../../script/DeployConfig.sol";
import {HyperCoreSim} from "./HyperCoreSim.sol";
import {MockUSDC, MockCoreDepositWallet} from "./Mocks.sol";

/// @notice Shared deployment for integration-style tests: a real v4 PoolManager, a mined hook
/// address, the vault (which deploys its CoreAgent), mocks etched at the HyperCore precompiles and
/// CoreWriter, and the exchange simulator. Mainnet presets with a mock USDC.
abstract contract Fixture is Test {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    // Live mainnet reads from 2026-11-28 (PROTOCOL_DESIGN 4.3).
    uint64 internal constant BID = 62_844_000;
    uint64 internal constant ASK = 62_845_000;
    uint64 internal constant ORACLE = 628_535;

    uint160 internal constant HOOK_FLAGS = uint160(
        Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_SWAP_FLAG
            | Hooks.AFTER_SWAP_FLAG
    );

    PoolManager internal manager;
    PoolSwapTest internal swapRouter;
    MockUSDC internal usdc;
    MockCoreDepositWallet internal cdw;
    HyperCoreSim internal sim;
    CounterbookHook internal hook;
    CounterbookVault internal vault;
    CoreAgent internal agent;
    PoolKey internal key;

    MandateConfig internal mandate;
    Params internal params;
    Bounds internal bounds;

    address internal curator = makeAddr("curator");
    address internal protocol = makeAddr("protocol");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");

    function setUp() public virtual {
        vm.roll(100);
        vm.fee(1 gwei); // EVM base fee: prices the HyperCore -> HyperEVM transfer gas the vault checks
        usdc = new MockUSDC();
        cdw = new MockCoreDepositWallet(usdc);
        sim = new HyperCoreSim(usdc, cdw, 107, 159, 150, 0, 2);
        sim.install();
        (uint64 bid0, uint64 ask0, uint64 orc0) = _initialMarket();
        sim.setMarket(bid0, ask0, orc0);

        manager = new PoolManager(address(this));
        swapRouter = new PoolSwapTest(manager);
        usdc.approve(address(swapRouter), type(uint256).max);

        mandate = DeployConfig.mandate(address(usdc), address(cdw), 107, 159, 150);
        params = _params();
        bounds = _bounds();
        _deploy(_hookConfig(), _vaultConfig());
    }

    function _initialMarket() internal pure virtual returns (uint64 bid, uint64 ask, uint64 oraclePx) {
        return (BID, ASK, ORACLE);
    }

    function _hookConfig() internal pure virtual returns (HookConfig memory) {
        return DeployConfig.mainnetHookConfig();
    }

    function _vaultConfig() internal virtual returns (VaultConfig memory) {
        return DeployConfig.mainnetVaultConfig(curator, protocol);
    }

    function _params() internal pure virtual returns (Params memory) {
        return DeployConfig.mainnetParams();
    }

    function _bounds() internal pure virtual returns (Bounds memory) {
        return DeployConfig.mainnetBounds();
    }

    function _deploy(HookConfig memory hc, VaultConfig memory vc) internal {
        bytes memory args = abi.encode(address(manager), mandate, hc, address(this));
        (address predicted, bytes32 salt) =
            HookMiner.find(address(this), HOOK_FLAGS, type(CounterbookHook).creationCode, args);
        hook = new CounterbookHook{salt: salt}(IPoolManager(address(manager)), mandate, hc, address(this));
        require(address(hook) == predicted, "fixture: hook address");

        vault = new CounterbookVault(
            IPoolManager(address(manager)),
            address(hook),
            mandate,
            vc,
            bounds,
            params,
            "Counterbook HYPE/USDC",
            "cbHYPE"
        );
        agent = CoreAgent(payable(vault.coreAgent()));
        hook.wire(address(vault));
        key = vault.poolKey();
        (uint64 bid0, uint64 ask0,) = _initialMarket();
        manager.initialize(key, _refSqrt(bid0, ask0));
        sim.setExists(address(agent), true);
    }

    receive() external payable {}

    /// @dev Advances `n` blocks. Uses vm.getBlockNumber(): under via_ir `block.number` is treated as
    /// constant inside one call frame, so `vm.roll(block.number + n)` does not accumulate.
    function _roll(uint256 n) internal {
        vm.roll(vm.getBlockNumber() + n);
    }

    function _bn() internal view returns (uint256) {
        return vm.getBlockNumber();
    }

    // ------------------------------------------------------------------ helpers

    function _refSqrt(uint64 bid, uint64 ask) internal pure returns (uint160) {
        return FeeMath.refSqrtPriceX96(FeeMath.bboMid(bid, ask), 2, 18, 6);
    }

    function _deposit(address user, uint256 amount0, uint256 amount1) internal returns (uint256 shares) {
        vm.deal(user, user.balance + amount0);
        usdc.mint(user, amount1);
        vm.startPrank(user);
        usdc.approve(address(vault), amount1);
        (shares,,) = vault.deposit{value: amount0}(amount0, amount1, 0, user);
        vm.stopPrank();
    }

    /// @notice Deposits `amount0` of HYPE plus whatever USDC the vault's ratio asks for.
    function _depositRatio(address user, uint256 amount0) internal returns (uint256 shares) {
        (,, uint256 used1) = vault.quoteDeposit(amount0, type(uint128).max);
        shares = _deposit(user, amount0, used1);
    }

    /// @notice Exact-input swap through the real PoolManager. Returns the swapper's delta.
    function _swap(bool zeroForOne, uint256 amountIn) internal returns (BalanceDelta delta) {
        if (zeroForOne) {
            vm.deal(address(this), address(this).balance + amountIn);
        } else {
            usdc.mint(address(this), amountIn);
        }
        delta = swapRouter.swap{value: zeroForOne ? amountIn : 0}(
            key,
            SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -int256(amountIn),
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            PoolSwapTest.TestSettings({takeClaims: false, settleUsingBurn: false}),
            ""
        );
    }

    /// @notice Swaps until the pool price is within `tolPips` of the reference mid (arbitrage stand-in).
    function _arbToRef() internal {
        uint160 target = _refSqrt(BID, ASK);
        _arbTo(target);
    }

    /// @dev Arbitrage swaps carry less gas than the hook's loop floor, so they never dispatch orders
    /// and tests stay deterministic (the loop is exercised explicitly through swaps and poke()).
    function _arbTo(uint160 target) internal {
        (uint160 sqrtP,,,) = IPoolManager(address(manager)).getSlot0(key.toId());
        if (sqrtP == target) return;
        bool zeroForOne = sqrtP > target;
        uint256 big = zeroForOne ? 1_000_000 ether : 1e15;
        if (zeroForOne) vm.deal(address(this), address(this).balance + big);
        else usdc.mint(address(this), big);
        swapRouter.swap{value: zeroForOne ? big : 0, gas: 600_000}(
            key,
            SwapParams({zeroForOne: zeroForOne, amountSpecified: -int256(big), sqrtPriceLimitX96: target}),
            PoolSwapTest.TestSettings({takeClaims: false, settleUsingBurn: false}),
            ""
        );
    }

    function _poolSqrt() internal view returns (uint160 sqrtP) {
        (sqrtP,,,) = IPoolManager(address(manager)).getSlot0(key.toId());
    }

    /// @notice Standard seed: 1000 HYPE + 62,844.5 USDC, sweep 20% to Core, recenter the rest.
    function _seed() internal returns (uint256 shares) {
        shares = _deposit(alice, 1000 ether, 62_844_500_000);
        vault.sweep();
        _roll(5);
        sim.process();
        vault.recenter();
    }

    /// @notice Last `SwapPriced` fee and the PoolManager `Swap` fee from recorded logs.
    function _feesFromLogs(Vm.Log[] memory logs) internal view returns (uint24 hookFee, uint24 poolFee) {
        bytes32 swapPricedSig = keccak256("SwapPriced(bool,uint24,int256,uint256,int256,uint8,uint64,uint64)");
        bytes32 swapSig = keccak256("Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)");
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == address(hook) && logs[i].topics[0] == swapPricedSig) {
                (, hookFee,,,,,,) =
                    abi.decode(logs[i].data, (bool, uint24, int256, uint256, int256, uint8, uint64, uint64));
            }
            if (logs[i].emitter == address(manager) && logs[i].topics[0] == swapSig) {
                (,,,,, poolFee) = abi.decode(logs[i].data, (int128, int128, uint160, uint128, int24, uint24));
            }
        }
    }
}
