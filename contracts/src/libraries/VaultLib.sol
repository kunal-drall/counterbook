// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {FixedPoint128} from "@uniswap/v4-core/src/libraries/FixedPoint128.sol";
import {LiquidityAmounts} from "@uniswap/v4-periphery/src/libraries/LiquidityAmounts.sol";

import {ICounterbookVault} from "../interfaces/ICounterbookVault.sol";
import {ICoreAgent} from "../interfaces/ICoreAgent.sol";
import {ICounterbookHook} from "../interfaces/ICounterbookHook.sol";
import {Params, Bounds, Nav, MandateConfig} from "../interfaces/CounterbookTypes.sol";
import {FeeMath} from "./FeeMath.sol";
import {HyperCoreReader} from "./HyperCoreReader.sol";
import {Mandate} from "./Mandate.sol";

/// @notice An async-redemption claim on the HyperCore leg, in token base units.
struct Claim {
    uint128 amount0;
    uint128 amount1;
}

/// @notice All mutable state of CounterbookVault, plus its fixed wiring. Kept in one struct so the
/// external VaultLib functions (DELEGATECALLed by the vault) operate on the vault's own storage.
struct VaultStore {
    // ---- fixed at deployment
    IPoolManager poolManager;
    address hook;
    address coreAgent;
    MandateConfig m;
    uint32 gapTolerance;
    uint32 transitBlocks;
    uint32 recenterCooldownBlocks;
    uint64 coreHypeReserveWei;
    // ---- curator parameters
    Params params;
    Params pending;
    uint64 pendingAt;
    bool pendingExists;
    Bounds bounds;
    // ---- the single v4 position
    int24 tickLower;
    int24 tickUpper;
    uint128 liquidity;
    // ---- async claims (liabilities, excluded from NAV)
    mapping(address => Claim) claimOf;
    uint256 claims0;
    uint256 claims1;
    // ---- the last sweep's transfers
    uint256 transit0; // EVM -> Core, currency0 units
    uint256 transit1;
    uint64 transitUntil; // hard end of the window
    // ---- performance fee
    uint256 hodlBase;
    uint256 hodlQuote;
    uint64 lastCrystallizeBlock;
    uint64 lastRecenterBlock;
    bool depositsPaused;
    // ---- additions (audit M-2 / L-1): transfers are tracked until observed
    uint256 pull0; // Core -> EVM, currency0 units expected on the CoreAgent
    uint256 pull1;
    uint256 coreAtSweep0; // Core totals (wei) when the sweep was sent
    uint256 coreAtSweep1;
    uint64 lastSweepBlock;
}

/// @notice Market + accounting snapshot that backs `Nav`.
struct Market {
    bool readsOk;
    bool locked; // a sweep's transfer is still in flight: deposits and crystallize wait
    bool gapApplies; // false when the position is empty or pool and reference sit on the same side of it
    uint64 bid;
    uint64 ask;
    uint160 sqrtRef; // sqrtPriceX96 of the HyperCore reference mid
    uint160 sqrtPool; // pool slot0
    int256 gapPips;
    uint256 spreadPips;
    uint256 basisPips;
    uint256 navX18; // NAV, human quote * 1e18
    uint256 net0; // amount0 - claims0
    uint256 net1; // amount1 - claims1
    uint256 coreWei0;
    uint256 holdWei0;
    uint256 coreWei1;
    uint256 holdWei1;
}

/// @title VaultLib
/// @notice NAV, guards, the slow loop (sweep), recentering and redemption legs of
/// CounterbookVault. An external library (linked, DELEGATECALLed) so the vault stays under the
/// 24 KB code size limit. Every function runs in the vault's context: `address(this)` is the
/// vault, storage is the vault's `VaultStore`, and external calls come from the vault.
library VaultLib {
    using SafeERC20 for IERC20;
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;
    using BalanceDeltaLibrary for BalanceDelta;

    /// @notice Sweep hysteresis: the Core float only moves when outside +-25% of its target.
    uint256 internal constant SWEEP_BAND = 250_000;
    /// @notice A sweep may run once every SWEEP_COOLDOWN_MULT * transitBlocks blocks (audit M-2).
    uint256 internal constant SWEEP_COOLDOWN_MULT = 4;
    /// @notice A Core -> EVM pull moves at least this much value (10 quote units), so dust
    /// claims cannot trigger dust transfers (audit M-2).
    uint256 internal constant MIN_PULL_X18 = 10e18;
    /// @notice Gas HyperCore charges (in HYPE, at the EVM base fee) for a Core -> EVM transfer of a
    /// non-HYPE token, per the HyperCore <> HyperEVM transfers docs; doubled for headroom.
    uint256 internal constant TRANSFER_GAS = 200_000;

    uint8 internal constant OP_REMOVE = 1;
    uint8 internal constant OP_RECENTER = 2;

    error InTransit();
    error ReadsFailed();
    error BasisTooWide();
    error SpreadTooWide();
    error GapTooWide();
    error NothingToSweep();
    error NothingToRecenter();
    error RecenterCooldown();
    error SweepCooldown();

    // ================================================================== NAV

    /// @notice NAV across venues at the HyperCore reference price (design 6.1).
    /// `excludeNative` removes msg.value of a deposit in flight from the EVM balance.
    function nav(VaultStore storage st, uint256 excludeNative)
        public
        view
        returns (Nav memory n, Market memory s)
    {
        MandateConfig memory m = st.m;
        address agent = st.coreAgent;
        bool okB;
        bool okO;
        uint64 oraclePx;
        (okB, s.bid, s.ask) = HyperCoreReader.bbo(m.spotAsset);
        (okO, oraclePx) = HyperCoreReader.oraclePx(m.perpIndex);
        {
            (bool ok0, uint64 t0, uint64 h0,) = HyperCoreReader.spotBalance(agent, m.coreTokenBase);
            (bool ok1, uint64 t1, uint64 h1,) = HyperCoreReader.spotBalance(agent, m.coreTokenQuote);
            s.readsOk = okB && okO && ok0 && ok1;
            (s.coreWei0, s.holdWei0, s.coreWei1, s.holdWei1) = (t0, h0, t1, h1);
        }
        PoolId id = poolKey(st).toId();
        (s.sqrtPool,,,) = st.poolManager.getSlot0(id);

        if (okB) {
            uint256 mid = FeeMath.bboMid(s.bid, s.ask);
            n.priceX18 = FeeMath.refPriceX18(s.bid, s.ask, m.szDecimalsBase);
            s.sqrtRef = FeeMath.refSqrtPriceX96(mid, m.szDecimalsBase, m.decimals0, m.decimals1);
            s.spreadPips = (uint256(s.ask) - uint256(s.bid)) * 1e6 / mid;
            uint256 poolPx = FeeMath.poolPriceX18(s.sqrtPool, m.decimals0, m.decimals1);
            s.gapPips = (int256(poolPx) - int256(n.priceX18)) * FeeMath.PIPS / int256(n.priceX18);
            if (okO) {
                uint256 orc = FeeMath.oraclePriceX18(oraclePx, m.szDecimalsPerp);
                s.basisPips = (n.priceX18 > orc ? n.priceX18 - orc : orc - n.priceX18) * 1e6 / n.priceX18;
            }
        }
        Params memory p = st.params;
        n.ok = s.readsOk && s.basisPips <= p.basisCap && s.spreadPips <= p.spreadCap;

        (n.pool0, n.pool1, s.gapApplies) = _positionAmounts(st, id, okB ? s.sqrtRef : s.sqrtPool, s.sqrtPool);
        n.evm0 = address(this).balance - excludeNative + agent.balance;
        n.evm1 = IERC20(m.quoteToken).balanceOf(address(this)) + IERC20(m.quoteToken).balanceOf(agent);
        n.core0 = Mandate.coreToEvm(s.coreWei0, m.weiDecimalsBase, m.decimals0);
        n.core1 = Mandate.coreToEvm(s.coreWei1, m.weiDecimalsQuote, m.decimals1);
        n.coreHold0 = Mandate.coreToEvm(s.holdWei0, m.weiDecimalsBase, m.decimals0);
        n.coreHold1 = Mandate.coreToEvm(s.holdWei1, m.weiDecimalsQuote, m.decimals1);
        if (block.number < st.transitUntil) {
            bool pending0;
            bool pending1;
            (n.transit0, pending0) = _inFlight(st, true, s.coreWei0, agent.balance);
            (n.transit1, pending1) = _inFlight(st, false, s.coreWei1, IERC20(m.quoteToken).balanceOf(agent));
            s.locked = pending0 || pending1;
        }
        n.claims0 = st.claims0;
        n.claims1 = st.claims1;
        n.amount0 = n.pool0 + n.evm0 + n.core0 + n.transit0;
        n.amount1 = n.pool1 + n.evm1 + n.core1 + n.transit1;
        s.net0 = _subSat(n.amount0, n.claims0);
        s.net1 = _subSat(n.amount1, n.claims1);

        if (n.priceX18 != 0) {
            uint256 v0 = FeeMath.value0X18(s.net0, n.priceX18, m.decimals0);
            s.navX18 = v0 + FeeMath.value1X18(s.net1, m.decimals1);
            n.navQuote = FullMath.mulDiv(s.navX18, 10 ** uint256(m.decimals1), 1e18);
            n.skew = FeeMath.skewPips(v0, s.navX18, p.targetWeight);
        }
    }

    /// @notice NAV, reverting unless the guards of a NAV-priced action hold (design I6): reads OK,
    /// basis <= basisCap, spread <= spreadCap; with `checkGap`, |gap| <= gapTolerance whenever the
    /// pool price can change the position's composition; with `checkLock`, no transfer in flight.
    function guarded(VaultStore storage st, uint256 excludeNative, bool checkLock, bool checkGap)
        public
        view
        returns (Nav memory n, Market memory s)
    {
        (n, s) = nav(st, excludeNative);
        if (!s.readsOk) revert ReadsFailed();
        if (s.basisPips > st.params.basisCap) revert BasisTooWide();
        if (s.spreadPips > st.params.spreadCap) revert SpreadTooWide();
        if (checkGap && s.gapApplies) {
            if ((s.gapPips >= 0 ? uint256(s.gapPips) : uint256(-s.gapPips)) > st.gapTolerance) {
                revert GapTooWide();
            }
        }
        if (checkLock && s.locked) revert InTransit();
    }

    /// @notice The pool key the vault provides liquidity to.
    function poolKey(VaultStore storage st) internal view returns (PoolKey memory) {
        return PoolKey({
            currency0: Currency.wrap(address(0)),
            currency1: Currency.wrap(st.m.quoteToken),
            fee: LPFeeLibrary.DYNAMIC_FEE_FLAG,
            tickSpacing: st.m.tickSpacing,
            hooks: IHooks(st.hook)
        });
    }

    // ================================================================== redemption legs

    /// @notice Pays out the EVM legs of a redemption of `shares` (already burned) out of `supply`
    /// and records the HyperCore-leg claim for `owner`. With f = shares / supply, per token:
    ///  - out   = principal of f of the position (removed now) + f of free EVM idle (idle in excess
    ///            of outstanding claims) - f of any claims that neither EVM idle nor Core can cover;
    ///  - claim = f of the claimable Core balance net of claims EVM idle does not cover.
    /// The Core HYPE reserve is not claimable, and amounts still in flight are not counted, so a
    /// redemption never takes more than its share (audit H-1, L-3).
    function redeemLegs(VaultStore storage st, Nav memory n, uint256 shares, uint256 supply, address owner)
        public
        returns (uint256 out0, uint256 out1, uint256 claim0, uint256 claim1)
    {
        pullFromAgent(st);
        uint256 p0;
        uint256 p1;
        uint128 liq = uint128(FullMath.mulDiv(st.liquidity, shares, supply));
        if (liq != 0) {
            (p0, p1) = abi.decode(st.poolManager.unlock(abi.encode(OP_REMOVE, liq)), (uint256, uint256));
        }
        (out0, claim0) =
            _split(p0, address(this).balance - p0, st.claims0, _claimableCore0(st, n.core0), shares, supply);
        (out1, claim1) = _split(
            p1, IERC20(st.m.quoteToken).balanceOf(address(this)) - p1, st.claims1, n.core1, shares, supply
        );
        if (claim0 != 0 || claim1 != 0) {
            Claim storage c = st.claimOf[owner];
            c.amount0 += SafeCast.toUint128(claim0);
            c.amount1 += SafeCast.toUint128(claim1);
            st.claims0 += claim0;
            st.claims1 += claim1;
        }
    }

    // ================================================================== slow loop

    /// @notice Design 6.3. Per token: first bring Core funds back to cover claims that EVM idle
    /// cannot; otherwise move the Core float toward coreFloatTarget * NAV (split at the target
    /// weight) when outside +-SWEEP_BAND. Uses only idle EVM and free (non-held) Core balances, keeps
    /// the Core HYPE reserve, runs at most once per cooldown, and only pulls from an active Core
    /// account. Deposits and crystallize wait until HyperCore / HyperEVM show the transfers.
    function sweep(VaultStore storage st) public {
        uint256 last = st.lastSweepBlock;
        if (last != 0 && block.number < last + SWEEP_COOLDOWN_MULT * st.transitBlocks) {
            revert SweepCooldown();
        }
        pullFromAgent(st);
        (Nav memory n, Market memory s) = guarded(st, 0, true, false);

        Params memory p = st.params;
        MandateConfig memory m = st.m;
        (st.transit0, st.transit1, st.pull0, st.pull1) = (0, 0, 0, 0);
        (st.coreAtSweep0, st.coreAtSweep1) = (s.coreWei0, s.coreWei1);

        uint256 floatX18 = s.navX18 * p.coreFloatTarget / 1e6;
        uint256 target0 =
            FullMath.mulDiv(floatX18 * p.targetWeight / 1e6, 10 ** uint256(m.decimals0), n.priceX18);
        uint256 target1 =
            FullMath.mulDiv(floatX18 * (1e6 - p.targetWeight) / 1e6, 10 ** uint256(m.decimals1), 1e18);

        // HyperCore -> HyperEVM transfers need an active Core account. A non-HYPE transfer is paid in
        // HYPE on Core at the EVM base fee: pull the quote token only while free HYPE covers that
        // cost, and never pull the base below max(reserve, cost) (audit I-3 / I-5).
        bool active;
        {
            (bool okE, bool exists) = HyperCoreReader.coreUserExists(st.coreAgent);
            active = okE && exists;
        }
        uint256 hypeFree = _subSat(s.coreWei0, s.holdWei0);
        uint256 cost = _evmToWeiCeil(2 * TRANSFER_GAS * block.basefee, m.weiDecimalsBase, m.decimals0);
        uint256 keep = Math.max(st.coreHypeReserveWei, cost);

        bool moved = _sweepToken(
            st,
            true,
            [target0, address(this).balance, st.claims0, s.coreWei0, active ? _subSat(hypeFree, keep) : 0],
            n.priceX18
        );
        moved = _sweepToken(
            st,
            false,
            [
                target1,
                IERC20(m.quoteToken).balanceOf(address(this)),
                st.claims1,
                s.coreWei1,
                active && hypeFree >= cost ? _subSat(s.coreWei1, s.holdWei1) : 0
            ],
            n.priceX18
        ) || moved;
        if (!moved) revert NothingToSweep();
        st.transitUntil = uint64(block.number + st.transitBlocks);
        st.lastSweepBlock = uint64(block.number);
        syncHook(st, s);
    }

    // ================================================================== recentering

    /// @notice Removes the whole position, moves the then-empty pool to the reference price (free:
    /// the vault is the only LP, so no liquidity is crossed) and adds the maximum liquidity the free
    /// EVM balances allow in [P(1 - w), P(1 + w)] around it. Never trades against anyone. Reverts
    /// (keeping the old position) if the new position would be empty (audit M-3).
    function recenter(VaultStore storage st) public {
        (Nav memory n, Market memory s) = guarded(st, 0, false, false);
        if (st.liquidity != 0 && block.number < uint256(st.lastRecenterBlock) + st.recenterCooldownBlocks) {
            revert RecenterCooldown();
        }
        pullFromAgent(st);
        (int24 lower, int24 upper) = _rangeAround(s.sqrtRef, st.params.rangeHalfWidth, st.m.tickSpacing);
        // Reserve for claims: idle already covering claims stays idle, plus whatever neither idle nor
        // HyperCore can cover. If that leaves nothing to provide, fall back to reserving only what
        // HyperCore cannot cover, so the pool is never left empty while assets exist (audit M-3).
        uint256[4] memory r;
        {
            uint256 idle0 = address(this).balance;
            uint256 idle1 = IERC20(st.m.quoteToken).balanceOf(address(this));
            uint256 core0 = _claimableCore0(st, n.core0);
            (r[0], r[2]) = _reserve(st.claims0, idle0, core0);
            (r[1], r[3]) = _reserve(st.claims1, idle1, n.core1);
        }
        uint128 newLiquidity =
            abi.decode(st.poolManager.unlock(abi.encode(OP_RECENTER, lower, upper, s.sqrtRef, r)), (uint128));
        st.lastRecenterBlock = uint64(block.number);
        emit ICounterbookVault.Recentered(lower, upper, newLiquidity, s.sqrtRef);
        syncHook(st, s);
    }

    /// @notice Body of the vault's unlockCallback. OP_REMOVE removes liquidity for a redemption and
    /// returns the principal (fees stay in idle for every holder); OP_RECENTER moves the position.
    function onUnlock(VaultStore storage st, bytes memory data) public returns (bytes memory) {
        PoolKey memory key = poolKey(st);
        uint8 op = abi.decode(data, (uint8));

        if (op == OP_REMOVE) {
            (, uint128 liq) = abi.decode(data, (uint8, uint128));
            (BalanceDelta callerDelta, BalanceDelta fees) =
                _modify(st, key, st.tickLower, st.tickUpper, -int256(uint256(liq)));
            st.liquidity -= liq;
            _settle(st, key, callerDelta);
            return abi.encode(
                uint256(int256(callerDelta.amount0() - fees.amount0())),
                uint256(int256(callerDelta.amount1() - fees.amount1()))
            );
        }

        (, int24 lower, int24 upper, uint160 sqrtRef, uint256[4] memory r) =
            abi.decode(data, (uint8, int24, int24, uint160, uint256[4]));
        BalanceDelta total;
        if (st.liquidity != 0) {
            (total,) = _modify(st, key, st.tickLower, st.tickUpper, -int256(uint256(st.liquidity)));
        }
        // The pool now holds no liquidity: realigning it to the reference crosses none and costs
        // nothing, so a pool price moved for free cannot block the vault (audit M-3).
        (uint160 sqrtPool,,,) = st.poolManager.getSlot0(key.toId());
        if (sqrtPool != sqrtRef) {
            total = total
                + st.poolManager
                    .swap(
                        key,
                        SwapParams({
                            zeroForOne: sqrtPool > sqrtRef, amountSpecified: -1, sqrtPriceLimitX96: sqrtRef
                        }),
                        ""
                    );
        }
        uint256 have0 = address(this).balance + uint256(int256(total.amount0()));
        uint256 have1 = IERC20(st.m.quoteToken).balanceOf(address(this)) + uint256(int256(total.amount1()));
        uint128 newLiquidity =
            _liquidityFor(sqrtRef, lower, upper, _subSat(have0, r[0]), _subSat(have1, r[1]));
        if (newLiquidity == 0) {
            newLiquidity = _liquidityFor(sqrtRef, lower, upper, _subSat(have0, r[2]), _subSat(have1, r[3]));
        }
        if (newLiquidity == 0) revert NothingToRecenter();
        (BalanceDelta added,) = _modify(st, key, lower, upper, int256(uint256(newLiquidity)));
        _settle(st, key, total + added);
        st.tickLower = lower;
        st.tickUpper = upper;
        st.liquidity = newLiquidity;
        return abi.encode(newLiquidity);
    }

    // ================================================================== agent / hook

    /// @notice Moves EVM balances parked on the CoreAgent (Core -> EVM credits) back to the vault and
    /// marks an expected credit as landed once it has arrived.
    function pullFromAgent(VaultStore storage st) public {
        address agent = st.coreAgent;
        uint256 a0 = agent.balance;
        uint256 a1 = IERC20(st.m.quoteToken).balanceOf(agent);
        if (st.pull0 != 0 && a0 >= st.pull0) st.pull0 = 0;
        if (st.pull1 != 0 && a1 >= st.pull1) st.pull1 = 0;
        if (a0 != 0 || a1 != 0) ICoreAgent(agent).withdrawToVault(a0, a1);
    }

    /// @notice Pushes the inventory cache to the hook: net amounts outside the position principal
    /// (EVM idle on vault + agent, Core totals from `s`, transfers in flight, minus claims) and the
    /// position. Called at the end of every vault action that changes them.
    function syncHook(VaultStore storage st, Market memory s) public {
        MandateConfig memory m = st.m;
        address agent = st.coreAgent;
        uint256 agent1 = IERC20(m.quoteToken).balanceOf(agent);
        uint256 a0 = address(this).balance + agent.balance
            + Mandate.coreToEvm(s.coreWei0, m.weiDecimalsBase, m.decimals0);
        uint256 a1 = IERC20(m.quoteToken).balanceOf(address(this)) + agent1
            + Mandate.coreToEvm(s.coreWei1, m.weiDecimalsQuote, m.decimals1);
        if (block.number < st.transitUntil) {
            // only what is still in flight (audit L-1)
            (uint256 f0,) = _inFlight(st, true, s.coreWei0, agent.balance);
            (uint256 f1,) = _inFlight(st, false, s.coreWei1, agent1);
            a0 += f0;
            a1 += f1;
        }
        ICounterbookHook(st.hook)
            .syncInventory(
                _subSat(a0, st.claims0), _subSat(a1, st.claims1), st.tickLower, st.tickUpper, st.liquidity
            );
    }

    // ================================================================== internal

    /// @dev The last sweep's transfer of one token that is still in flight (EVM units), and whether
    /// it still locks deposits (audit L-1 / M-2). EVM -> Core counts until HyperCore's balance shows
    /// the credit. Core -> EVM counts only once HyperCore has debited it and until the CoreAgent
    /// holds it (before the debit it is still in the Core balance).
    function _inFlight(VaultStore storage st, bool base, uint256 coreNowWei, uint256 agentBal)
        private
        view
        returns (uint256 amount, bool pending)
    {
        uint8 weiDec = base ? st.m.weiDecimalsBase : st.m.weiDecimalsQuote;
        uint8 dec = base ? st.m.decimals0 : st.m.decimals1;
        uint256 coreAt = base ? st.coreAtSweep0 : st.coreAtSweep1;
        uint256 push = base ? st.transit0 : st.transit1;
        uint256 pull = base ? st.pull0 : st.pull1;
        if (push != 0) {
            amount = _subSat(push, Mandate.coreToEvm(_subSat(coreNowWei, coreAt), weiDec, dec));
            pending = amount != 0;
        } else if (pull != 0 && agentBal < pull) {
            pending = true;
            (, uint256 pullWei) = Mandate.evmToCoreFloor(pull, weiDec, dec);
            if (coreNowWei + pullWei <= coreAt) amount = pull;
        }
    }

    /// @dev Idle to keep for claims of one token: (preferred, minimal). Preferred keeps the idle
    /// already covering claims plus what HyperCore cannot cover; minimal only the latter.
    function _reserve(uint256 claimsTotal, uint256 idle, uint256 core)
        private
        pure
        returns (uint256 preferred, uint256 minimal)
    {
        uint256 covered = idle < claimsTotal ? idle : claimsTotal;
        minimal = _subSat(claimsTotal, core);
        preferred = covered + _subSat(claimsTotal - covered, core);
        if (preferred < minimal) preferred = minimal;
    }

    function _liquidityFor(uint160 sqrtP, int24 lower, int24 upper, uint256 a0, uint256 a1)
        private
        pure
        returns (uint128)
    {
        return LiquidityAmounts.getLiquidityForAmounts(
            sqrtP,
            TickMath.getSqrtPriceAtTick(lower),
            TickMath.getSqrtPriceAtTick(upper),
            a0 > 0 ? a0 - 1 : 0,
            a1 > 0 ? a1 - 1 : 0
        );
    }

    /// @dev Core base balance (EVM units) redemptions can claim: everything but the HYPE reserve.
    function _claimableCore0(VaultStore storage st, uint256 core0) private view returns (uint256) {
        return _subSat(core0, Mandate.coreToEvm(st.coreHypeReserveWei, st.m.weiDecimalsBase, st.m.decimals0));
    }

    /// @dev Position amounts at `sqrtPriceX96` plus fees accrued but not yet collected, and whether
    /// the pool price `sqrtPool` can make the position's real composition differ from this value
    /// (false if empty, or if both prices sit on the same side outside the range).
    function _positionAmounts(VaultStore storage st, PoolId id, uint160 sqrtPriceX96, uint160 sqrtPool)
        private
        view
        returns (uint256 a0, uint256 a1, bool gapApplies)
    {
        uint128 liq = st.liquidity;
        if (liq == 0 || sqrtPriceX96 == 0) return (0, 0, false);
        int24 lower = st.tickLower;
        int24 upper = st.tickUpper;
        uint160 sqrtA = TickMath.getSqrtPriceAtTick(lower);
        uint160 sqrtB = TickMath.getSqrtPriceAtTick(upper);
        gapApplies =
        !((sqrtPool <= sqrtA && sqrtPriceX96 <= sqrtA) || (sqrtPool >= sqrtB && sqrtPriceX96 >= sqrtB));
        if (sqrtPriceX96 <= sqrtA) {
            a0 = SqrtPriceMath.getAmount0Delta(sqrtA, sqrtB, liq, false);
        } else if (sqrtPriceX96 < sqrtB) {
            a0 = SqrtPriceMath.getAmount0Delta(sqrtPriceX96, sqrtB, liq, false);
            a1 = SqrtPriceMath.getAmount1Delta(sqrtA, sqrtPriceX96, liq, false);
        } else {
            a1 = SqrtPriceMath.getAmount1Delta(sqrtA, sqrtB, liq, false);
        }
        IPoolManager pm = st.poolManager;
        (, uint256 last0, uint256 last1) = pm.getPositionInfo(id, address(this), lower, upper, bytes32(0));
        (uint256 inside0, uint256 inside1) = pm.getFeeGrowthInside(id, lower, upper);
        unchecked {
            a0 += FullMath.mulDiv(inside0 - last0, liq, FixedPoint128.Q128);
            a1 += FullMath.mulDiv(inside1 - last1, liq, FixedPoint128.Q128);
        }
    }

    /// @dev One token of a redemption. `principal` is the redeemer's removed position principal;
    /// `idle` the EVM balance excluding it. Claims are covered by EVM idle first, then by Core; a
    /// shortfall beyond both is charged to the redeemer's principal and idle share (audit H-1).
    function _split(
        uint256 principal,
        uint256 idle,
        uint256 claimsTotal,
        uint256 core,
        uint256 shares,
        uint256 supply
    ) private pure returns (uint256 out, uint256 claimShare) {
        uint256 covered = idle < claimsTotal ? idle : claimsTotal;
        uint256 unreserved = claimsTotal - covered;
        out = principal + FullMath.mulDiv(idle - covered, shares, supply);
        if (core >= unreserved) {
            claimShare = FullMath.mulDiv(core - unreserved, shares, supply);
        } else {
            out = _subSat(out, Math.mulDiv(unreserved - core, shares, supply, Math.Rounding.Ceil));
        }
    }

    /// @dev One token of the slow loop. v = [target, idle, claimsTotal, coreWei, pullableWei].
    /// Returns true if a transfer was sent.
    function _sweepToken(VaultStore storage st, bool base, uint256[5] memory v, uint256 priceX18)
        private
        returns (bool)
    {
        uint8 weiDec = base ? st.m.weiDecimalsBase : st.m.weiDecimalsQuote;
        uint8 dec = base ? st.m.decimals0 : st.m.decimals1;
        uint256 core = Mandate.coreToEvm(v[3], weiDec, dec);
        uint256 covered = v[1] < v[2] ? v[1] : v[2];

        uint256 pullEvm;
        uint256 push;
        if (v[2] > covered) {
            // claims shortfall: pull it, but never less than MIN_PULL_X18 of value
            uint256 minPull = base
                ? FullMath.mulDiv(MIN_PULL_X18, 10 ** uint256(dec), priceX18)
                : MIN_PULL_X18 / 10 ** (18 - uint256(dec));
            pullEvm = Math.max(v[2] - covered, minPull);
        } else if (core * 1e6 < v[0] * (1e6 - SWEEP_BAND)) {
            push = Math.min(v[0] - core, v[1] - covered);
        } else if (core * 1e6 > v[0] * (1e6 + SWEEP_BAND)) {
            pullEvm = core - v[0];
        }

        address token = base ? address(0) : st.m.quoteToken;
        address agent = st.coreAgent;
        if (pullEvm != 0) {
            uint256 pullWei =
                Mandate.coreWeiFloor(Math.min(_evmToWeiCeil(pullEvm, weiDec, dec), v[4]), weiDec, dec);
            if (pullWei == 0) return false;
            uint256 expected = Mandate.coreToEvm(pullWei, weiDec, dec);
            if (base) st.pull0 = expected;
            else st.pull1 = expected;
            ICoreAgent(agent).sendToEvm(base, uint64(pullWei));
            emit ICounterbookVault.Swept(token, expected, false);
            return true;
        }
        if (push != 0) {
            (uint256 used, uint256 weiAmount) = Mandate.evmToCoreFloor(push, weiDec, dec);
            if (weiAmount == 0) return false;
            if (base) {
                st.transit0 = used;
                ICoreAgent(agent).bridgeBaseToCore{value: used}();
            } else {
                st.transit1 = used;
                IERC20(token).safeTransfer(agent, used);
                ICoreAgent(agent).bridgeQuoteToCore(used);
            }
            emit ICounterbookVault.Swept(token, used, true);
            return true;
        }
        return false;
    }

    function _modify(
        VaultStore storage st,
        PoolKey memory key,
        int24 lower,
        int24 upper,
        int256 liquidityDelta
    ) private returns (BalanceDelta callerDelta, BalanceDelta fees) {
        (callerDelta, fees) = st.poolManager
            .modifyLiquidity(
                key,
                ModifyLiquidityParams({
                    tickLower: lower, tickUpper: upper, liquidityDelta: liquidityDelta, salt: bytes32(0)
                }),
                ""
            );
    }

    function _settle(VaultStore storage st, PoolKey memory key, BalanceDelta delta) private {
        _settleCurrency(st.poolManager, key.currency0, delta.amount0());
        _settleCurrency(st.poolManager, key.currency1, delta.amount1());
    }

    function _settleCurrency(IPoolManager pm, Currency currency, int128 amount) private {
        if (amount > 0) {
            pm.take(currency, address(this), uint256(int256(amount)));
        } else if (amount < 0) {
            uint256 owed = uint256(-int256(amount));
            if (currency.isAddressZero()) {
                pm.settle{value: owed}();
            } else {
                pm.sync(currency);
                IERC20(Currency.unwrap(currency)).safeTransfer(address(pm), owed);
                pm.settle();
            }
        }
    }

    /// @dev Tick range [P(1 - w), P(1 + w)] around `sqrtRef`, widened outward to tick spacing.
    function _rangeAround(uint160 sqrtRef, uint32 w, int24 spacing)
        private
        pure
        returns (int24 lower, int24 upper)
    {
        uint256 lo = FullMath.mulDiv(sqrtRef, Math.sqrt((1e6 - uint256(w)) * 1e30), 1e18);
        uint256 hi = FullMath.mulDiv(sqrtRef, Math.sqrt((1e6 + uint256(w)) * 1e30), 1e18);
        if (lo < TickMath.MIN_SQRT_PRICE) lo = TickMath.MIN_SQRT_PRICE;
        if (hi >= TickMath.MAX_SQRT_PRICE) hi = TickMath.MAX_SQRT_PRICE - 1;
        int24 tLo = TickMath.getTickAtSqrtPrice(uint160(lo));
        int24 tHi = TickMath.getTickAtSqrtPrice(uint160(hi));
        lower = tLo / spacing * spacing;
        if (tLo < 0 && tLo % spacing != 0) lower -= spacing;
        upper = tHi / spacing * spacing;
        if (tHi > 0 && tHi % spacing != 0) upper += spacing;
        int24 minT = TickMath.minUsableTick(spacing);
        int24 maxT = TickMath.maxUsableTick(spacing);
        if (lower < minT) lower = minT;
        if (upper > maxT) upper = maxT;
        if (upper <= lower) upper = lower + spacing;
    }

    function _evmToWeiCeil(uint256 evmAmount, uint8 weiDec, uint8 dec) private pure returns (uint256) {
        if (dec >= weiDec) {
            uint256 unit = 10 ** uint256(dec - weiDec);
            return (evmAmount + unit - 1) / unit;
        }
        return evmAmount * (10 ** uint256(weiDec - dec));
    }

    function _subSat(uint256 a, uint256 b) private pure returns (uint256) {
        return a > b ? a - b : 0;
    }
}
