// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ICoreWriter} from "@hyper-evm-lib/src/interfaces/ICoreWriter.sol";
import {ICoreDepositWallet} from "@hyper-evm-lib/src/interfaces/ICoreDepositWallet.sol";

import {ICoreAgent} from "./interfaces/ICoreAgent.sol";
import {MandateConfig} from "./interfaces/CounterbookTypes.sol";
import {CoreActions} from "./libraries/CoreActions.sol";
import {HyperCoreReader} from "./libraries/HyperCoreReader.sol";
import {PxRules} from "./libraries/PxRules.sol";
import {FeeMath} from "./libraries/FeeMath.sol";
import {Mandate} from "./libraries/Mandate.sol";

/// @title CoreAgent
/// @notice The vault's HyperCore account. HyperCore attributes a CoreWriter action to the address
/// that calls CoreWriter, so this contract *is* the Core account. It can send exactly three actions:
///  - 1  limit order: asset == SPOT_ASSET, reduceOnly == false, tif in {ALO, IOC}, price on a valid
///       tick and within `maxOrderDeviation` of the live BBO mid, size a whole lot, notional >= 10,
///       enough free Core balance (sells keep `coreHypeReserveWei` of HYPE untouched);
///  - 11 cancel by cloid on SPOT_ASSET;
///  - 13 send asset, destination restricted to the two mandate tokens' system addresses, subAccount 0,
///       spot dex to spot dex, token in {base, quote}: a HyperCore -> HyperEVM transfer that credits
///       this same address on HyperEVM.
/// There is no generic passthrough and no encoder for any other action (2 vault transfer,
/// 3/4/5 staking, 6 spot send, 7 USD class transfer, 9 add API wallet, 12 builder fee,
/// 15 borrow/lend). Only the hook and the vault (immutable) can call it.
/// @dev Bridge logic mirrors hyper-evm-lib's CoreWriterLib.bridgeToCore (credit: Obsidian):
/// native HYPE is sent to 0x2222...2222; the quote token goes through Circle's CoreDepositWallet
/// `deposit(amount, type(uint32).max)` (spot dex).
contract CoreAgent is ICoreAgent {
    using SafeERC20 for IERC20;

    address public immutable override hook;
    address public immutable override vault;
    uint32 public immutable override spotAsset;
    uint32 public immutable override maxOrderDeviation;
    uint64 public immutable tokenBase;
    uint64 public immutable tokenQuote;
    uint8 public immutable szDecimalsBase;
    uint8 public immutable weiDecimalsBase;
    uint8 public immutable weiDecimalsQuote;
    address public immutable quoteToken;
    address public immutable coreDepositWallet;
    address public immutable quoteSystem;
    uint64 public immutable override coreHypeReserveWei;

    error NotAuthorized();
    error InvalidConfig();
    error InvalidTif();
    error InvalidOrder();
    error PriceOutOfBand();
    error InsufficientCoreBalance();
    error CoreReadFailed();
    error ZeroAmount();
    error TransferFailed();

    modifier onlyVault() {
        if (msg.sender != vault) revert NotAuthorized();
        _;
    }

    modifier onlyHookOrVault() {
        if (msg.sender != hook && msg.sender != vault) revert NotAuthorized();
        _;
    }

    /// @dev Deployed by the vault in its constructor, so `vault = msg.sender`.
    constructor(
        address hook_,
        MandateConfig memory cfg,
        uint32 maxOrderDeviation_,
        uint64 coreHypeReserveWei_
    ) {
        Mandate.validate(cfg);
        if (hook_ == address(0) || maxOrderDeviation_ == 0 || maxOrderDeviation_ > 500_000) {
            revert InvalidConfig();
        }
        hook = hook_;
        vault = msg.sender;
        spotAsset = cfg.spotAsset;
        maxOrderDeviation = maxOrderDeviation_;
        tokenBase = cfg.coreTokenBase;
        tokenQuote = cfg.coreTokenQuote;
        szDecimalsBase = cfg.szDecimalsBase;
        weiDecimalsBase = cfg.weiDecimalsBase;
        weiDecimalsQuote = cfg.weiDecimalsQuote;
        quoteToken = cfg.quoteToken;
        coreDepositWallet = cfg.coreDepositWallet;
        quoteSystem = Mandate.quoteSystemAddress(cfg);
        coreHypeReserveWei = coreHypeReserveWei_;
    }

    /// @notice Accepts native HYPE credited from HyperCore (Core -> EVM transfers arrive here).
    receive() external payable {}

    // ------------------------------------------------------------------ views

    /// @inheritdoc ICoreAgent
    function coreAccountActive() external view override returns (bool) {
        (bool ok, bool exists) = HyperCoreReader.coreUserExists(address(this));
        return ok && exists;
    }

    // ------------------------------------------------------------------ action 1 / 11

    /// @inheritdoc ICoreAgent
    function placeOrder(bool isBuy, uint64 limitPx, uint64 sz, uint8 tif, uint128 cloid)
        external
        override
        onlyHookOrVault
    {
        if (tif != CoreActions.TIF_ALO && tif != CoreActions.TIF_IOC) revert InvalidTif();
        uint8 szDec = szDecimalsBase;
        if (
            cloid == 0 || !PxRules.isValidPx(limitPx, szDec) || !PxRules.isValidSz(sz, szDec)
                || !PxRules.meetsMinNotional(limitPx, sz)
        ) revert InvalidOrder();

        _checkPriceBand(limitPx, szDec);
        _checkFreeBalance(isBuy, limitPx, sz);

        _send(
            CoreActions.LIMIT_ORDER, CoreActions.limitOrder(spotAsset, isBuy, limitPx, sz, false, tif, cloid)
        );
    }

    /// @inheritdoc ICoreAgent
    function cancelOrder(uint128 cloid) external override onlyHookOrVault {
        if (cloid == 0) revert InvalidOrder();
        _send(CoreActions.CANCEL_BY_CLOID, CoreActions.cancelByCloid(spotAsset, cloid));
    }

    // ------------------------------------------------------------------ action 13 and bridging

    /// @inheritdoc ICoreAgent
    function sendToEvm(bool base, uint64 weiAmount) external override onlyVault {
        if (weiAmount == 0) revert ZeroAmount();
        address destination = base ? Mandate.HYPE_SYSTEM : quoteSystem;
        uint64 token = base ? tokenBase : tokenQuote;
        _send(
            CoreActions.SEND_ASSET,
            CoreActions.sendAsset(
                destination, address(0), CoreActions.SPOT_DEX, CoreActions.SPOT_DEX, token, weiAmount
            )
        );
    }

    /// @inheritdoc ICoreAgent
    function bridgeBaseToCore() external payable override onlyVault {
        if (msg.value == 0) revert ZeroAmount();
        (bool success,) = Mandate.HYPE_SYSTEM.call{value: msg.value}("");
        if (!success) revert TransferFailed();
        emit BridgedToCore(true, msg.value);
    }

    /// @inheritdoc ICoreAgent
    function bridgeQuoteToCore(uint256 amount) external override onlyVault {
        if (amount == 0) revert ZeroAmount();
        IERC20(quoteToken).forceApprove(coreDepositWallet, amount);
        ICoreDepositWallet(coreDepositWallet).deposit(amount, type(uint32).max);
        emit BridgedToCore(false, amount);
    }

    /// @inheritdoc ICoreAgent
    function withdrawToVault(uint256 amount0, uint256 amount1) external override onlyVault {
        if (amount0 != 0) {
            (bool success,) = vault.call{value: amount0}("");
            if (!success) revert TransferFailed();
        }
        if (amount1 != 0) IERC20(quoteToken).safeTransfer(vault, amount1);
    }

    // ------------------------------------------------------------------ internal

    function _checkPriceBand(uint256 limitPx, uint8 szDec) private view {
        (bool ok, uint64 bid, uint64 ask) = HyperCoreReader.bbo(spotAsset);
        if (!ok) revert CoreReadFailed();
        uint256 mid = FeeMath.bboMid(bid, ask) * (10 ** uint256(szDec));
        uint256 diff = limitPx > mid ? limitPx - mid : mid - limitPx;
        if (diff * 1e6 / mid > maxOrderDeviation) revert PriceOutOfBand();
    }

    function _checkFreeBalance(bool isBuy, uint256 limitPx, uint256 sz) private view {
        uint256 need;
        uint64 token;
        if (isBuy) {
            token = tokenQuote;
            need = _ceilDiv(sz * limitPx * (10 ** uint256(weiDecimalsQuote)), 1e16);
        } else {
            token = tokenBase;
            need = _ceilDiv(sz * (10 ** uint256(weiDecimalsBase)), 1e8) + coreHypeReserveWei;
        }
        (bool okBal, uint64 total, uint64 hold,) = HyperCoreReader.spotBalance(address(this), token);
        if (!okBal) revert CoreReadFailed();
        uint256 free = total > hold ? uint256(total) - uint256(hold) : 0;
        if (need > free) revert InsufficientCoreBalance();
    }

    function _send(uint24 actionId, bytes memory data) private {
        ICoreWriter(CoreActions.CORE_WRITER).sendRawAction(data);
        emit CoreActionSent(actionId, data);
    }

    function _ceilDiv(uint256 a, uint256 b) private pure returns (uint256) {
        return a == 0 ? 0 : (a - 1) / b + 1;
    }
}
