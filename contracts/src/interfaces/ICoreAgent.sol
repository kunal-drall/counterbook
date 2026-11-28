// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice The vault's HyperCore account. Sends only whitelisted CoreWriter actions:
/// 1 (limit order on the mandate's spot asset), 11 (cancel by cloid), 13 (send asset to the
/// mandate tokens' system addresses only, i.e. HyperCore -> HyperEVM back to this contract).
/// No other action is reachable.
interface ICoreAgent {
    event CoreActionSent(uint24 indexed actionId, bytes data);

    function hook() external view returns (address);
    function vault() external view returns (address);

    /// @notice True once this address exists on HyperCore (precompile 0x810).
    function coreAccountActive() external view returns (bool);

    // ---- additions (v0 implementation)

    /// @notice Emitted when EVM balances are bridged to this contract's HyperCore account.
    event BridgedToCore(bool indexed base, uint256 evmAmount);

    /// @notice Action 1. Hook or vault only. `limitPx`/`sz` are CoreWriter units (1e8 * human).
    /// Reverts unless tif is ALO (1) or IOC (3), the price is a valid tick within
    /// `maxOrderDeviation` of the live BBO mid, the size is a whole lot, the notional is at least
    /// 10 quote units, and the account holds enough free balance on HyperCore.
    function placeOrder(bool isBuy, uint64 limitPx, uint64 sz, uint8 tif, uint128 cloid) external;

    /// @notice Action 11 on the mandate's spot asset. Hook or vault only.
    function cancelOrder(uint128 cloid) external;

    /// @notice Action 13 (send asset) to the token's system address, spot dex to spot dex,
    /// subAccount 0 (HyperCore -> HyperEVM). Vault only. The credit arrives on this contract's EVM
    /// address in a later block. A non-HYPE transfer is paid for in HYPE held on Core, so the
    /// vault keeps `coreHypeReserveWei` of HYPE there.
    function sendToEvm(bool base, uint64 weiAmount) external;

    /// @notice Bridges native HYPE (msg.value) to this contract's Core account. Vault only.
    function bridgeBaseToCore() external payable;

    /// @notice Bridges `amount` of the quote token held here via the CoreDepositWallet. Vault only.
    function bridgeQuoteToCore(uint256 amount) external;

    /// @notice Returns EVM balances held here (e.g. after a Core -> EVM transfer) to the vault. Vault only.
    function withdrawToVault(uint256 amount0, uint256 amount1) external;

    /// @notice Mandate spot asset id (10000 + spot index) that orders and cancels are restricted to.
    function spotAsset() external view returns (uint32);

    /// @notice Pips; orders priced further than this from the live BBO mid are rejected.
    function maxOrderDeviation() external view returns (uint32);

    /// @notice HYPE (Core wei) kept on this account to pay for HyperCore -> HyperEVM transfers.
    /// Sell orders and sweeps never spend it.
    function coreHypeReserveWei() external view returns (uint64);
}
