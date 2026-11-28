// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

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
    event MakerOrderPlaced(uint128 indexed cloid, bool isBuy, uint64 limitPx, uint64 sz, uint8 tif, uint64 refPx);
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
}
