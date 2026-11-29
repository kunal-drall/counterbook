// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Shared types for Counterbook. Units are documented on every field.
/// Conventions:
///  - "pips": 1e-6 (Uniswap v4 fee units). 500 pips = 5 bp.
///  - "frac": 1e6-scaled fraction. 1_000_000 = 100%.
///  - "mult": 1e6-scaled multiplier. 1_000_000 = 1.0x.
///  - "X18": 1e18-scaled human-unit value (e.g. USDC per HYPE).

/// @notice Fee regime labels. Observability only; the fee formula decides the number.
library Regime {
    uint8 internal constant CALM = 0;
    uint8 internal constant REBALANCING = 1;
    uint8 internal constant DISLOCATED = 2;
    uint8 internal constant FALLBACK = 3;
}

/// @notice Curator-tunable parameters. Every field is checked against `Bounds` on proposal.
struct Params {
    uint24 baseFee; // pips
    uint24 minFee; // pips
    uint24 maxFee; // pips
    uint32 alpha; // mult on toxic gap
    uint32 beta; // mult on half-spread
    uint32 gamma; // mult on skew (skew is a frac), e.g. 5_000 = 0.005
    uint32 targetWeight; // frac, base-asset share of NAV
    uint32 rangeHalfWidth; // frac of reference price
    uint32 softBand; // frac skew where maker rebalancing starts
    uint32 hardBand; // frac skew where IOC rebalancing starts
    uint32 coreFloatTarget; // frac of NAV held on HyperCore
    uint32 maxOrderFraction; // frac of NAV per order
    uint16 offsetTicks; // maker price offset behind the touch, in price ticks
    uint32 ttlBlocks; // cancel a live order after this many blocks
    uint32 cooldownBlocks; // min blocks between order dispatches
    uint32 basisCap; // pips, |spot mid - perp oracle| / P above which regime = DISLOCATED
    uint32 spreadCap; // pips, relative BBO spread above which regime = DISLOCATED
    uint32 gapCap; // pips, toxic gap above which regime = DISLOCATED
}

/// @notice Immutable safety bounds fixed at deployment.
struct Bounds {
    uint24 maxFeeCap; // pips, absolute ceiling for Params.maxFee
    uint24 fallbackFee; // pips, fee when a HyperCore read fails
    uint32 maxGamma; // mult
    uint32 maxAlpha; // mult
    uint32 maxBeta; // mult
    uint32 maxCoreFloat; // frac
    uint32 maxOrderFraction; // frac
    uint32 minCooldownBlocks;
    uint32 maxPerfFee; // frac, curator + protocol
    uint32 protocolPerfFee; // frac, protocol share (fixed)
    uint32 curatorPerfFee; // frac, curator share (fixed)
    uint64 paramDelayBlocks; // blocks between proposeParams and activateParams
    uint64 crystallizeEveryBlocks; // min blocks between performance-fee crystallizations
    // ---- additions (audit I-2): ceilings for the curator's dislocation caps
    uint32 maxBasisCap; // pips, ceiling for Params.basisCap
    uint32 maxSpreadCap; // pips, ceiling for Params.spreadCap
    uint32 maxGapCap; // pips, ceiling for Params.gapCap
}

/// @notice Vault NAV across both venues, valued at the HyperCore reference price.
struct Nav {
    bool ok; // false if a read failed or a guard (basis/spread) is violated
    uint256 priceX18; // reference mid, quote per base, human units, 1e18-scaled
    uint256 amount0; // total base (token0) in EVM decimals
    uint256 amount1; // total quote (token1) in EVM decimals
    uint256 pool0; // in the v4 position, valued at the reference price
    uint256 pool1;
    uint256 evm0; // idle on HyperEVM (vault + agent)
    uint256 evm1;
    uint256 core0; // HyperCore spot total (includes hold), converted to EVM decimals
    uint256 core1;
    uint256 coreHold0; // portion of core0 resting in orders
    uint256 coreHold1;
    uint256 transit0; // bridging in flight
    uint256 transit1;
    uint256 claims0; // reserved for async redemptions (excluded from navQuote)
    uint256 claims1;
    uint256 navQuote; // NAV in token1 base units
    int256 skew; // frac, signed; > 0 means long base vs targetWeight
}

// ---------------------------------------------------------------------------------------------
// Additions (v0 implementation). Existing members above are unchanged.
// ---------------------------------------------------------------------------------------------

/// @notice Deployment-time constants of the mandate (one trading pair). Mainnet and testnet differ
/// only in this struct; core contracts contain no chain-id branching.
/// currency0 is always native HYPE (address(0)); currency1 is `quoteToken`.
struct MandateConfig {
    address quoteToken; // currency1 ERC-20 (USDC). Mainnet 0xb883...630f, testnet 0x2B33...57D8Ab
    address coreDepositWallet; // Circle CoreDepositWallet used to bridge the quote token EVM -> Core
    uint32 spotIndex; // HyperCore spot pair index (mainnet 107, testnet 1035)
    uint32 spotAsset; // 10000 + spotIndex; used for BBO reads and orders (mainnet 10107, testnet 11035)
    uint32 perpIndex; // perp index for the oracle basis check (mainnet 159, testnet 135)
    uint64 coreTokenBase; // HyperCore token index of the base (HYPE: mainnet 150, testnet 1105)
    uint64 coreTokenQuote; // HyperCore token index of the quote (USDC: 0)
    uint8 szDecimalsBase; // base szDecimals (HYPE 2)
    uint8 weiDecimalsBase; // base weiDecimals on Core (HYPE 8)
    uint8 weiDecimalsQuote; // quote weiDecimals on Core (USDC 8)
    uint8 decimals0; // EVM decimals of currency0 (native HYPE 18)
    uint8 decimals1; // EVM decimals of currency1 (USDC 6)
    int24 tickSpacing; // v4 pool tick spacing
    uint8 szDecimalsPerp; // szDecimals of the perp used for the oracle price (HYPE perp: 2)
}

/// @notice Hook policy constants fixed at deployment.
struct HookConfig {
    uint32 repriceTol; // pips; cancel a resting maker order when |orderPx - mid| / mid exceeds this
    uint32 maxSlippage; // pips; IOC limit distance from mid once |skew| > hardBand
    uint32 minGasForLoop; // G_MIN: the fast loop in afterSwap only runs when gasleft() exceeds this
}

/// @notice Vault constants fixed at deployment.
struct VaultConfig {
    address curator; // proposes Params inside Bounds, can pause deposits; cannot move funds
    address protocolFeeRecipient; // receives the protocol share of the performance fee
    uint32 gapTolerance; // pips; |pool - reference| / reference allowed for vault actions
    uint32 maxOrderDeviation; // pips; CoreAgent rejects orders priced further than this from the BBO mid
    uint32 transitBlocks; // blocks a sweep locks NAV-priced vault actions while transfers settle
    uint32 recenterCooldownBlocks; // minimum blocks between two recenters of a live position
    uint64 coreHypeReserveWei; // HYPE (Core wei) kept on Core to pay HyperCore -> HyperEVM transfer gas
}
