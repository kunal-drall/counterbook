// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {HookMiner} from "@uniswap/v4-periphery/src/utils/HookMiner.sol";
import {StateView} from "@uniswap/v4-periphery/src/lens/StateView.sol";

import {CounterbookHook} from "src/CounterbookHook.sol";
import {CounterbookVault} from "src/CounterbookVault.sol";
import {PostQuantumCurator} from "src/PostQuantumCurator.sol";
import {FeeMath} from "src/libraries/FeeMath.sol";
import {Params, Bounds, MandateConfig, HookConfig, VaultConfig} from "src/interfaces/CounterbookTypes.sol";
import {DeployConfig} from "script/DeployConfig.sol";
import {
    BboMock,
    PxMock,
    SpotBalanceMock,
    UserExistsMock,
    HypeSystemMock,
    MockCoreDepositWallet,
    MockUSDC
} from "test/utils/Mocks.sol";
import {DevnetCoreWriter} from "./DevnetCoreWriter.sol";

/// @notice The local devnet deployment (run by tools/local-devnet/devnet.mjs against anvil only:
/// `forge script ... --rpc-url http://127.0.0.1:8545 --broadcast --unlocked --sender <anvil account>`).
///
/// 1. HyperCore mocks (contracts/test/utils/Mocks.sol, plus DevnetCoreWriter) at throwaway addresses,
///    logged as `MOCK <name> <address>`. devnet.mjs copies their runtime code to the real addresses with
///    anvil_setCode: precompiles 0x0801/0x0807/0x0808/0x080e/0x0810, CoreWriter 0x3333..3333, the HYPE
///    system address 0x2222..2222, and USDC / Circle's CoreDepositWallet at their mainnet addresses. The
///    CoreDepositWallet mock takes its token as an immutable, so it is built with the mainnet USDC address.
/// 2. Counterbook, same flow as script/Deploy.s.sol (DeployBase.run) with the mainnet mandate, Params,
///    HookConfig and VaultConfig. Differences, all local-only:
///  - Uniswap v4 PoolManager and StateView are deployed here (anvil has no Uniswap), as DeployTestnet does.
///  - Bounds are DeployConfig.mainnetBounds() with a short parameter delay and crystallization interval
///    (DEVNET_PARAM_DELAY_BLOCKS, DEVNET_CRYSTALLIZE_EVERY_BLOCKS) so a curator change and a
///    crystallization fit in a demo. Both are visible on-chain through vault.bounds().
///  - A PoolSwapTest router (v4-core) is deployed for the scenario's swaps.
///  - With PQ_ROOT set (devnet.mjs sets it), the vault's curator is a PostQuantumCurator over the devnet's
///    public test hash-based key (PQ_ROOT / PQ_SEED / PQ_HEIGHT), in hybrid mode with the CURATOR account as
///    its operator. Every curator action then needs a hash-based signature verified on-chain.
///  - The record goes to packages/sdk/src/deployments/local.json (gitignored), never to the committed
///    contracts/deployments/<chainId>.json or packages/sdk/src/deployments/<chainId>.json.
contract Devnet is Script {
    using PoolIdLibrary for PoolKey;

    uint160 internal constant HOOK_FLAGS = uint160(
        Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_SWAP_FLAG
            | Hooks.AFTER_SWAP_FLAG
    );

    struct Out {
        address poolManager;
        address stateView;
        address hook;
        address vault;
        address coreAgent;
        address swapRouter;
        address postQuantumCurator;
        bytes32 poolId;
        uint160 sqrtPriceX96;
    }

    function run() external returns (Out memory d) {
        require(block.chainid == 999 || block.chainid == 31337, "Devnet: local anvil only");
        address deployer = msg.sender;
        uint64 refBid = uint64(vm.envUint("REF_BID"));
        uint64 refAsk = uint64(vm.envUint("REF_ASK"));
        require(refBid != 0 && refAsk >= refBid, "REF_BID / REF_ASK");
        address curatorOperator = vm.envOr("CURATOR", deployer);
        address curator = curatorOperator;
        bytes32 pqRoot = vm.envOr("PQ_ROOT", bytes32(0));
        address recipient = vm.envOr("PROTOCOL_FEE_RECIPIENT", deployer);
        bytes32 salt = vm.envOr("SALT", bytes32(uint256(0xC0B)));

        MandateConfig memory m = DeployConfig.mainnetMandate();
        HookConfig memory hc = DeployConfig.mainnetHookConfig();
        Bounds memory b = DeployConfig.mainnetBounds();
        b.paramDelayBlocks = uint64(vm.envOr("DEVNET_PARAM_DELAY_BLOCKS", uint256(30)));
        b.crystallizeEveryBlocks = uint64(vm.envOr("DEVNET_CRYSTALLIZE_EVERY_BLOCKS", uint256(60)));

        vm.startBroadcast(deployer);
        _mock("BboMock", address(new BboMock()));
        _mock("PxMock", address(new PxMock()));
        _mock("SpotBalanceMock", address(new SpotBalanceMock()));
        _mock("UserExistsMock", address(new UserExistsMock()));
        _mock("HypeSystemMock", address(new HypeSystemMock()));
        _mock("DevnetCoreWriter", address(new DevnetCoreWriter()));
        _mock("MockUSDC", address(new MockUSDC()));
        _mock("MockCoreDepositWallet", address(new MockCoreDepositWallet(IERC20(DeployConfig.MAINNET_USDC))));

        d.poolManager = address(new PoolManager{salt: salt}(deployer));
        d.stateView = address(new StateView{salt: salt}(IPoolManager(d.poolManager)));

        if (pqRoot != bytes32(0)) {
            d.postQuantumCurator = address(
                new PostQuantumCurator(pqRoot, vm.envBytes32("PQ_SEED"), uint8(vm.envUint("PQ_HEIGHT")), curatorOperator)
            );
            curator = d.postQuantumCurator;
        }

        bytes memory hookArgs = abi.encode(d.poolManager, m, hc, deployer);
        (address predicted, bytes32 hookSalt) = HookMiner.find(
            DeployConfig.CREATE2_DEPLOYER, HOOK_FLAGS, type(CounterbookHook).creationCode, hookArgs
        );
        CounterbookHook hook = new CounterbookHook{salt: hookSalt}(IPoolManager(d.poolManager), m, hc, deployer);
        require(address(hook) == predicted, "hook address mismatch");
        d.hook = address(hook);

        CounterbookVault vault = new CounterbookVault{salt: salt}(
            IPoolManager(d.poolManager),
            d.hook,
            m,
            DeployConfig.mainnetVaultConfig(curator, recipient),
            b,
            DeployConfig.mainnetParams(),
            "Counterbook HYPE/USDC",
            "cbHYPE"
        );
        d.vault = address(vault);
        d.coreAgent = vault.coreAgent();

        hook.wire(d.vault);
        PoolKey memory key = vault.poolKey();
        d.sqrtPriceX96 =
            FeeMath.refSqrtPriceX96(FeeMath.bboMid(refBid, refAsk), m.szDecimalsBase, m.decimals0, m.decimals1);
        IPoolManager(d.poolManager).initialize(key, d.sqrtPriceX96);
        d.poolId = PoolId.unwrap(key.toId());

        d.swapRouter = address(new PoolSwapTest(IPoolManager(d.poolManager)));
        vm.stopBroadcast();

        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast)) _write(d, key, curator, curatorOperator, recipient, deployer, b);
        console2.log("poolManager", d.poolManager);
        console2.log("stateView", d.stateView);
        console2.log("hook", d.hook);
        console2.log("vault", d.vault);
        console2.log("coreAgent", d.coreAgent);
        console2.log("swapRouter", d.swapRouter);
        console2.log("postQuantumCurator", d.postQuantumCurator);
    }

    function _mock(string memory name, address at) internal pure {
        console2.log(string.concat("MOCK ", name, " ", vm.toString(at)));
    }

    /// @dev SDK Deployment format (see packages/sdk/src/deployments/index.ts) plus a `devnet` block.
    /// `txs` and `deployBlock` are filled from the broadcast receipts by devnet.mjs.
    function _write(
        Out memory d,
        PoolKey memory key,
        address curator,
        address curatorOperator,
        address recipient,
        address deployer,
        Bounds memory b
    ) internal {
        string memory pk = "poolKey";
        vm.serializeAddress(pk, "currency0", Currency.unwrap(key.currency0));
        vm.serializeAddress(pk, "currency1", Currency.unwrap(key.currency1));
        vm.serializeUint(pk, "fee", key.fee);
        vm.serializeInt(pk, "tickSpacing", key.tickSpacing);
        string memory poolKeyJson = vm.serializeAddress(pk, "hooks", address(key.hooks));

        string memory un = "uniswap";
        vm.serializeAddress(un, "poolManager", d.poolManager);
        string memory uniswapJson = vm.serializeAddress(un, "stateView", d.stateView);

        string memory dv = "devnet";
        vm.serializeString(dv, "note", "Local anvil devnet. Not a deployment on any public network.");
        vm.serializeAddress(dv, "deployer", deployer);
        vm.serializeAddress(dv, "curator", curator);
        vm.serializeAddress(dv, "curatorOperator", curatorOperator);
        vm.serializeAddress(dv, "postQuantumCurator", d.postQuantumCurator);
        vm.serializeAddress(dv, "protocolFeeRecipient", recipient);
        vm.serializeAddress(dv, "swapRouter", d.swapRouter);
        vm.serializeUint(dv, "sqrtPriceX96", d.sqrtPriceX96);
        vm.serializeUint(dv, "paramDelayBlocks", b.paramDelayBlocks);
        string memory devnetJson = vm.serializeUint(dv, "crystallizeEveryBlocks", b.crystallizeEveryBlocks);

        string memory k = "record";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeAddress(k, "hook", d.hook);
        vm.serializeAddress(k, "vault", d.vault);
        vm.serializeAddress(k, "coreAgent", d.coreAgent);
        vm.serializeBytes32(k, "poolId", d.poolId);
        vm.serializeString(k, "poolKey", poolKeyJson);
        vm.serializeUint(k, "deployBlock", block.number);
        vm.serializeString(k, "txs", "{}");
        vm.serializeString(k, "uniswap", uniswapJson);
        string memory json = vm.serializeString(k, "devnet", devnetJson);
        vm.writeJson(json, string.concat(vm.projectRoot(), "/../packages/sdk/src/deployments/local.json"));
    }
}
