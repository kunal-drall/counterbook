// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";

import {ICounterbookVault} from "./interfaces/ICounterbookVault.sol";
import {ICounterbookHook} from "./interfaces/ICounterbookHook.sol";
import {Params, Bounds, Nav, MandateConfig, VaultConfig} from "./interfaces/CounterbookTypes.sol";
import {CoreAgent} from "./CoreAgent.sol";
import {FeeMath} from "./libraries/FeeMath.sol";
import {Mandate} from "./libraries/Mandate.sol";
import {ParamsLib} from "./libraries/ParamsLib.sol";
import {VaultLib, VaultStore, Market, Claim} from "./libraries/VaultLib.sol";

/// @title CounterbookVault
/// @notice ERC-20 share vault holding one inventory across two venues: a single Uniswap v4
/// position (pool leg) and a HyperCore spot float held by its CoreAgent (book leg).
///  - NAV is computed on-chain from both venues at the HyperCore reference price (BBO mid), which
///    no EVM transaction can move within a block.
///  - deposit / redeem / recenter / crystallize are guarded: reads OK, |gap| <= gapTolerance,
///    basis <= basisCap, spread <= spreadCap, no transfer in flight.
///  - Redemptions pay the EVM legs pro rata at once and record an asynchronous claim for the
///    HyperCore leg (ERC-7540 style, Core leg only). `sweep()` brings Core funds back; `claim()` pays.
///  - The curator proposes Params inside immutable Bounds with a delay, and can pause deposits.
///    There is no owner or admin; nothing can move funds to an arbitrary address and redemptions
///    cannot be paused.
/// @dev NAV, guards, sweep, recenter and the redemption legs live in the linked library VaultLib
/// (DELEGATECALL, same storage) to keep this contract under 24 KB.
contract CounterbookVault is ERC20, ReentrancyGuard, IUnlockCallback, ICounterbookVault {
    using SafeERC20 for IERC20;

    /// @notice Shares minted to DEAD on the first deposit (share-inflation protection).
    uint256 public constant DEAD_SHARES = 1e12;
    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;
    /// @notice Minimum value (human quote * 1e18) of the first deposit.
    uint256 public constant MIN_FIRST_DEPOSIT_X18 = 1e15;

    IPoolManager public immutable poolManager;
    address public immutable override hook;
    address public immutable override coreAgent;
    address public immutable override curator;
    address public immutable override protocolFeeRecipient;
    address internal immutable _quote;
    uint8 internal immutable _dec0;
    uint8 internal immutable _dec1;

    VaultStore internal _s;

    error NotCurator();
    error NotPoolManager();
    error InvalidConfig();
    error ZeroAmount();
    error ZeroAddress();
    error NativeAmountMismatch();
    error DepositsArePaused();
    error Slippage();
    error DepositTooSmall();
    error NoClaim();
    error ClaimNotReady();
    error CrystallizeTooEarly();
    error NoPendingParams();
    error ParamsDelayNotElapsed();
    error TransferFailed();
    error UnexpectedSender();

    modifier onlyCurator() {
        if (msg.sender != curator) revert NotCurator();
        _;
    }

    /// @param hook_ The mined hook address (deployed before the vault).
    /// @dev Deploys the CoreAgent, so the agent's `vault` is this contract and its `hook` is `hook_`.
    constructor(
        IPoolManager poolManager_,
        address hook_,
        MandateConfig memory m,
        VaultConfig memory vc,
        Bounds memory b,
        Params memory p,
        string memory name_,
        string memory symbol_
    ) ERC20(name_, symbol_) {
        Mandate.validate(m);
        ParamsLib.validateBounds(b);
        ParamsLib.validate(p, b);
        if (
            address(poolManager_) == address(0) || hook_ == address(0) || vc.curator == address(0)
                || vc.protocolFeeRecipient == address(0) || vc.gapTolerance == 0 || vc.gapTolerance > 1e6
                || vc.transitBlocks == 0
        ) revert InvalidConfig();

        address agent = address(new CoreAgent(hook_, m, vc.maxOrderDeviation, vc.coreHypeReserveWei));
        poolManager = poolManager_;
        hook = hook_;
        coreAgent = agent;
        curator = vc.curator;
        protocolFeeRecipient = vc.protocolFeeRecipient;
        _quote = m.quoteToken;
        _dec0 = m.decimals0;
        _dec1 = m.decimals1;

        _s.poolManager = poolManager_;
        _s.hook = hook_;
        _s.coreAgent = agent;
        _s.m = m;
        _s.gapTolerance = vc.gapTolerance;
        _s.transitBlocks = vc.transitBlocks;
        _s.recenterCooldownBlocks = vc.recenterCooldownBlocks;
        _s.coreHypeReserveWei = vc.coreHypeReserveWei;
        _s.bounds = b;
        _s.params = p;
    }

    /// @notice Native HYPE is accepted only from the PoolManager (takes) and the CoreAgent (returns).
    receive() external payable {
        if (msg.sender != address(poolManager) && msg.sender != coreAgent) revert UnexpectedSender();
    }

    // ================================================================== views

    /// @inheritdoc ICounterbookVault
    function poolKey() external view override returns (PoolKey memory) {
        return VaultLib.poolKey(_s);
    }

    /// @notice The mandate constants this vault was deployed with.
    function mandate() external view override returns (MandateConfig memory) {
        return _s.m;
    }

    /// @notice Pips; |pool - reference| / reference allowed for NAV-priced actions.
    function gapTolerance() external view override returns (uint32) {
        return _s.gapTolerance;
    }

    /// @notice Outstanding async-redemption liabilities, token base units.
    function claimsOutstanding() external view override returns (uint256 claims0, uint256 claims1) {
        return (_s.claims0, _s.claims1);
    }

    /// @notice Last sweep's EVM -> Core amounts and the block until which they count as in flight.
    function transitState()
        external
        view
        override
        returns (uint256 transit0, uint256 transit1, uint64 until)
    {
        return (_s.transit0, _s.transit1, _s.transitUntil);
    }

    /// @notice Blocks of the last crystallization and the last recenter.
    function lastActionBlocks() external view override returns (uint64 crystallizedAt, uint64 recenteredAt) {
        return (_s.lastCrystallizeBlock, _s.lastRecenterBlock);
    }

    /// @inheritdoc ICounterbookVault
    function position() external view override returns (int24 tickLower, int24 tickUpper, uint128 liquidity) {
        return (_s.tickLower, _s.tickUpper, _s.liquidity);
    }

    /// @inheritdoc ICounterbookVault
    function params() external view override returns (Params memory) {
        return _s.params;
    }

    /// @inheritdoc ICounterbookVault
    function bounds() external view override returns (Bounds memory) {
        return _s.bounds;
    }

    /// @inheritdoc ICounterbookVault
    function pendingParams()
        external
        view
        override
        returns (Params memory p, uint64 activatesAt, bool exists)
    {
        return (_s.pending, _s.pendingAt, _s.pendingExists);
    }

    /// @inheritdoc ICounterbookVault
    function nav() external view override returns (Nav memory n) {
        (n,) = VaultLib.nav(_s, 0);
    }

    /// @inheritdoc ICounterbookVault
    function pricePerShare() external view override returns (uint256) {
        uint256 supply = totalSupply();
        if (supply == 0) return 0;
        (Nav memory n,) = VaultLib.nav(_s, 0);
        return FullMath.mulDiv(n.navQuote, 1e18, supply);
    }

    /// @inheritdoc ICounterbookVault
    function hodlBasket() external view override returns (uint256 base, uint256 quote) {
        return (_s.hodlBase, _s.hodlQuote);
    }

    /// @inheritdoc ICounterbookVault
    function claimOf(address owner)
        external
        view
        override
        returns (uint256 amount0, uint256 amount1, bool ready)
    {
        Claim memory c = _s.claimOf[owner];
        amount0 = c.amount0;
        amount1 = c.amount1;
        ready = (amount0 != 0 || amount1 != 0) && address(this).balance + coreAgent.balance >= amount0
            && IERC20(_quote).balanceOf(address(this)) + IERC20(_quote).balanceOf(coreAgent) >= amount1;
    }

    /// @inheritdoc ICounterbookVault
    function depositsPaused() external view override returns (bool) {
        return _s.depositsPaused;
    }

    /// @inheritdoc ICounterbookVault
    /// @dev True while the last sweep's transfer has not shown up on the other venue yet (or until
    /// its hard deadline). Only deposits and crystallize wait for it; redemptions and claims don't.
    function inTransit() external view override returns (bool) {
        (, Market memory s) = VaultLib.nav(_s, 0);
        return s.locked;
    }

    /// @inheritdoc ICounterbookVault
    /// @dev Shares for depositing at most (amount0, amount1); see `quoteDeposit`.
    function previewDeposit(uint256 amount0, uint256 amount1)
        external
        view
        override
        returns (uint256 shares)
    {
        (shares,,) = quoteDeposit(amount0, amount1);
    }

    /// @inheritdoc ICounterbookVault
    function quoteDeposit(uint256 amount0Max, uint256 amount1Max)
        public
        view
        override
        returns (uint256 shares, uint256 used0, uint256 used1)
    {
        (Nav memory n, Market memory s) = VaultLib.nav(_s, 0);
        if (n.priceX18 == 0) return (0, 0, 0);
        return _depositAmounts(amount0Max, amount1Max, n.priceX18, s);
    }

    // ================================================================== user actions

    /// @inheritdoc ICounterbookVault
    /// @dev Deposits are proportional to the vault's current net composition (audit M-1): the
    /// limiting side sets the shares, the other side is taken in the same ratio, and the unused
    /// native HYPE is refunded (only the used quote amount is pulled). A deposit followed by a
    /// redemption is therefore no trade. The first deposit sets the composition and is valued at the
    /// reference price. Native HYPE is passed as msg.value == amount0Max.
    function deposit(uint256 amount0Max, uint256 amount1Max, uint256 minShares, address to)
        external
        payable
        override
        nonReentrant
        returns (uint256 shares, uint256 used0, uint256 used1)
    {
        if (_s.depositsPaused) revert DepositsArePaused();
        if (msg.value != amount0Max) revert NativeAmountMismatch();
        if (to == address(0)) revert ZeroAddress();
        if (amount0Max == 0 && amount1Max == 0) revert ZeroAmount();

        (Nav memory n, Market memory s) = VaultLib.guarded(_s, msg.value, true, true);

        bool first = totalSupply() == 0;
        (shares, used0, used1) = _depositAmounts(amount0Max, amount1Max, n.priceX18, s);
        uint256 valueX18 = _valueX18(used0, used1, n.priceX18);
        if (first) {
            if (valueX18 < MIN_FIRST_DEPOSIT_X18) revert DepositTooSmall();
            _mint(DEAD, DEAD_SHARES);
            // PPS starts at 1e18 (one quote unit per share): set the HODL basket at target weights.
            _resetBasket(1e18, n.priceX18);
            _s.lastCrystallizeBlock = uint64(block.number);
        }
        if (shares == 0 || shares < minShares) revert Slippage();

        if (used1 != 0) {
            IERC20 q = IERC20(_quote);
            uint256 before = q.balanceOf(address(this));
            q.safeTransferFrom(msg.sender, address(this), used1);
            if (q.balanceOf(address(this)) - before != used1) revert TransferFailed();
        }
        _mint(to, shares);
        if (amount0Max > used0) {
            (bool ok,) = msg.sender.call{value: amount0Max - used0}("");
            if (!ok) revert TransferFailed();
        }

        VaultLib.syncHook(_s, s);
        emit Deposited(
            msg.sender, to, used0, used1, shares, FullMath.mulDiv(s.navX18 + valueX18, 10 ** _dec1, 1e18)
        );
    }

    /// @inheritdoc ICounterbookVault
    /// @dev With f = shares / supply: the principal of f of the position plus f of free EVM idle now,
    /// and a claim on f of the HyperCore float (net of claims EVM idle does not cover).
    function redeem(uint256 shares, uint256 min0, uint256 min1, address to)
        external
        override
        nonReentrant
        returns (uint256 out0, uint256 out1, uint256 claim0, uint256 claim1)
    {
        if (shares == 0) revert ZeroAmount();
        if (to == address(0)) revert ZeroAddress();
        // Redemptions are pro rata per bucket, so they never wait for a transfer in flight.
        (Nav memory n, Market memory s) = VaultLib.guarded(_s, 0, false, true);

        uint256 supply = totalSupply();
        _burn(msg.sender, shares);
        (out0, out1, claim0, claim1) = VaultLib.redeemLegs(_s, n, shares, supply, msg.sender);
        if (out0 < min0 || out1 < min1) revert Slippage();

        emit Redeemed(msg.sender, to, shares, out0, out1, claim0, claim1);
        _pay(to, out0, out1);
        VaultLib.syncHook(_s, s);
    }

    /// @inheritdoc ICounterbookVault
    /// @dev Pays as much of the caller's claim as EVM balances (vault + agent) cover, per token
    /// (audit L-3); the rest stays claimable. Reverts ClaimNotReady if nothing can be paid.
    function claim(address to) external override nonReentrant returns (uint256 amount0, uint256 amount1) {
        if (to == address(0)) revert ZeroAddress();
        Claim storage c = _s.claimOf[msg.sender];
        if (c.amount0 == 0 && c.amount1 == 0) revert NoClaim();
        VaultLib.pullFromAgent(_s);
        amount0 = Math.min(c.amount0, address(this).balance);
        amount1 = Math.min(c.amount1, IERC20(_quote).balanceOf(address(this)));
        if (amount0 == 0 && amount1 == 0) revert ClaimNotReady();
        c.amount0 -= uint128(amount0);
        c.amount1 -= uint128(amount1);
        _s.claims0 -= amount0;
        _s.claims1 -= amount1;
        emit Claimed(msg.sender, to, amount0, amount1);
        _pay(to, amount0, amount1);
    }

    // ================================================================== maintenance

    /// @inheritdoc ICounterbookVault
    function recenter() external override nonReentrant {
        VaultLib.recenter(_s);
    }

    /// @inheritdoc ICounterbookVault
    function sweep() external override nonReentrant {
        VaultLib.sweep(_s);
    }

    /// @inheritdoc ICounterbookVault
    /// @dev Performance fee against a HODL basket with a high-water mark (design 9.3):
    /// if PPS > B = b * P + q: owed F = perf * (PPS - B) * supply, feeShares = F * supply / (NAV - F),
    /// minted to the protocol and the curator, and (b, q) reset at the post-fee PPS and current P.
    function crystallize() external override nonReentrant returns (uint256 feeShares) {
        (Nav memory n, Market memory s) = VaultLib.guarded(_s, 0, true, true);
        Bounds memory b = _s.bounds;
        if (block.number < uint256(_s.lastCrystallizeBlock) + b.crystallizeEveryBlocks) {
            revert CrystallizeTooEarly();
        }
        uint256 supply = totalSupply();
        if (supply == 0) revert ZeroAmount();

        uint256 ppsX18 = FullMath.mulDiv(s.navX18, 1e18, supply);
        uint256 benchmarkX18 = _benchmarkX18(n.priceX18);
        _s.lastCrystallizeBlock = uint64(block.number);

        if (ppsX18 > benchmarkX18) {
            uint256 perf = uint256(b.curatorPerfFee) + uint256(b.protocolPerfFee);
            uint256 owedX18 = FullMath.mulDiv(ppsX18 - benchmarkX18, supply, 1e18) * perf / 1e6;
            if (owedX18 != 0 && owedX18 < s.navX18) {
                feeShares = FullMath.mulDiv(owedX18, supply, s.navX18 - owedX18);
                uint256 protocolShares = feeShares * b.protocolPerfFee / perf;
                if (protocolShares != 0) _mint(protocolFeeRecipient, protocolShares);
                if (feeShares > protocolShares) _mint(curator, feeShares - protocolShares);
            }
            _resetBasket(FullMath.mulDiv(s.navX18, 1e18, supply + feeShares), n.priceX18);
        }
        emit Crystallized(feeShares, ppsX18, benchmarkX18);
    }

    // ================================================================== curator

    /// @inheritdoc ICounterbookVault
    function proposeParams(Params calldata p) external override onlyCurator {
        ParamsLib.validate(p, _s.bounds);
        _s.pending = p;
        uint64 activatesAt = uint64(block.number) + _s.bounds.paramDelayBlocks;
        _s.pendingAt = activatesAt;
        _s.pendingExists = true;
        emit ParamsProposed(keccak256(abi.encode(p)), activatesAt);
    }

    /// @inheritdoc ICounterbookVault
    function activateParams() external override {
        if (!_s.pendingExists) revert NoPendingParams();
        if (block.number < _s.pendingAt) revert ParamsDelayNotElapsed();
        Params memory p = _s.pending;
        uint32 oldWeight = _s.params.targetWeight;
        _s.params = p;
        delete _s.pending;
        delete _s.pendingAt;
        delete _s.pendingExists;
        if (p.targetWeight != oldWeight && totalSupply() != 0) {
            // Re-split the HODL benchmark at the new weight, keeping its value, so a weight change
            // is never paid as outperformance (audit L-2).
            (Nav memory n,) = VaultLib.nav(_s, 0);
            if (n.priceX18 == 0) revert VaultLib.ReadsFailed();
            _resetBasket(_benchmarkX18(n.priceX18), n.priceX18);
        }
        ICounterbookHook(hook).syncParams();
        emit ParamsActivated(keccak256(abi.encode(p)));
    }

    /// @inheritdoc ICounterbookVault
    function setDepositsPaused(bool paused) external override onlyCurator {
        _s.depositsPaused = paused;
        emit DepositsPausedSet(paused);
    }

    // ================================================================== v4 callback

    /// @notice PoolManager callback; see VaultLib.onUnlock.
    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        return VaultLib.onUnlock(_s, data);
    }

    // ================================================================== internal

    function _valueX18(uint256 amount0, uint256 amount1, uint256 priceX18) internal view returns (uint256) {
        return FeeMath.value0X18(amount0, priceX18, _dec0) + FeeMath.value1X18(amount1, _dec1);
    }

    /// @dev Proportional deposit (audit M-1). First deposit: everything, valued at the reference.
    /// Otherwise shares = min over tokens of amountMax * supply / net, and each token is taken in
    /// the vault's ratio, rounded up (in the vault's favor).
    function _depositAmounts(uint256 a0, uint256 a1, uint256 priceX18, Market memory s)
        internal
        view
        returns (uint256 shares, uint256 used0, uint256 used1)
    {
        uint256 supply = totalSupply();
        if (supply == 0) {
            uint256 v = _valueX18(a0, a1, priceX18);
            return (v > DEAD_SHARES ? v - DEAD_SHARES : 0, a0, a1);
        }
        uint256 net0 = s.net0;
        uint256 net1 = s.net1;
        if (net0 == 0 && net1 == 0) return (0, 0, 0);
        uint256 s0 = net0 == 0 ? type(uint256).max : FullMath.mulDiv(a0, supply, net0);
        uint256 s1 = net1 == 0 ? type(uint256).max : FullMath.mulDiv(a1, supply, net1);
        shares = s0 < s1 ? s0 : s1;
        if (net0 != 0) used0 = Math.mulDiv(shares, net0, supply, Math.Rounding.Ceil);
        if (net1 != 0) used1 = Math.mulDiv(shares, net1, supply, Math.Rounding.Ceil);
    }

    /// @dev HODL basket per 1e18 shares at target weights: b = w * PPS / P, q = (1 - w) * PPS.
    /// Rounded up, so rounding never shows up as outperformance (it rounds against the curator).
    function _resetBasket(uint256 ppsX18, uint256 priceX18) internal {
        uint256 w = _s.params.targetWeight;
        _s.hodlBase = Math.mulDiv(ppsX18 * w, 10 ** _dec0, priceX18 * 1e6, Math.Rounding.Ceil);
        _s.hodlQuote = Math.mulDiv(ppsX18 * (1e6 - w), 10 ** _dec1, 1e24, Math.Rounding.Ceil);
    }

    /// @dev Benchmark B = b * P + q per 1e18 shares, human quote * 1e18, rounded up.
    function _benchmarkX18(uint256 priceX18) internal view returns (uint256) {
        return Math.mulDiv(_s.hodlBase, priceX18, 10 ** _dec0, Math.Rounding.Ceil)
            + Math.mulDiv(_s.hodlQuote, 1e18, 10 ** _dec1, Math.Rounding.Ceil);
    }

    function _pay(address to, uint256 amount0, uint256 amount1) internal {
        if (amount1 != 0) IERC20(_quote).safeTransfer(to, amount1);
        if (amount0 != 0) {
            (bool success,) = to.call{value: amount0}("");
            if (!success) revert TransferFailed();
        }
    }

    function _subSat(uint256 a, uint256 b) internal pure returns (uint256) {
        return a > b ? a - b : 0;
    }
}
