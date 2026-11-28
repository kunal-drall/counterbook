// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {HookMiner} from "@uniswap/v4-periphery/src/utils/HookMiner.sol";
import {StateView} from "@uniswap/v4-periphery/src/lens/StateView.sol";

import {CounterbookHook} from "../src/CounterbookHook.sol";
import {CounterbookVault} from "../src/CounterbookVault.sol";
import {FeeMath} from "../src/libraries/FeeMath.sol";
import {Params, Bounds, MandateConfig, HookConfig, VaultConfig} from "../src/interfaces/CounterbookTypes.sol";
import {DeployConfig} from "./DeployConfig.sol";

/// @notice Shared deployment flow. Never run with --broadcast without the integrator's approval.
///
/// Environment:
///   REF_BID, REF_ASK   HyperCore BBO of the mandate's spot asset right before deploying, in
///                      precompile units (human * 10^(8 - szDecimals)). Required: forge simulates
///                      without HyperEVM precompiles, so the script cannot read them itself.
///                      e.g. cast call 0x000000000000000000000000000000000000080e \
///                             $(cast abi-encode "f(uint32)" 11035) --rpc-url $RPC
///   CURATOR            curator address (default: deployer)
///   PROTOCOL_FEE_RECIPIENT  (default: deployer)
///   SALT               optional bytes32 salt for the vault (and testnet PoolManager)
///
/// Signing: use a keystore, never a raw key:
///   forge script script/Deploy.s.sol:DeployTestnet --rpc-url hyperevm_testnet \
///     --account counterbook-testnet --password-file <path> --sender <address>
/// Add --broadcast only when approved. The vault is larger than a HyperEVM small block allows, so
/// the deployer must have big blocks enabled first (see contracts/README.md, Deploy runbook).
abstract contract DeployBase is Script {
    using PoolIdLibrary for PoolKey;

    uint160 internal constant HOOK_FLAGS = uint160(
        Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_SWAP_FLAG
            | Hooks.AFTER_SWAP_FLAG
    );

    struct Deployment {
        address poolManager;
        address stateView;
        address hook;
        address vault;
        address coreAgent;
        bytes32 poolId;
        uint160 sqrtPriceX96;
    }

    function _mandate() internal pure virtual returns (MandateConfig memory);
    function _params() internal pure virtual returns (Params memory);
    function _bounds() internal pure virtual returns (Bounds memory);
    function _hookConfig() internal pure virtual returns (HookConfig memory);
    function _vaultConfig(address curator, address recipient)
        internal
        pure
        virtual
        returns (VaultConfig memory);
    function _poolManager(address deployer, bytes32 salt) internal virtual returns (address);
    function _stateView(address poolManager, bytes32 salt) internal virtual returns (address);
    function _label() internal pure virtual returns (string memory);

    function run() external returns (Deployment memory d) {
        address deployer = msg.sender;
        uint64 refBid = uint64(vm.envUint("REF_BID"));
        uint64 refAsk = uint64(vm.envUint("REF_ASK"));
        require(refBid != 0 && refAsk >= refBid, "REF_BID / REF_ASK");
        address curator = vm.envOr("CURATOR", deployer);
        address recipient = vm.envOr("PROTOCOL_FEE_RECIPIENT", deployer);
        bytes32 salt = vm.envOr("SALT", bytes32(uint256(0xC0B)));

        MandateConfig memory m = _mandate();
        HookConfig memory hc = _hookConfig();

        vm.startBroadcast(deployer);
        d.poolManager = _poolManager(deployer, salt);
        d.stateView = _stateView(d.poolManager, salt);

        // 1. Hook at a mined CREATE2 address carrying exactly the four permission flags.
        bytes memory hookArgs = abi.encode(d.poolManager, m, hc, deployer);
        (address predicted, bytes32 hookSalt) = HookMiner.find(
            DeployConfig.CREATE2_DEPLOYER, HOOK_FLAGS, type(CounterbookHook).creationCode, hookArgs
        );
        CounterbookHook hook =
            new CounterbookHook{salt: hookSalt}(IPoolManager(d.poolManager), m, hc, deployer);
        require(address(hook) == predicted, "hook address mismatch");
        d.hook = address(hook);

        // 2. Vault (deploys its CoreAgent). VaultLib is linked and deployed by forge via CREATE2.
        CounterbookVault vault = new CounterbookVault{salt: salt}(
            IPoolManager(d.poolManager),
            d.hook,
            m,
            _vaultConfig(curator, recipient),
            _bounds(),
            _params(),
            "Counterbook HYPE/USDC",
            "cbHYPE"
        );
        d.vault = address(vault);
        d.coreAgent = vault.coreAgent();

        // 3. Wire (set-once) and initialize the single pool at the reference price.
        hook.wire(d.vault);
        PoolKey memory key = vault.poolKey();
        d.sqrtPriceX96 = FeeMath.refSqrtPriceX96(
            FeeMath.bboMid(refBid, refAsk), m.szDecimalsBase, m.decimals0, m.decimals1
        );
        IPoolManager(d.poolManager).initialize(key, d.sqrtPriceX96);
        d.poolId = PoolId.unwrap(key.toId());
        vm.stopBroadcast();

        _write(d, m, refBid, refAsk, curator, recipient, deployer);
        _writeSdk(d, vault.poolKey());
        console2.log("network", _label());
        console2.log("poolManager", d.poolManager);
        console2.log("hook", d.hook);
        console2.log("vault", d.vault);
        console2.log("coreAgent", d.coreAgent);
        console2.log("NEXT: activate the CoreAgent on HyperCore (>= 1 USDC to its Core account), then check");
        console2.log("      coreUserExists(coreAgent) == true before seeding. See contracts/README.md.");
    }

    function _write(
        Deployment memory d,
        MandateConfig memory m,
        uint64 refBid,
        uint64 refAsk,
        address curator,
        address recipient,
        address deployer
    ) internal {
        string memory k = "deployment";
        vm.serializeString(k, "network", _label());
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeAddress(k, "deployer", deployer);
        vm.serializeAddress(k, "poolManager", d.poolManager);
        vm.serializeAddress(k, "stateView", d.stateView);
        vm.serializeAddress(k, "hook", d.hook);
        vm.serializeAddress(k, "vault", d.vault);
        vm.serializeAddress(k, "coreAgent", d.coreAgent);
        vm.serializeAddress(k, "curator", curator);
        vm.serializeAddress(k, "protocolFeeRecipient", recipient);
        vm.serializeAddress(k, "quoteToken", m.quoteToken);
        vm.serializeBytes32(k, "poolId", d.poolId);
        vm.serializeUint(k, "sqrtPriceX96", d.sqrtPriceX96);
        vm.serializeUint(k, "refBid", refBid);
        vm.serializeUint(k, "refAsk", refAsk);
        vm.serializeUint(k, "spotAsset", m.spotAsset);
        vm.serializeUint(k, "perpIndex", m.perpIndex);
        vm.serializeUint(k, "coreTokenBase", m.coreTokenBase);
        vm.serializeUint(k, "deployBlock", block.number);
        // Only a real broadcast writes deployments/<chainId>.json (the app reads it). A dry run
        // writes <chainId>.dry-run.json so a simulation can never be mistaken for a deployment.
        bool broadcast = vm.isContext(VmSafe.ForgeContext.ScriptBroadcast);
        string memory json = vm.serializeString(
            k,
            "status",
            broadcast ? "broadcast (tx hashes in broadcast/)" : "dry run only: nothing was deployed"
        );
        string memory file = string.concat(
            vm.projectRoot(),
            "/deployments/",
            vm.toString(block.chainid),
            broadcast ? ".json" : ".dry-run.json"
        );
        vm.writeJson(json, file);
    }

    /// @dev Writes packages/sdk/src/deployments/<chainId>.json in the SDK's Deployment format, on a
    /// real broadcast only (a dry run goes to deployments/<chainId>.sdk.dry-run.json). `txs` starts
    /// empty and `deployBlock` is the simulated block: run script/record-deployment.py afterwards to
    /// fill both from the broadcast receipts.
    function _writeSdk(Deployment memory d, PoolKey memory key) internal {
        string memory pk = "sdkPoolKey";
        vm.serializeAddress(pk, "currency0", _unwrap(key.currency0));
        vm.serializeAddress(pk, "currency1", _unwrap(key.currency1));
        vm.serializeUint(pk, "fee", key.fee);
        vm.serializeInt(pk, "tickSpacing", key.tickSpacing);
        string memory poolKeyJson = vm.serializeAddress(pk, "hooks", address(key.hooks));

        string memory un = "sdkUniswap";
        string memory uniswapJson = vm.serializeAddress(un, "poolManager", d.poolManager);
        if (d.stateView != address(0)) uniswapJson = vm.serializeAddress(un, "stateView", d.stateView);

        string memory k = "sdkDeployment";
        vm.serializeAddress(k, "hook", d.hook);
        vm.serializeAddress(k, "vault", d.vault);
        vm.serializeAddress(k, "coreAgent", d.coreAgent);
        vm.serializeBytes32(k, "poolId", d.poolId);
        vm.serializeString(k, "poolKey", poolKeyJson);
        vm.serializeUint(k, "deployBlock", block.number);
        vm.serializeString(k, "txs", "{}");
        string memory json = vm.serializeString(k, "uniswap", uniswapJson);

        bool broadcast = vm.isContext(VmSafe.ForgeContext.ScriptBroadcast);
        string memory file = broadcast
            ? string.concat(
                vm.projectRoot(), "/../packages/sdk/src/deployments/", vm.toString(block.chainid), ".json"
            )
            : string.concat(
                vm.projectRoot(), "/deployments/", vm.toString(block.chainid), ".sdk.dry-run.json"
            );
        vm.writeJson(json, file);
    }

    function _unwrap(Currency c) internal pure returns (address) {
        return Currency.unwrap(c);
    }
}

/// @notice HyperEVM testnet (998). Uniswap has no v4 deployment there, so this deploys its own
/// PoolManager (Uniswap v4 core is BUSL-1.1; non-production / testnet use only).
contract DeployTestnet is DeployBase {
    function _mandate() internal pure override returns (MandateConfig memory) {
        return DeployConfig.testnetMandate();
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

    function _vaultConfig(address curator, address recipient)
        internal
        pure
        override
        returns (VaultConfig memory)
    {
        return DeployConfig.testnetVaultConfig(curator, recipient);
    }

    function _poolManager(address deployer, bytes32 salt) internal override returns (address) {
        require(block.chainid == 998 || block.chainid == 31337, "DeployTestnet: chain 998 only");
        return address(new PoolManager{salt: salt}(deployer));
    }

    /// @dev The app reads pool state through v4-periphery's StateView; 998 has none, so deploy one.
    function _stateView(address poolManager, bytes32 salt) internal override returns (address) {
        return address(new StateView{salt: salt}(IPoolManager(poolManager)));
    }

    function _label() internal pure override returns (string memory) {
        return "hyperevm-testnet";
    }
}

/// @notice HyperEVM mainnet (999), on Uniswap's own PoolManager. Not used for the current live
/// deployment (testnet only, per the integrator); kept ready and never broadcast without approval.
contract DeployMainnet is DeployBase {
    function _mandate() internal pure override returns (MandateConfig memory) {
        return DeployConfig.mainnetMandate();
    }

    function _params() internal pure override returns (Params memory) {
        return DeployConfig.mainnetParams();
    }

    function _bounds() internal pure override returns (Bounds memory) {
        return DeployConfig.mainnetBounds();
    }

    function _hookConfig() internal pure override returns (HookConfig memory) {
        return DeployConfig.mainnetHookConfig();
    }

    function _vaultConfig(address curator, address recipient)
        internal
        pure
        override
        returns (VaultConfig memory)
    {
        return DeployConfig.mainnetVaultConfig(curator, recipient);
    }

    function _poolManager(address, bytes32) internal view override returns (address pm) {
        require(block.chainid == 999, "DeployMainnet: chain 999 only");
        pm = DeployConfig.MAINNET_POOL_MANAGER;
        require(pm.code.length != 0, "PoolManager missing");
    }

    /// @dev Uniswap's StateView on 999, if provided (env STATE_VIEW); recorded for the app only.
    function _stateView(address, bytes32) internal view override returns (address) {
        return vm.envOr("STATE_VIEW", address(0));
    }

    function _label() internal pure override returns (string memory) {
        return "hyperevm-mainnet";
    }
}
