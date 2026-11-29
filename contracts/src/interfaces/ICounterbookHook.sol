// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Params} from "./CounterbookTypes.sol";

/// @notice Frontend-facing surface of the Counterbook v4 hook.
/// Implementations may add functions; do not rename or remove these without updating packages/sdk.
interface ICounterbookHook {
    struct LiveOrder {
        uint128 cloid; // 0 = none
        bool isBuy;
        uint64 limitPx; // CoreWriter units (1e8 * human)
        uint64 sz; // CoreWriter units (1e8 * human)
        uint8 tif; // 1 = ALO, 3 = IOC
        uint64 placedBlock;
    }

    /// @notice Emitted on every swap with every input needed to recompute the fee off-chain.
    event SwapPriced(
        bool zeroForOne,
        uint24 fee,
        int256 gapPips,
        uint256 spreadPips,
        int256 skewPips,
        uint8 regime,
        uint64 bid,
        uint64 ask
    );
    event ReadFailed(address indexed precompile);
    event MakerOrderPlaced(
        uint128 indexed cloid, bool isBuy, uint64 limitPx, uint64 sz, uint8 tif, uint64 refPx
    );
    event MakerOrderCancelled(uint128 indexed cloid, uint8 reason);

    function vault() external view returns (address);
    function coreAgent() external view returns (address);
    function poolId() external view returns (bytes32);

    /// @notice Fee a swap in `zeroForOne` direction would pay right now (same math as beforeSwap).
    function quoteFee(bool zeroForOne)
        external
        view
        returns (uint24 fee, uint8 regime, int256 gapPips, uint256 spreadPips, int256 skewPips);

    function liveOrder() external view returns (LiveOrder memory);
    function lastDispatchBlock() external view returns (uint64);

    /// @notice Permissionless trigger for the rebalancing loop when no swaps are flowing.
    function poke() external;

    // ---- additions (v0 implementation)

    /// @notice Set once by the deployer: binds the vault (and through it the CoreAgent).
    function wire(address vault_) external;

    /// @notice Vault only: overwrite the cached inventory after a vault action. `extra0/extra1` are
    /// the net amounts outside the position principal (EVM idle + Core + in flight - claims).
    function syncInventory(
        uint256 extra0,
        uint256 extra1,
        int24 tickLower,
        int24 tickUpper,
        uint128 liquidity
    ) external;

    /// @notice Vault only: copy the vault's active Params after activation.
    function syncParams() external;

    /// @notice Inventory cache used for the skew term between full reads: net amounts outside the
    /// position principal and the position itself (valued at the reference price on every swap).
    function cachedInventory()
        external
        view
        returns (uint256 extra0, uint256 extra1, int24 tickLower, int24 tickUpper, uint128 liquidity);

    /// @notice Params copy used by the fee function (mirrors the vault's active Params).
    function hookParams() external view returns (Params memory);

    /// @notice Fee charged when a HyperCore read fails (Bounds.fallbackFee, fixed at deploy).
    function fallbackFee() external view returns (uint24);

    /// @notice Address allowed to call `wire` and to initialize the pool.
    function wirer() external view returns (address);
}
