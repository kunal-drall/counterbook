// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice The vault's HyperCore account. Sends only whitelisted CoreWriter actions:
/// 1 (limit order on the mandate's spot asset), 11 (cancel by cloid), 6 (spot send to the
/// mandate tokens' system addresses only). No other action is reachable.
interface ICoreAgent {
    event CoreActionSent(uint24 indexed actionId, bytes data);

    function hook() external view returns (address);
    function vault() external view returns (address);

    /// @notice True once this address exists on HyperCore (precompile 0x810).
    function coreAccountActive() external view returns (bool);
}
