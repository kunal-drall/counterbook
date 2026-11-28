// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @title HyperCoreReader
/// @notice Non-reverting, gas-capped reads of HyperEVM read precompiles.
/// @dev Every read is `precompile.staticcall{gas: READ_GAS}(abi.encode(args))` with no selector.
/// A read returns `ok = false` (and zero values) when:
///  - the call fails (revert, out of gas, invalid input burning the forwarded gas),
///  - the return data length differs from the documented layout,
///  - a returned word does not fit the documented type (uint64 / bool),
///  - a price is zero (bbo, oraclePx, spotPx), or the book is crossed (bid > ask).
/// Zero is a legitimate value for balances and for `coreUserExists`, so those reads only fail on
/// call/length/type errors. Return data is copied into a fixed buffer, so a misbehaving callee
/// cannot force a large memory expansion. Nothing here can revert.
library HyperCoreReader {
    /// @notice Gas forwarded to each precompile read.
    uint256 internal constant READ_GAS = 30_000;

    address internal constant SPOT_BALANCE = 0x0000000000000000000000000000000000000801;
    address internal constant ORACLE_PX = 0x0000000000000000000000000000000000000807;
    address internal constant SPOT_PX = 0x0000000000000000000000000000000000000808;
    address internal constant BBO = 0x000000000000000000000000000000000000080e;
    address internal constant CORE_USER_EXISTS = 0x0000000000000000000000000000000000000810;

    uint256 private constant U64_MAX = type(uint64).max;

    /// @notice Best bid / ask of `asset` (spot asset = 10000 + spot index), scaled 10^(8 - szDecimals).
    function bbo(uint32 asset) internal view returns (bool ok, uint64 bid, uint64 ask) {
        (bool success, uint256 w0, uint256 w1,) = _read(BBO, abi.encode(asset), 2);
        if (!success || w0 == 0 || w1 == 0 || w0 > U64_MAX || w1 > U64_MAX || w0 > w1) return (false, 0, 0);
        return (true, uint64(w0), uint64(w1));
    }

    /// @notice Perp oracle price of `perpIndex`, scaled 10^(6 - szDecimals).
    function oraclePx(uint32 perpIndex) internal view returns (bool ok, uint64 px) {
        (bool success, uint256 w0,,) = _read(ORACLE_PX, abi.encode(perpIndex), 1);
        if (!success || w0 == 0 || w0 > U64_MAX) return (false, 0);
        return (true, uint64(w0));
    }

    /// @notice Spot mark price of `spotIndex`, scaled 10^(8 - szDecimals).
    function spotPx(uint32 spotIndex) internal view returns (bool ok, uint64 px) {
        (bool success, uint256 w0,,) = _read(SPOT_PX, abi.encode(spotIndex), 1);
        if (!success || w0 == 0 || w0 > U64_MAX) return (false, 0);
        return (true, uint64(w0));
    }

    /// @notice Spot balance of `user` for Core token `token`, in Core wei (weiDecimals).
    /// `total` includes `hold` (funds resting in orders).
    function spotBalance(address user, uint64 token)
        internal
        view
        returns (bool ok, uint64 total, uint64 hold, uint64 entryNtl)
    {
        (bool success, uint256 w0, uint256 w1, uint256 w2) = _read(SPOT_BALANCE, abi.encode(user, token), 3);
        if (!success || w0 > U64_MAX || w1 > U64_MAX || w2 > U64_MAX) return (false, 0, 0, 0);
        return (true, uint64(w0), uint64(w1), uint64(w2));
    }

    /// @notice Whether `user` exists as a HyperCore account (required before it can send actions).
    function coreUserExists(address user) internal view returns (bool ok, bool exists) {
        (bool success, uint256 w0,,) = _read(CORE_USER_EXISTS, abi.encode(user), 1);
        if (!success || w0 > 1) return (false, false);
        return (true, w0 == 1);
    }

    /// @dev Gas-capped staticcall that only accepts exactly `words * 32` bytes of return data.
    /// Words past `words` are left zero.
    function _read(address precompile, bytes memory input, uint256 words)
        private
        view
        returns (bool ok, uint256 w0, uint256 w1, uint256 w2)
    {
        assembly ("memory-safe") {
            let out := mload(0x40)
            let outLen := mul(words, 0x20)
            ok := staticcall(READ_GAS, precompile, add(input, 0x20), mload(input), out, outLen)
            if iszero(eq(returndatasize(), outLen)) { ok := 0 }
            if ok {
                w0 := mload(out)
                if gt(words, 1) { w1 := mload(add(out, 0x20)) }
                if gt(words, 2) { w2 := mload(add(out, 0x40)) }
            }
        }
    }
}
