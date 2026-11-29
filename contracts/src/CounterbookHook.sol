// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {BaseHook} from "@openzeppelin/uniswap-hooks/base/BaseHook.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";

import {ICounterbookHook} from "./interfaces/ICounterbookHook.sol";
import {ICounterbookVault} from "./interfaces/ICounterbookVault.sol";
import {ICoreAgent} from "./interfaces/ICoreAgent.sol";
import {Params, Nav, MandateConfig, HookConfig} from "./interfaces/CounterbookTypes.sol";
import {FeeMath} from "./libraries/FeeMath.sol";
import {HyperCoreReader} from "./libraries/HyperCoreReader.sol";
import {PxRules} from "./libraries/PxRules.sol";
import {CoreActions} from "./libraries/CoreActions.sol";
import {Mandate} from "./libraries/Mandate.sol";

/// @title CounterbookHook
/// @notice Uniswap v4 hook (OpenZeppelin uniswap-hooks BaseHook) for the Counterbook HYPE/USDC pool.
///  - beforeInitialize: one pool only, dynamic fee, mandate currencies and tick spacing, deployer only.
///  - beforeAddLiquidity: only the vault can add liquidity.
///  - beforeSwap: prices every swap from same-block HyperCore state (FeeMath) and returns
///    `fee | OVERRIDE_FEE_FLAG` on every path. A failed read gives the fallback fee, never a revert.
///  - afterSwap: accrues the swap's LP fee (from BalanceDelta) into the cached inventory, then maybe
///    runs the fast rebalancing loop (design 6.2). The loop wraps every external call in try/catch
///    with a gas stipend, so it cannot revert the swap.
/// Inventory model (design 6.1): the position is valued at the HyperCore reference price, so its
/// token amounts follow the reference price, not the pool price. The hook caches the position
/// (ticks, liquidity) and the net inventory outside the position principal ("extra": EVM idle,
/// Core balances, transfers in flight and accrued fees, minus claims); the skew used by the fee is
/// recomputed at the fresh reference price on every swap.
/// The gap-fee term follows Aven's insight (github.com/SATISH-JALAN/Aven).
contract CounterbookHook is BaseHook, ICounterbookHook {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    // ------------------------------------------------------------------ constants

    /// @notice MakerOrderCancelled reasons.
    uint8 public constant REASON_TTL = 1; // age exceeded ttlBlocks; cancel sent
    uint8 public constant REASON_REPRICE = 2; // |orderPx - mid| / mid > repriceTol; cancel sent
    uint8 public constant REASON_INACTIVE = 3; // hold == 0: filled or rejected (inferred, no action sent)
    uint8 public constant REASON_RETRY = 4; // a cancel was sent before but the order still rests; sent again

    /// @notice Gas stipends for the fast loop's external calls. They bound what a misbehaving or
    /// expensive callee can consume, so the swap always keeps enough gas to finish.
    uint256 public constant NAV_GAS = 250_000;
    uint256 public constant EXISTS_GAS = 50_000;
    uint256 public constant AGENT_GAS = 200_000;

    /// @notice beforeSwap requires this much gas so a caller cannot starve the precompile reads
    /// (2 x READ_GAS) to force the fallback fee. A swap with less gas could not complete anyway.
    uint256 public constant MIN_SWAP_GAS = 100_000;

    /// @dev Transient slot holding this swap's market snapshot (ok | bid | ask | fee) for afterSwap.
    bytes32 private constant SNAPSHOT_SLOT =
        0x3d7ad5ff8c8b4f2a7f0bfc5b8f6f9a3d2c1b0a99887766554433221100ffeedd;

    // ------------------------------------------------------------------ immutables

    address public immutable override wirer;
    address public immutable quoteToken;
    uint32 public immutable spotAsset;
    uint32 public immutable perpIndex;
    uint8 public immutable szDecimalsBase;
    uint8 public immutable szDecimalsPerp;
    uint8 public immutable weiDecimalsBase;
    uint8 public immutable decimals0;
    uint8 public immutable decimals1;
    int24 public immutable tickSpacing;
    bytes32 public immutable mandateHash;
    uint32 public immutable repriceTol;
    uint32 public immutable maxSlippage;
    uint32 public immutable minGasForLoop;

    // ------------------------------------------------------------------ state

    address public override vault; // set once by `wire`
    uint24 public override fallbackFee; // copied from the vault's Bounds at wiring
    address public override coreAgent; // set once by `wire`
    bytes32 internal _poolId; // set once by beforeInitialize
    Params internal _params;
    uint128 internal _extra0; // net inventory outside the position principal, currency0 units
    uint128 internal _extra1; // same, currency1 units
    int24 internal _posLower;
    int24 internal _posUpper;
    uint128 internal _posLiquidity;
    LiveOrder internal _live;
    uint64 internal _lastDispatch;
    uint64 public dispatchNonce;
    uint64 internal _hypeReserveWei; // copied from the CoreAgent at wiring
    /// @notice Block a cancel was last sent for the live order (0 = none). The record is kept until
    /// HyperCore shows the order gone, so a cancel that did not land is sent again (audit I-1).
    uint64 public cancelSentBlock;
    /// @notice HyperCore total of the token the live order sells, when it was placed (EVM units).
    uint128 public placedCoreBalance;

    // ------------------------------------------------------------------ errors

    error NotWirer();
    error NotVault();
    error AlreadyWired();
    error NotWired();
    error WiringMismatch();
    error AlreadyInitialized();
    error InvalidPoolKey();
    error OnlyVaultLiquidity();
    error InvalidConfig();
    error InsufficientGas();
    error NotReady();

    constructor(IPoolManager poolManager_, MandateConfig memory cfg, HookConfig memory hc, address wirer_)
        BaseHook(poolManager_)
    {
        Mandate.validate(cfg);
        if (
            wirer_ == address(0) || hc.repriceTol == 0 || hc.maxSlippage == 0 || hc.maxSlippage >= 1e6
                || hc.minGasForLoop < NAV_GAS + EXISTS_GAS + AGENT_GAS + 2 * HyperCoreReader.READ_GAS + 50_000
        ) revert InvalidConfig();
        wirer = wirer_;
        quoteToken = cfg.quoteToken;
        spotAsset = cfg.spotAsset;
        perpIndex = cfg.perpIndex;
        szDecimalsBase = cfg.szDecimalsBase;
        szDecimalsPerp = cfg.szDecimalsPerp;
        weiDecimalsBase = cfg.weiDecimalsBase;
        decimals0 = cfg.decimals0;
        decimals1 = cfg.decimals1;
        tickSpacing = cfg.tickSpacing;
        mandateHash = keccak256(abi.encode(cfg));
        repriceTol = hc.repriceTol;
        maxSlippage = hc.maxSlippage;
        minGasForLoop = hc.minGasForLoop;
    }

    modifier onlyVault() {
        if (msg.sender != vault) revert NotVault();
        _;
    }

    /// @inheritdoc BaseHook
    function getHookPermissions() public pure override returns (Hooks.Permissions memory) {
        return Hooks.Permissions({
            beforeInitialize: true,
            afterInitialize: false,
            beforeAddLiquidity: true,
            afterAddLiquidity: false,
            beforeRemoveLiquidity: false,
            afterRemoveLiquidity: false,
            beforeSwap: true,
            afterSwap: true,
            beforeDonate: false,
            afterDonate: false,
            beforeSwapReturnDelta: false,
            afterSwapReturnDelta: false,
            afterAddLiquidityReturnDelta: false,
            afterRemoveLiquidityReturnDelta: false
        });
    }

    // ------------------------------------------------------------------ wiring

    /// @inheritdoc ICounterbookHook
    function wire(address vault_) external override {
        if (msg.sender != wirer) revert NotWirer();
        if (vault != address(0)) revert AlreadyWired();
        ICounterbookVault v = ICounterbookVault(vault_);
        if (v.hook() != address(this)) revert WiringMismatch();
        address agent = v.coreAgent();
        if (ICoreAgent(agent).vault() != vault_ || ICoreAgent(agent).hook() != address(this)) {
            revert WiringMismatch();
        }
        if (keccak256(abi.encode(IVaultMandate(vault_).mandate())) != mandateHash) revert WiringMismatch();
        vault = vault_;
        coreAgent = agent;
        _params = v.params();
        fallbackFee = v.bounds().fallbackFee;
        _hypeReserveWei = ICoreAgent(agent).coreHypeReserveWei();
    }

    /// @inheritdoc ICounterbookHook
    function syncInventory(
        uint256 extra0,
        uint256 extra1,
        int24 tickLower,
        int24 tickUpper,
        uint128 liquidity
    ) external override onlyVault {
        _extra0 = _toU128(extra0);
        _extra1 = _toU128(extra1);
        _posLower = tickLower;
        _posUpper = tickUpper;
        _posLiquidity = liquidity;
    }

    /// @inheritdoc ICounterbookHook
    function syncParams() external override onlyVault {
        _params = ICounterbookVault(vault).params();
    }

    // ------------------------------------------------------------------ hook callbacks

    function _beforeInitialize(address sender, PoolKey calldata key, uint160)
        internal
        override
        returns (bytes4)
    {
        if (vault == address(0)) revert NotWired();
        if (sender != wirer) revert NotWirer();
        if (_poolId != bytes32(0)) revert AlreadyInitialized();
        if (
            key.fee != LPFeeLibrary.DYNAMIC_FEE_FLAG || address(key.hooks) != address(this)
                || Currency.unwrap(key.currency0) != address(0)
                || Currency.unwrap(key.currency1) != quoteToken || key.tickSpacing != tickSpacing
        ) revert InvalidPoolKey();
        _poolId = PoolId.unwrap(key.toId());
        return this.beforeInitialize.selector;
    }

    function _beforeAddLiquidity(
        address sender,
        PoolKey calldata,
        ModifyLiquidityParams calldata,
        bytes calldata
    ) internal view override returns (bytes4) {
        if (sender != vault) revert OnlyVaultLiquidity();
        return this.beforeAddLiquidity.selector;
    }

    function _beforeSwap(address, PoolKey calldata key, SwapParams calldata params, bytes calldata)
        internal
        override
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        if (gasleft() < MIN_SWAP_GAS) revert InsufficientGas();

        (bool okB, uint64 bid, uint64 ask) = HyperCoreReader.bbo(spotAsset);
        (bool okO, uint64 oraclePx) = HyperCoreReader.oraclePx(perpIndex);
        if (!okB) emit ReadFailed(HyperCoreReader.BBO);
        if (!okO) emit ReadFailed(HyperCoreReader.ORACLE_PX);

        (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(key.toId());
        Params memory p = _params;
        int256 skew = okB ? _cachedSkew(bid, ask, p.targetWeight) : int256(0);

        FeeMath.Result memory r = FeeMath.quote(
            p,
            fallbackFee,
            FeeMath.Market(szDecimalsBase, szDecimalsPerp, decimals0, decimals1),
            FeeMath.Inputs({
                readsOk: okB && okO,
                bid: bid,
                ask: ask,
                oraclePx: oraclePx,
                sqrtPriceX96: sqrtPriceX96,
                zeroForOne: params.zeroForOne,
                skewPips: skew,
                liveOrder: _live.cloid != 0
            })
        );

        _storeSnapshot(okB, bid, ask, r.fee);
        emit SwapPriced(params.zeroForOne, r.fee, r.gapPips, r.spreadPips, skew, r.regime, bid, ask);
        return
            (
                this.beforeSwap.selector,
                BeforeSwapDeltaLibrary.ZERO_DELTA,
                r.fee | LPFeeLibrary.OVERRIDE_FEE_FLAG
            );
    }

    function _afterSwap(
        address sender,
        PoolKey calldata,
        SwapParams calldata,
        BalanceDelta delta,
        bytes calldata
    ) internal override returns (bytes4, int128) {
        // The vault itself only swaps to realign an empty pool inside recenter: nothing to accrue,
        // and its NAV is mid-update, so the loop must not run.
        if (sender == vault) return (this.afterSwap.selector, 0);
        // The position principal is valued at the reference price, so the swap itself leaves the
        // cached inventory unchanged; only the LP fee it paid (a share of the input leg, owed to
        // the vault's position) is added.
        (,,, uint24 fee) = _loadSnapshot();
        int128 a0 = delta.amount0();
        int128 a1 = delta.amount1();
        if (a0 < 0) _extra0 = _toU128(uint256(_extra0) + uint256(-int256(a0)) * fee / 1e6);
        if (a1 < 0) _extra1 = _toU128(uint256(_extra1) + uint256(-int256(a1)) * fee / 1e6);
        _runLoop(false);
        return (this.afterSwap.selector, 0);
    }

    // ------------------------------------------------------------------ fast loop

    /// @inheritdoc ICounterbookHook
    function poke() external override {
        if (vault == address(0) || _poolId == bytes32(0)) revert NotReady();
        _runLoop(true);
    }

    /// @dev Design 6.2. Never reverts: every external call is try/catch with a gas stipend.
    /// `force` (poke) skips the gas floor and the cheap pre-check, and refreshes the cached
    /// inventory even during the cooldown.
    function _runLoop(bool force) internal {
        Params memory p = _params;
        uint64 last = _lastDispatch;
        bool coolingDown = last != 0 && block.number < uint256(last) + p.cooldownBlocks;

        if (!force) {
            if (coolingDown || gasleft() < minGasForLoop) return;
            (bool okSnap, uint64 sBid, uint64 sAsk,) = _loadSnapshot();
            if (!okSnap) return;
            if (_live.cloid == 0 && _abs(_cachedSkew(sBid, sAsk, p.targetWeight)) <= p.softBand) return;
        }

        // Full read: NAV across venues (vault view) and the live position.
        Nav memory n;
        address v = vault;
        try ICounterbookVault(v).nav{gas: NAV_GAS}() returns (Nav memory r) {
            n = r;
        } catch {
            return;
        }
        if (!n.ok || n.navQuote == 0 || n.priceX18 == 0) return;
        // While a sweep's transfer is in flight, balances on the two venues are inconsistent:
        // neither refresh the cache from them nor trade on them (audit L-1).
        if (n.transit0 != 0 || n.transit1 != 0) return;
        (bool okB, uint64 bid, uint64 ask) = HyperCoreReader.bbo(spotAsset);
        if (!okB) return;
        try ICounterbookVault(v).position{gas: EXISTS_GAS}() returns (int24 lower, int24 upper, uint128 liq) {
            _refreshCache(n, bid, ask, lower, upper, liq);
        } catch {
            return;
        }
        if (coolingDown) return;

        address agent = coreAgent;
        try ICoreAgent(agent).coreAccountActive{gas: EXISTS_GAS}() returns (bool active) {
            if (!active) return;
        } catch {
            return;
        }

        uint256 mid = FeeMath.bboMid(bid, ask) * (10 ** uint256(szDecimalsBase));
        if (_manageLive(p, n, mid, agent)) return;
        // Never stack orders: a new one goes out only when nothing rests on either side (audit I-1).
        if (n.coreHold0 != 0 || n.coreHold1 != 0) return;
        if (_abs(n.skew) <= p.softBand) return;
        (bool okPlan, bool isBuy, uint64 px, uint64 sz, uint8 tif) = _planOrder(p, n, bid, ask, mid);
        if (!okPlan) return;

        uint64 nonce = dispatchNonce;
        uint128 cloid = uint128(uint256(keccak256(abi.encode(block.number, nonce)))) | 1;
        try ICoreAgent(agent).placeOrder{gas: AGENT_GAS}(isBuy, px, sz, tif, cloid) {
            _live = LiveOrder({
                cloid: cloid, isBuy: isBuy, limitPx: px, sz: sz, tif: tif, placedBlock: uint64(block.number)
            });
            placedCoreBalance = _toU128(isBuy ? n.core1 : n.core0);
            cancelSentBlock = 0;
            _lastDispatch = uint64(block.number);
            dispatchNonce = nonce + 1;
            emit MakerOrderPlaced(cloid, isBuy, px, sz, tif, uint64(mid));
        } catch {}
    }

    /// @dev Live-order bookkeeping. Returns true while the order is, or may still be, live (the
    /// loop then sends nothing new). HyperCore never reports order status, so state is inferred
    /// from balances: hold > 0 means resting; hold == 0 with the sold balance changed means filled;
    /// hold == 0 with nothing changed means rejected, cancelled, or not arrived yet, and is only
    /// concluded after ttlBlocks (so a CoreWriter delay longer than the cooldown can't cause a
    /// second order).
    function _manageLive(Params memory p, Nav memory n, uint256 mid, address agent) internal returns (bool) {
        LiveOrder memory lo = _live;
        if (lo.cloid == 0) return false;
        uint64 cancelAt = cancelSentBlock;
        if ((lo.isBuy ? n.coreHold1 : n.coreHold0) == 0) {
            bool moved = (lo.isBuy ? n.core1 : n.core0) != placedCoreBalance;
            if (!moved && cancelAt == 0 && block.number <= uint256(lo.placedBlock) + p.ttlBlocks) {
                return true;
            }
            delete _live;
            cancelSentBlock = 0;
            if (cancelAt == 0) emit MakerOrderCancelled(lo.cloid, REASON_INACTIVE);
            return false;
        }
        uint8 reason;
        if (cancelAt != 0) {
            reason = REASON_RETRY; // still resting after a cancel (the loop's cooldown spaced the retry)
        } else if (block.number > uint256(lo.placedBlock) + p.ttlBlocks) {
            reason = REASON_TTL;
        } else if (_absDiff(lo.limitPx, mid) * 1e6 / mid > repriceTol) {
            reason = REASON_REPRICE;
        }
        if (reason != 0) {
            try ICoreAgent(agent).cancelOrder{gas: AGENT_GAS}(lo.cloid) {
                cancelSentBlock = uint64(block.number);
                _lastDispatch = uint64(block.number);
                emit MakerOrderCancelled(lo.cloid, reason);
            } catch {}
        }
        return true;
    }

    /// @dev Side, price, size and time-in-force of the next order (design 6.2 step 4).
    /// Prices and sizes are CoreWriter units (1e8 * human).
    function _planOrder(Params memory p, Nav memory n, uint64 bid, uint64 ask, uint256 mid)
        internal
        view
        returns (bool ok, bool isBuy, uint64 px64, uint64 sz64, uint8 tif)
    {
        uint8 szDec = szDecimalsBase;
        uint256 scale = 10 ** uint256(szDec);
        uint256 absK = _abs(n.skew);
        isBuy = n.skew < 0;

        uint256 px;
        if (absK <= p.hardBand) {
            // Maker: offsetTicks behind the touch, rounded to the passive side.
            tif = CoreActions.TIF_ALO;
            if (isBuy) {
                uint256 bid8 = uint256(bid) * scale;
                uint256 off = uint256(p.offsetTicks) * PxRules.tickSize(bid8, szDec);
                if (off >= bid8) return (false, false, 0, 0, 0);
                px = PxRules.roundPx(bid8 - off, szDec, false);
            } else {
                uint256 ask8 = uint256(ask) * scale;
                px = PxRules.roundPx(
                    ask8 + uint256(p.offsetTicks) * PxRules.tickSize(ask8, szDec), szDec, true
                );
            }
        } else {
            // Urgent: IOC limited to maxSlippage from the mid.
            tif = CoreActions.TIF_IOC;
            if (isBuy) {
                px = PxRules.roundPx(mid * (1e6 + uint256(maxSlippage)) / 1e6, szDec, false);
            } else {
                px = PxRules.roundPx(mid * (1e6 - uint256(maxSlippage)) / 1e6, szDec, true);
            }
        }
        if (px == 0 || px > type(uint64).max) return (false, false, 0, 0, 0);

        // sz = min(|k|, maxOrderFraction) * NAV / P, capped by free Core balance, rounded to the lot.
        uint256 frac = absK < p.maxOrderFraction ? absK : p.maxOrderFraction;
        uint256 notionalX18 = FeeMath.value1X18(n.navQuote, decimals1) * frac / 1e6;
        uint256 sz = notionalX18 * 1e8 / n.priceX18;
        uint256 cap;
        // Free Core balance of the token sold: not held, not owed to claimants beyond what EVM idle
        // covers (audit H-1), and for HYPE not the transfer-gas reserve.
        if (isBuy) {
            uint256 locked1 = n.coreHold1 + (n.claims1 > n.evm1 ? n.claims1 - n.evm1 : 0);
            cap = (n.core1 > locked1 ? n.core1 - locked1 : 0) * 1e16 / (px * (10 ** uint256(decimals1)));
        } else {
            uint256 locked0 = n.coreHold0 + Mandate.coreToEvm(_hypeReserveWei, weiDecimalsBase, decimals0)
                + (n.claims0 > n.evm0 ? n.claims0 - n.evm0 : 0);
            cap = (n.core0 > locked0 ? n.core0 - locked0 : 0) * 1e8 / (10 ** uint256(decimals0));
        }
        if (sz > cap) sz = cap;
        sz = PxRules.roundSzDown(sz, szDec);
        if (sz == 0 || sz > type(uint64).max || !PxRules.meetsMinNotional(px, sz)) {
            return (false, false, 0, 0, 0);
        }
        return (true, isBuy, uint64(px), uint64(sz), tif);
    }

    // ------------------------------------------------------------------ views

    /// @inheritdoc ICounterbookHook
    function quoteFee(bool zeroForOne)
        external
        view
        override
        returns (uint24 fee, uint8 regime, int256 gapPips, uint256 spreadPips, int256 skewPips)
    {
        (bool okB, uint64 bid, uint64 ask) = HyperCoreReader.bbo(spotAsset);
        (bool okO, uint64 oraclePx) = HyperCoreReader.oraclePx(perpIndex);
        uint160 sqrtPriceX96;
        if (_poolId != bytes32(0)) (sqrtPriceX96,,,) = poolManager.getSlot0(PoolId.wrap(_poolId));
        Params memory p = _params;
        skewPips = okB ? _cachedSkew(bid, ask, p.targetWeight) : int256(0);
        FeeMath.Result memory r = FeeMath.quote(
            p,
            fallbackFee,
            FeeMath.Market(szDecimalsBase, szDecimalsPerp, decimals0, decimals1),
            FeeMath.Inputs({
                readsOk: okB && okO,
                bid: bid,
                ask: ask,
                oraclePx: oraclePx,
                sqrtPriceX96: sqrtPriceX96,
                zeroForOne: zeroForOne,
                skewPips: skewPips,
                liveOrder: _live.cloid != 0
            })
        );
        return (r.fee, r.regime, r.gapPips, r.spreadPips, skewPips);
    }

    /// @inheritdoc ICounterbookHook
    function poolId() external view override returns (bytes32) {
        return _poolId;
    }

    /// @inheritdoc ICounterbookHook
    function liveOrder() external view override returns (LiveOrder memory) {
        return _live;
    }

    /// @inheritdoc ICounterbookHook
    function lastDispatchBlock() external view override returns (uint64) {
        return _lastDispatch;
    }

    /// @inheritdoc ICounterbookHook
    function cachedInventory()
        external
        view
        override
        returns (uint256 extra0, uint256 extra1, int24 tickLower, int24 tickUpper, uint128 liquidity)
    {
        return (_extra0, _extra1, _posLower, _posUpper, _posLiquidity);
    }

    /// @inheritdoc ICounterbookHook
    function hookParams() external view override returns (Params memory) {
        return _params;
    }

    // ------------------------------------------------------------------ internal helpers

    /// @dev Skew of the cached inventory at the reference price of (bid, ask): the cached position
    /// valued at the reference sqrt price plus the cached extra amounts.
    function _cachedSkew(uint64 bid, uint64 ask, uint32 targetWeight) internal view returns (int256) {
        (uint256 p0, uint256 p1) = _principal(
            FeeMath.refSqrtPriceX96(FeeMath.bboMid(bid, ask), szDecimalsBase, decimals0, decimals1)
        );
        uint256 v0 = FeeMath.value0X18(p0 + _extra0, FeeMath.refPriceX18(bid, ask, szDecimalsBase), decimals0);
        uint256 nav = v0 + FeeMath.value1X18(p1 + _extra1, decimals1);
        return FeeMath.skewPips(v0, nav, targetWeight);
    }

    /// @dev Token amounts of the cached position at `sqrtPriceX96` (principal only, rounded down).
    function _principal(uint160 sqrtPriceX96) internal view returns (uint256 a0, uint256 a1) {
        uint128 liq = _posLiquidity;
        if (liq == 0) return (0, 0);
        uint160 sqrtA = TickMath.getSqrtPriceAtTick(_posLower);
        uint160 sqrtB = TickMath.getSqrtPriceAtTick(_posUpper);
        if (sqrtPriceX96 <= sqrtA) {
            a0 = SqrtPriceMath.getAmount0Delta(sqrtA, sqrtB, liq, false);
        } else if (sqrtPriceX96 < sqrtB) {
            a0 = SqrtPriceMath.getAmount0Delta(sqrtPriceX96, sqrtB, liq, false);
            a1 = SqrtPriceMath.getAmount1Delta(sqrtA, sqrtPriceX96, liq, false);
        } else {
            a1 = SqrtPriceMath.getAmount1Delta(sqrtA, sqrtB, liq, false);
        }
    }

    /// @dev Rebuilds the cache from a full read: extra = net inventory - position principal at ref.
    function _refreshCache(Nav memory n, uint64 bid, uint64 ask, int24 lower, int24 upper, uint128 liq)
        private
    {
        _posLower = lower;
        _posUpper = upper;
        _posLiquidity = liq;
        (uint256 p0, uint256 p1) = _principal(
            FeeMath.refSqrtPriceX96(FeeMath.bboMid(bid, ask), szDecimalsBase, decimals0, decimals1)
        );
        uint256 net0 = n.amount0 > n.claims0 ? n.amount0 - n.claims0 : 0;
        uint256 net1 = n.amount1 > n.claims1 ? n.amount1 - n.claims1 : 0;
        _extra0 = _toU128(net0 > p0 ? net0 - p0 : 0);
        _extra1 = _toU128(net1 > p1 ? net1 - p1 : 0);
    }

    function _storeSnapshot(bool ok, uint64 bid, uint64 ask, uint24 fee) private {
        uint256 packed = (ok ? 1 : 0) | (uint256(bid) << 8) | (uint256(ask) << 72) | (uint256(fee) << 136);
        bytes32 slot = SNAPSHOT_SLOT;
        assembly ("memory-safe") {
            tstore(slot, packed)
        }
    }

    function _loadSnapshot() private view returns (bool ok, uint64 bid, uint64 ask, uint24 fee) {
        bytes32 slot = SNAPSHOT_SLOT;
        uint256 packed;
        assembly ("memory-safe") {
            packed := tload(slot)
        }
        ok = packed & 1 == 1;
        bid = uint64(packed >> 8);
        ask = uint64(packed >> 72);
        fee = uint24(packed >> 136);
    }

    function _toU128(uint256 x) private pure returns (uint128) {
        return x > type(uint128).max ? type(uint128).max : uint128(x);
    }

    function _abs(int256 x) private pure returns (uint256) {
        return x >= 0 ? uint256(x) : uint256(-x);
    }

    function _absDiff(uint256 a, uint256 b) private pure returns (uint256) {
        return a >= b ? a - b : b - a;
    }
}

/// @dev Minimal view the hook uses to check that the vault runs the same mandate.
interface IVaultMandate {
    function mandate() external view returns (MandateConfig memory);
}
