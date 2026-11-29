// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @title CoreActions
/// @notice Byte-exact encoders for the three CoreWriter actions Counterbook uses (1, 11, 13).
/// @dev Layout: 1 byte encoding version (0x01) | 3 bytes big-endian action id | abi.encode(args).
/// Verified against hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore
/// on 2026-11-28 and against hyper-evm-lib's CoreWriterLib (credit: Obsidian).
/// Only actions 1, 11 and 13 have encoders here; no code path exists for any other action.
library CoreActions {
    address internal constant CORE_WRITER = 0x3333333333333333333333333333333333333333;

    bytes1 internal constant VERSION = 0x01;

    uint24 internal constant LIMIT_ORDER = 1;
    uint24 internal constant CANCEL_BY_CLOID = 11;
    uint24 internal constant SEND_ASSET = 13;

    /// @notice HyperCore dex id of the spot dex (used for both source and destination of action 13).
    uint32 internal constant SPOT_DEX = type(uint32).max;

    uint8 internal constant TIF_ALO = 1;
    uint8 internal constant TIF_GTC = 2;
    uint8 internal constant TIF_IOC = 3;

    /// @notice Action 1. `limitPx` and `sz` are 1e8 * human units.
    function limitOrder(
        uint32 asset,
        bool isBuy,
        uint64 limitPx,
        uint64 sz,
        bool reduceOnly,
        uint8 encodedTif,
        uint128 cloid
    ) internal pure returns (bytes memory) {
        return bytes.concat(
            VERSION, bytes3(LIMIT_ORDER), abi.encode(asset, isBuy, limitPx, sz, reduceOnly, encodedTif, cloid)
        );
    }

    /// @notice Action 11: cancel by client order id.
    function cancelByCloid(uint32 asset, uint128 cloid) internal pure returns (bytes memory) {
        return bytes.concat(VERSION, bytes3(CANCEL_BY_CLOID), abi.encode(asset, cloid));
    }

    /// @notice Action 13: send asset. HyperCore -> HyperEVM transfers use this action with the
    /// token's system address as `destination`; the token is credited on HyperEVM to the sender
    /// of the action (hyperliquid.gitbook.io, "HyperCore <> HyperEVM transfers", checked 2026-11-28;
    /// same encoding as hyper-evm-lib CoreWriterLib.sendAsset / bridgeToEvm).
    function sendAsset(
        address destination,
        address subAccount,
        uint32 sourceDex,
        uint32 destinationDex,
        uint64 token,
        uint64 weiAmount
    ) internal pure returns (bytes memory) {
        return bytes.concat(
            VERSION,
            bytes3(SEND_ASSET),
            abi.encode(destination, subAccount, sourceDex, destinationDex, token, weiAmount)
        );
    }
}
