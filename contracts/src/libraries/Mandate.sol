// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {MandateConfig} from "../interfaces/CounterbookTypes.sol";

/// @title Mandate
/// @notice Validation and unit conversions for a `MandateConfig`.
library Mandate {
    /// @notice HyperCore system address for native HYPE (EVM <-> Core transfers).
    address internal constant HYPE_SYSTEM = 0x2222222222222222222222222222222222222222;
    /// @notice System address of Core token index i is BASE_SYSTEM + i.
    uint160 internal constant BASE_SYSTEM = uint160(0x2000000000000000000000000000000000000000);

    error InvalidMandate();

    /// @notice Reverts unless the config is internally consistent and inside the ranges the
    /// fee math is proven not to overflow for (|decimals0 - decimals1| <= 12, szDecimals <= 6 for
    /// both the spot base and the perp).
    function validate(MandateConfig memory c) internal pure {
        if (c.quoteToken == address(0) || c.coreDepositWallet == address(0)) revert InvalidMandate();
        if (uint256(c.spotAsset) != 10_000 + uint256(c.spotIndex)) revert InvalidMandate();
        if (c.szDecimalsBase > 6 || c.szDecimalsBase > c.weiDecimalsBase || c.szDecimalsPerp > 6) {
            revert InvalidMandate();
        }
        if (c.decimals0 != 18) revert InvalidMandate(); // currency0 is native HYPE
        if (c.decimals1 > 18 || c.weiDecimalsBase > 18 || c.weiDecimalsQuote > 18) revert InvalidMandate();
        if (c.decimals0 - c.decimals1 > 12) revert InvalidMandate();
        if (c.tickSpacing < TickMath.MIN_TICK_SPACING || c.tickSpacing > TickMath.MAX_TICK_SPACING) {
            revert InvalidMandate();
        }
        if (c.coreTokenBase == c.coreTokenQuote) revert InvalidMandate();
    }

    /// @notice System address of the quote token on HyperCore.
    function quoteSystemAddress(MandateConfig memory c) internal pure returns (address) {
        return address(BASE_SYSTEM + uint160(c.coreTokenQuote));
    }

    /// @notice Core wei -> EVM base units (floors when the EVM side has fewer decimals).
    function coreToEvm(uint256 weiAmount, uint8 weiDecimals, uint8 evmDecimals)
        internal
        pure
        returns (uint256)
    {
        if (evmDecimals >= weiDecimals) return weiAmount * (10 ** uint256(evmDecimals - weiDecimals));
        return weiAmount / (10 ** uint256(weiDecimals - evmDecimals));
    }

    /// @notice EVM base units -> Core wei, floored to a whole Core wei.
    /// @return evmUsed The EVM amount that maps exactly onto `weiAmount` (no dust is bridged).
    /// @return weiAmount The Core wei credited for `evmUsed`.
    function evmToCoreFloor(uint256 evmAmount, uint8 weiDecimals, uint8 evmDecimals)
        internal
        pure
        returns (uint256 evmUsed, uint256 weiAmount)
    {
        if (evmDecimals >= weiDecimals) {
            uint256 unit = 10 ** uint256(evmDecimals - weiDecimals);
            weiAmount = evmAmount / unit;
            evmUsed = weiAmount * unit;
        } else {
            weiAmount = evmAmount * (10 ** uint256(weiDecimals - evmDecimals));
            evmUsed = evmAmount;
        }
    }

    /// @notice Core wei amount floored so that it converts to EVM units without dust.
    function coreWeiFloor(uint256 weiAmount, uint8 weiDecimals, uint8 evmDecimals)
        internal
        pure
        returns (uint256)
    {
        if (weiDecimals <= evmDecimals) return weiAmount;
        uint256 unit = 10 ** uint256(weiDecimals - evmDecimals);
        return weiAmount / unit * unit;
    }
}
