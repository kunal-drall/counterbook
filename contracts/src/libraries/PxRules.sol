// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @title PxRules
/// @notice HyperCore spot price / size rules, in CoreWriter units (1e8 * human).
/// @dev Rules (hyperliquid.gitbook.io, "Tick and lot size"):
///  - a spot price has at most 5 significant figures and at most (8 - szDecimals) decimals;
///    integer prices are always allowed regardless of significant figures;
///  - a size is a whole number of lots, lot = 10^-szDecimals;
///  - an order's notional must be at least 10 quote units.
/// In 1e8 units the tick at price `px` is max(10^szDecimals, min(10^max(0, digits(px) - 5), 1e8)).
library PxRules {
    uint256 internal constant ONE = 1e8;
    /// @notice px * sz in 1e8 * 1e8 units for a 10 quote-unit notional.
    uint256 internal constant MIN_NOTIONAL_PX_SZ = 10 * 1e16;

    /// @notice Tick size at price `px` (1e8 units). Returns 0 for px == 0.
    function tickSize(uint256 px, uint8 szDecimals) internal pure returns (uint256) {
        if (px == 0) return 0;
        uint256 digits = _digits(px);
        uint256 sigStep = digits > 5 ? 10 ** (digits - 5) : 1;
        if (sigStep > ONE) sigStep = ONE; // integer prices are always allowed
        uint256 decStep = 10 ** uint256(szDecimals);
        return sigStep > decStep ? sigStep : decStep;
    }

    /// @notice Rounds `px` to a valid tick: down if `up == false`, otherwise up.
    /// Buys round down and sells round up, so rounding only ever makes an order more passive.
    function roundPx(uint256 px, uint8 szDecimals, bool up) internal pure returns (uint256) {
        if (px == 0) return 0;
        uint256 step = tickSize(px, szDecimals);
        uint256 r = px / step * step;
        if (up && r < px) {
            r += step;
        }
        return r;
    }

    /// @notice True if `px` is a positive price on a valid tick.
    function isValidPx(uint256 px, uint8 szDecimals) internal pure returns (bool) {
        if (px == 0) return false;
        return px % tickSize(px, szDecimals) == 0;
    }

    /// @notice Lot size in 1e8 units: 10^(8 - szDecimals).
    function lotSize(uint8 szDecimals) internal pure returns (uint256) {
        return 10 ** (8 - uint256(szDecimals));
    }

    /// @notice Rounds a size down to a whole number of lots.
    function roundSzDown(uint256 sz, uint8 szDecimals) internal pure returns (uint256) {
        uint256 lot = lotSize(szDecimals);
        return sz / lot * lot;
    }

    /// @notice True if `sz` is a positive whole number of lots.
    function isValidSz(uint256 sz, uint8 szDecimals) internal pure returns (bool) {
        return sz != 0 && sz % lotSize(szDecimals) == 0;
    }

    /// @notice True if px * sz is at least the 10 quote-unit minimum notional.
    function meetsMinNotional(uint256 px, uint256 sz) internal pure returns (bool) {
        return px * sz >= MIN_NOTIONAL_PX_SZ;
    }

    function _digits(uint256 x) private pure returns (uint256 n) {
        while (x != 0) {
            n++;
            x /= 10;
        }
    }
}
