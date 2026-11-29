// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Params, Bounds} from "../interfaces/CounterbookTypes.sol";

/// @title ParamsLib
/// @notice Checks curator Params against the immutable Bounds, and Bounds against hard limits
/// written into the code. Mainnet defaults (PROTOCOL_DESIGN 9.2) and the wider testnet caps both
/// fit inside these limits; which one applies is chosen at deployment through Bounds.
library ParamsLib {
    // Hard limits on Bounds (code constants).
    uint256 internal constant ABS_MAX_FEE_CAP = 100_000; // 10%
    uint256 internal constant ABS_MAX_PERF_FEE = 200_000; // 20%
    uint256 internal constant ABS_MAX_PROTOCOL_PERF_FEE = 50_000; // 5%
    uint256 internal constant ABS_MAX_CORE_FLOAT = 500_000; // 50%
    uint256 internal constant ABS_MAX_ORDER_FRACTION = 100_000; // 10%
    uint256 internal constant ABS_MAX_MULT = 10_000_000; // 10x for alpha / beta
    uint256 internal constant ABS_MAX_GAMMA = 1_000_000; // 1x

    // Hard limits on Params (code constants, PROTOCOL_DESIGN 9.2).
    uint256 internal constant MIN_TARGET_WEIGHT = 200_000;
    uint256 internal constant MAX_TARGET_WEIGHT = 800_000;
    uint256 internal constant MIN_RANGE_HALF_WIDTH = 5_000; // 0.5%
    uint256 internal constant MAX_RANGE_HALF_WIDTH = 500_000; // 50%
    uint256 internal constant MAX_HARD_BAND = 300_000; // 30%
    uint256 internal constant MAX_OFFSET_TICKS = 1_000;
    uint256 internal constant MAX_CAP_PIPS = 1_000_000; // basis / spread / gap caps <= 100%

    error InvalidBounds();
    error InvalidParams(uint8 field);

    function validateBounds(Bounds memory b) internal pure {
        if (
            b.maxFeeCap == 0 || b.maxFeeCap > ABS_MAX_FEE_CAP || b.fallbackFee > b.maxFeeCap
                || b.maxAlpha > ABS_MAX_MULT || b.maxBeta > ABS_MAX_MULT || b.maxGamma > ABS_MAX_GAMMA
                || b.maxCoreFloat > ABS_MAX_CORE_FLOAT || b.maxOrderFraction == 0
                || b.maxOrderFraction > ABS_MAX_ORDER_FRACTION || b.minCooldownBlocks == 0
                || b.maxPerfFee > ABS_MAX_PERF_FEE || b.protocolPerfFee > ABS_MAX_PROTOCOL_PERF_FEE
                || uint256(b.protocolPerfFee) + uint256(b.curatorPerfFee) > b.maxPerfFee || b.maxBasisCap == 0
                || b.maxBasisCap > MAX_CAP_PIPS || b.maxSpreadCap == 0 || b.maxSpreadCap > MAX_CAP_PIPS
                || b.maxGapCap == 0 || b.maxGapCap > MAX_CAP_PIPS
        ) revert InvalidBounds();
    }

    /// @notice Reverts with the index of the first offending field (Params declaration order).
    function validate(Params memory p, Bounds memory b) internal pure {
        // minFee <= baseFee <= maxFee (so minFee <= maxFee, field 1, is implied)
        if (p.baseFee < p.minFee || p.baseFee > p.maxFee) revert InvalidParams(0);
        if (p.maxFee > b.maxFeeCap) revert InvalidParams(2);
        if (p.alpha > b.maxAlpha) revert InvalidParams(3);
        if (p.beta > b.maxBeta) revert InvalidParams(4);
        if (p.gamma > b.maxGamma) revert InvalidParams(5);
        if (p.targetWeight < MIN_TARGET_WEIGHT || p.targetWeight > MAX_TARGET_WEIGHT) {
            revert InvalidParams(6);
        }
        if (p.rangeHalfWidth < MIN_RANGE_HALF_WIDTH || p.rangeHalfWidth > MAX_RANGE_HALF_WIDTH) {
            revert InvalidParams(7);
        }
        if (p.softBand == 0 || p.softBand > p.hardBand) revert InvalidParams(8);
        if (p.hardBand > MAX_HARD_BAND) revert InvalidParams(9);
        if (p.coreFloatTarget > b.maxCoreFloat) revert InvalidParams(10);
        if (p.maxOrderFraction == 0 || p.maxOrderFraction > b.maxOrderFraction) revert InvalidParams(11);
        if (p.offsetTicks > MAX_OFFSET_TICKS) revert InvalidParams(12);
        if (p.ttlBlocks == 0) revert InvalidParams(13);
        if (p.cooldownBlocks < b.minCooldownBlocks) revert InvalidParams(14);
        // The dislocation caps also gate every vault action, so the curator can't disable them:
        // each is bounded by an immutable ceiling (audit I-2).
        if (p.basisCap == 0 || p.basisCap > b.maxBasisCap) revert InvalidParams(15);
        if (p.spreadCap == 0 || p.spreadCap > b.maxSpreadCap) revert InvalidParams(16);
        if (p.gapCap == 0 || p.gapCap > b.maxGapCap) revert InvalidParams(17);
    }
}
