// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Params, Bounds, MandateConfig, HookConfig, VaultConfig} from "../src/interfaces/CounterbookTypes.sol";

/// @title DeployConfig
/// @notice Deployment presets. Mainnet values follow PROTOCOL_DESIGN 9.2. Testnet (998) values are
/// widened for the thin testnet book: on 2026-11-28 bbo(11035) read 155_140_000 / 176_510_000
/// (about 13% wide) and oraclePx(135) read 1_658_200, so mainnet caps would make every swap
/// DISLOCATED and every vault guard revert.
library DeployConfig {
    // ---- addresses verified on 2026-11-28 (see docs/PROTOCOL_DESIGN.md 4.1 and hyper-evm-lib HLConstants)
    address internal constant MAINNET_USDC = 0xb88339CB7199b77E23DB6E890353E22632Ba630f;
    address internal constant MAINNET_CORE_DEPOSIT_WALLET = 0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24;
    address internal constant MAINNET_POOL_MANAGER = 0x12D4Fd9C5DeDd00ab8a0bCe2CF0167bbf94b6B1F;
    address internal constant TESTNET_USDC = 0x2B3370eE501B4a559b57D449569354196457D8Ab;
    address internal constant TESTNET_CORE_DEPOSIT_WALLET = 0x0B80659a4076E9E93C7DbE0f10675A16a3e5C206;
    address internal constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;

    int24 internal constant TICK_SPACING = 10;

    // ------------------------------------------------------------------ mandates

    function mainnetMandate() internal pure returns (MandateConfig memory) {
        return mandate(MAINNET_USDC, MAINNET_CORE_DEPOSIT_WALLET, 107, 159, 150);
    }

    function testnetMandate() internal pure returns (MandateConfig memory) {
        return mandate(TESTNET_USDC, TESTNET_CORE_DEPOSIT_WALLET, 1035, 135, 1105);
    }

    /// @notice HYPE/USDC mandate: HYPE szDecimals 2, weiDecimals 8; USDC Core token 0, weiDecimals 8.
    function mandate(address usdc, address cdw, uint32 spotIndex, uint32 perpIndex, uint64 hypeToken)
        internal
        pure
        returns (MandateConfig memory)
    {
        return MandateConfig({
            quoteToken: usdc,
            coreDepositWallet: cdw,
            spotIndex: spotIndex,
            spotAsset: 10_000 + spotIndex,
            perpIndex: perpIndex,
            coreTokenBase: hypeToken,
            coreTokenQuote: 0,
            szDecimalsBase: 2,
            weiDecimalsBase: 8,
            weiDecimalsQuote: 8,
            decimals0: 18,
            decimals1: 6,
            tickSpacing: TICK_SPACING,
            szDecimalsPerp: 2 // HYPE perp (oraclePx scale 10^(6 - 2), checked against live reads)
        });
    }

    // ------------------------------------------------------------------ params

    /// @notice PROTOCOL_DESIGN 9.2 defaults.
    function mainnetParams() internal pure returns (Params memory) {
        return Params({
            baseFee: 500, // 5 bp
            minFee: 100, // 1 bp
            maxFee: 10_000, // 100 bp
            alpha: 1_000_000, // 1.0
            beta: 500_000, // 0.5
            gamma: 5_000, // 0.005
            targetWeight: 500_000, // 50%
            rangeHalfWidth: 40_000, // 4%
            softBand: 50_000, // 5%
            hardBand: 150_000, // 15%
            coreFloatTarget: 200_000, // 20%
            maxOrderFraction: 20_000, // 2% of NAV
            offsetTicks: 2,
            ttlBlocks: 30,
            cooldownBlocks: 10,
            basisCap: 5_000, // 50 bp
            spreadCap: 3_000, // 30 bp
            gapCap: 20_000 // 200 bp
        });
    }

    /// @notice Testnet: caps at 20%, spread multiplier 0.05, wider range. Fee terms unchanged otherwise.
    function testnetParams() internal pure returns (Params memory p) {
        p = mainnetParams();
        p.maxFee = 30_000; // 300 bp
        p.beta = 50_000; // 0.05: a 13% book adds ~32 bp instead of ~320 bp
        p.rangeHalfWidth = 100_000; // 10%
        p.basisCap = 200_000;
        p.spreadCap = 200_000;
        p.gapCap = 200_000;
    }

    function mainnetBounds() internal pure returns (Bounds memory) {
        return Bounds({
            maxFeeCap: 50_000, // f_max <= 500 bp
            fallbackFee: 3_000, // 30 bp
            maxGamma: 20_000, // 0.02
            maxAlpha: 1_500_000, // 1.5
            maxBeta: 2_000_000, // 2.0
            maxCoreFloat: 400_000, // 40%
            maxOrderFraction: 50_000, // 5%
            minCooldownBlocks: 5,
            maxPerfFee: 200_000, // 20%
            protocolPerfFee: 50_000, // 5%
            curatorPerfFee: 100_000, // 10%
            paramDelayBlocks: 86_400, // ~24 h of 1 s blocks
            crystallizeEveryBlocks: 86_400,
            maxBasisCap: 20_000, // basisCap <= 200 bp
            maxSpreadCap: 10_000, // spreadCap <= 100 bp
            maxGapCap: 50_000 // gapCap <= 500 bp
        });
    }

    /// @notice Testnet: short parameter delay and crystallization interval for rehearsal.
    function testnetBounds() internal pure returns (Bounds memory b) {
        b = mainnetBounds();
        b.paramDelayBlocks = 300; // ~5 min, visible on-chain at deploy
        b.crystallizeEveryBlocks = 300;
        b.maxBasisCap = 250_000;
        b.maxSpreadCap = 250_000;
        b.maxGapCap = 250_000;
    }

    // ------------------------------------------------------------------ hook / vault constants

    function mainnetHookConfig() internal pure returns (HookConfig memory) {
        return HookConfig({repriceTol: 2_000, maxSlippage: 5_000, minGasForLoop: 650_000});
    }

    /// @notice Testnet: the touch sits ~6.5% from the mid, so re-pricing triggers at 10%.
    function testnetHookConfig() internal pure returns (HookConfig memory) {
        return HookConfig({repriceTol: 100_000, maxSlippage: 100_000, minGasForLoop: 650_000});
    }

    function mainnetVaultConfig(address curator, address protocolFeeRecipient)
        internal
        pure
        returns (VaultConfig memory)
    {
        return VaultConfig({
            curator: curator,
            protocolFeeRecipient: protocolFeeRecipient,
            gapTolerance: 5_000, // 50 bp
            maxOrderDeviation: 20_000, // 2%
            transitBlocks: 5,
            recenterCooldownBlocks: 10,
            coreHypeReserveWei: 1_000_000 // 0.01 HYPE: pays HyperCore -> HyperEVM transfer gas
        });
    }

    function testnetVaultConfig(address curator, address protocolFeeRecipient)
        internal
        pure
        returns (VaultConfig memory vc)
    {
        vc = mainnetVaultConfig(curator, protocolFeeRecipient);
        vc.gapTolerance = 50_000; // 5%
        vc.maxOrderDeviation = 150_000; // 15%
    }
}
