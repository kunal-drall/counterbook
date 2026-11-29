// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Params, Bounds, Nav, MandateConfig} from "./CounterbookTypes.sol";

/// @notice Frontend-facing surface of the Counterbook vault (an ERC-20 share token).
/// token0 is native HYPE (address(0)); deposits pass it as msg.value.
/// Implementations may add functions; do not rename or remove these without updating packages/sdk.
interface ICounterbookVault {
    event Deposited(
        address indexed sender,
        address indexed to,
        uint256 amount0,
        uint256 amount1,
        uint256 shares,
        uint256 navQuote
    );
    event Redeemed(
        address indexed owner,
        address indexed to,
        uint256 shares,
        uint256 out0,
        uint256 out1,
        uint256 claim0,
        uint256 claim1
    );
    event Claimed(address indexed owner, address indexed to, uint256 amount0, uint256 amount1);
    event Recentered(int24 tickLower, int24 tickUpper, uint128 liquidity, uint160 sqrtPriceRefX96);
    event Swept(address indexed token, uint256 amount, bool toCore);
    event Crystallized(uint256 feeShares, uint256 ppsX18, uint256 benchmarkX18);
    event ParamsProposed(bytes32 indexed paramsHash, uint64 activatesAt);
    event ParamsActivated(bytes32 indexed paramsHash);
    event DepositsPausedSet(bool paused);

    // ---- wiring
    function hook() external view returns (address);
    function coreAgent() external view returns (address);
    function curator() external view returns (address);
    function protocolFeeRecipient() external view returns (address);
    function poolKey() external view returns (PoolKey memory);

    // ---- state
    function position() external view returns (int24 tickLower, int24 tickUpper, uint128 liquidity);
    function params() external view returns (Params memory);
    function bounds() external view returns (Bounds memory);
    function pendingParams() external view returns (Params memory p, uint64 activatesAt, bool exists);
    function nav() external view returns (Nav memory);
    /// @notice token1 base units per 1e18 shares.
    function pricePerShare() external view returns (uint256);
    /// @notice HODL benchmark basket per 1e18 shares, in token base units.
    function hodlBasket() external view returns (uint256 base, uint256 quote);
    function claimOf(address owner) external view returns (uint256 amount0, uint256 amount1, bool ready);
    function depositsPaused() external view returns (bool);
    function inTransit() external view returns (bool);
    function previewDeposit(uint256 amount0, uint256 amount1) external view returns (uint256 shares);

    // ---- user actions
    function deposit(uint256 amount0Max, uint256 amount1Max, uint256 minShares, address to)
        external
        payable
        returns (uint256 shares, uint256 used0, uint256 used1);
    function redeem(uint256 shares, uint256 min0, uint256 min1, address to)
        external
        returns (uint256 out0, uint256 out1, uint256 claim0, uint256 claim1);
    function claim(address to) external returns (uint256 amount0, uint256 amount1);

    // ---- permissionless maintenance
    function recenter() external;
    function sweep() external;
    function crystallize() external returns (uint256 feeShares);

    // ---- curator
    function proposeParams(Params calldata p) external;
    function activateParams() external;
    function setDepositsPaused(bool paused) external;

    // ---- additions (v0 implementation)

    /// @notice Mandate constants (pair, HyperCore indices, decimals) fixed at deployment.
    function mandate() external view returns (MandateConfig memory);
    /// @notice Pips; |pool - reference| / reference allowed for NAV-priced actions.
    function gapTolerance() external view returns (uint32);
    /// @notice Outstanding async-redemption liabilities, token base units.
    function claimsOutstanding() external view returns (uint256 claims0, uint256 claims1);
    /// @notice Last sweep's EVM -> Core amounts and the block until which they count as in flight.
    function transitState() external view returns (uint256 transit0, uint256 transit1, uint64 until);
    /// @notice Blocks of the last crystallization and the last recenter.
    function lastActionBlocks() external view returns (uint64 crystallizedAt, uint64 recenteredAt);
    /// @notice What `deposit(amount0Max, amount1Max, ...)` would take and mint right now. Deposits
    /// are proportional to the vault's composition: the limiting side sets the shares; the unused
    /// native amount is refunded.
    function quoteDeposit(uint256 amount0Max, uint256 amount1Max)
        external
        view
        returns (uint256 shares, uint256 used0, uint256 used1);
}
