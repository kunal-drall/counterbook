// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Vm} from "forge-std/Vm.sol";
import {
    BboMock,
    PxMock,
    SpotBalanceMock,
    UserExistsMock,
    MockCoreWriter,
    HypeSystemMock,
    MockCoreDepositWallet,
    MockUSDC
} from "./Mocks.sol";

/// @notice Test-only HyperCore exchange simulator on top of the etched precompile mocks.
/// Models what CoreSimulatorLib does not: CoreWriter actions and EVM -> Core bridge credits take
/// effect `delayBlocks` later; an ALO order that would cross on arrival is rejected silently; a
/// resting order holds funds (`hold`) until filled or cancelled. Fills happen only when the test
/// asks (`fill`), at the order's limit price. IOC orders fill fully at the touch if marketable.
contract HyperCoreSim {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    address internal constant BBO_ADDR = 0x000000000000000000000000000000000000080e;
    address internal constant ORACLE_ADDR = 0x0000000000000000000000000000000000000807;
    address internal constant SPOTPX_ADDR = 0x0000000000000000000000000000000000000808;
    address internal constant BAL_ADDR = 0x0000000000000000000000000000000000000801;
    address internal constant EXISTS_ADDR = 0x0000000000000000000000000000000000000810;
    address internal constant CW_ADDR = 0x3333333333333333333333333333333333333333;
    address internal constant HYPE_SYS_ADDR = 0x2222222222222222222222222222222222222222;

    BboMock public constant bbo = BboMock(BBO_ADDR);
    PxMock public constant oracle = PxMock(ORACLE_ADDR);
    PxMock public constant spotPx = PxMock(SPOTPX_ADDR);
    SpotBalanceMock public constant balances = SpotBalanceMock(BAL_ADDR);
    UserExistsMock public constant exists = UserExistsMock(EXISTS_ADDR);
    MockCoreWriter public constant coreWriter = MockCoreWriter(CW_ADDR);
    HypeSystemMock public constant hypeSystem = HypeSystemMock(payable(HYPE_SYS_ADDR));

    MockUSDC public immutable usdc;
    MockCoreDepositWallet public immutable cdw;
    uint32 public immutable spotAsset;
    uint32 public immutable perpIndex;
    uint32 public immutable spotIndex;
    uint64 public immutable tokenBase;
    uint64 public immutable tokenQuote;
    uint8 public immutable szDec;

    uint256 public delayBlocks = 2;
    /// @notice When true, cancels are dropped (a cancel that never lands on HyperCore).
    bool public dropCancels;
    uint256 public droppedCancels;

    uint8 internal constant K_ACTION = 1;
    uint8 internal constant K_BRIDGE_BASE = 2;
    uint8 internal constant K_BRIDGE_QUOTE = 3;

    struct Pending {
        uint8 kind;
        address user;
        uint256 amount;
        uint64 executeAt;
        bytes data;
    }

    struct Order {
        address user;
        uint128 cloid;
        bool isBuy;
        uint64 px;
        uint64 sz;
        bool live;
    }

    Pending[] internal _queue;
    uint256 internal _qHead;
    uint256 internal _cwCursor;
    uint256 internal _hypeCursor;
    uint256 internal _cdwCursor;
    Order[] public orders;

    uint256 public rejectedAlo;
    uint256 public restedOrders;
    uint256 public iocFills;
    uint256 public cancels;
    uint256 public sendAssets;
    uint256 public failedSends;
    /// @notice Simulated HYPE (Core wei) charged for a non-HYPE HyperCore -> HyperEVM transfer.
    uint64 public transferGasWei = 20_000;

    constructor(
        MockUSDC usdc_,
        MockCoreDepositWallet cdw_,
        uint32 spotIndex_,
        uint32 perpIndex_,
        uint64 tokenBase_,
        uint64 tokenQuote_,
        uint8 szDec_
    ) {
        usdc = usdc_;
        cdw = cdw_;
        spotIndex = spotIndex_;
        spotAsset = 10_000 + spotIndex_;
        perpIndex = perpIndex_;
        tokenBase = tokenBase_;
        tokenQuote = tokenQuote_;
        szDec = szDec_;
    }

    /// @notice Etches every mock at its fixed address. Call once from setUp.
    function install() external {
        vm.etch(BBO_ADDR, type(BboMock).runtimeCode);
        vm.etch(ORACLE_ADDR, type(PxMock).runtimeCode);
        vm.etch(SPOTPX_ADDR, type(PxMock).runtimeCode);
        vm.etch(BAL_ADDR, type(SpotBalanceMock).runtimeCode);
        vm.etch(EXISTS_ADDR, type(UserExistsMock).runtimeCode);
        vm.etch(CW_ADDR, type(MockCoreWriter).runtimeCode);
        vm.etch(HYPE_SYS_ADDR, type(HypeSystemMock).runtimeCode);
    }

    // ------------------------------------------------------------------ market setters

    function setDelay(uint256 blocks_) external {
        delayBlocks = blocks_;
    }

    function setDropCancels(bool d) external {
        dropCancels = d;
    }

    function setMarket(uint64 bid, uint64 ask, uint64 oraclePx) external {
        bbo.setBbo(spotAsset, bid, ask);
        oracle.setPx(perpIndex, oraclePx);
        spotPx.setPx(spotIndex, uint64((uint256(bid) + uint256(ask)) / 2));
    }

    function setCoreBalance(address user, uint64 token, uint64 total, uint64 hold) external {
        balances.setBalance(user, token, total, hold);
    }

    function setExists(address user, bool e) external {
        exists.setExists(user, e);
    }

    // ------------------------------------------------------------------ views

    function coreBalance(address user, uint64 token) public view returns (uint64 total, uint64 hold) {
        (total, hold,) = balances.bal(user, token);
    }

    function ordersLength() external view returns (uint256) {
        return orders.length;
    }

    function pendingCount() external view returns (uint256) {
        return _queue.length - _qHead;
    }

    /// @notice Index of the live order with `cloid`, or type(uint256).max.
    function findOrder(uint128 cloid) public view returns (uint256) {
        for (uint256 i = 0; i < orders.length; i++) {
            if (orders[i].cloid == cloid && orders[i].live) return i;
        }
        return type(uint256).max;
    }

    // ------------------------------------------------------------------ processing

    /// @notice Queues every new CoreWriter action and bridge credit with executeAt = origin block + delay.
    function sync() public {
        uint256 n = coreWriter.count();
        for (; _cwCursor < n; _cwCursor++) {
            (address sender, uint64 blk, bytes memory data) = coreWriter.actionAt(_cwCursor);
            _queue.push(Pending(K_ACTION, sender, 0, uint64(blk + delayBlocks), data));
        }
        n = hypeSystem.count();
        for (; _hypeCursor < n; _hypeCursor++) {
            (address from, uint256 amount, uint64 blk) = hypeSystem.creditAt(_hypeCursor);
            _queue.push(Pending(K_BRIDGE_BASE, from, amount, uint64(blk + delayBlocks), ""));
        }
        n = cdw.count();
        for (; _cdwCursor < n; _cdwCursor++) {
            (address from, uint256 amount,, uint64 blk) = cdw.depositAt(_cdwCursor);
            _queue.push(Pending(K_BRIDGE_QUOTE, from, amount, uint64(blk + delayBlocks), ""));
        }
    }

    /// @notice Applies every queued item whose executeAt <= block.number, in order.
    function process() external {
        sync();
        while (_qHead < _queue.length && _queue[_qHead].executeAt <= block.number) {
            Pending memory p = _queue[_qHead];
            _qHead++;
            if (p.kind == K_BRIDGE_BASE) {
                _credit(p.user, tokenBase, p.amount / 1e10);
            } else if (p.kind == K_BRIDGE_QUOTE) {
                _credit(p.user, tokenQuote, p.amount * 100);
            } else {
                _apply(p.user, p.data);
            }
        }
    }

    /// @notice Fills `sz` (1e8 units) of the live order at index `i` at its limit price.
    function fill(uint256 i, uint64 sz) public {
        Order storage o = orders[i];
        require(o.live, "sim: not live");
        if (sz > o.sz) sz = o.sz;
        _settleFill(o.user, o.isBuy, o.px, sz, true);
        o.sz -= sz;
        if (o.sz == 0) o.live = false;
    }

    /// @notice Fully fills the live order with `cloid`.
    function fillCloid(uint128 cloid) external {
        uint256 i = findOrder(cloid);
        require(i != type(uint256).max, "sim: unknown cloid");
        fill(i, orders[i].sz);
    }

    // ------------------------------------------------------------------ internal

    function _apply(address user, bytes memory raw) internal {
        require(raw.length >= 4 && raw[0] == 0x01, "sim: bad version");
        uint24 id = uint24(uint8(raw[1])) << 16 | uint24(uint8(raw[2])) << 8 | uint24(uint8(raw[3]));
        bytes memory payload = new bytes(raw.length - 4);
        for (uint256 j = 0; j < payload.length; j++) {
            payload[j] = raw[j + 4];
        }
        if (id == 1) {
            (uint32 asset, bool isBuy, uint64 px, uint64 sz,, uint8 tif, uint128 cloid) =
                abi.decode(payload, (uint32, bool, uint64, uint64, bool, uint8, uint128));
            if (asset != spotAsset) return;
            _limit(user, isBuy, px, sz, tif, cloid);
        } else if (id == 11) {
            (, uint128 cloid) = abi.decode(payload, (uint32, uint128));
            if (dropCancels) {
                droppedCancels++;
                return;
            }
            for (uint256 i = 0; i < orders.length; i++) {
                Order storage o = orders[i];
                if (o.live && o.user == user && o.cloid == cloid) {
                    _release(user, o.isBuy, o.px, o.sz);
                    o.live = false;
                    cancels++;
                }
            }
        } else if (id == 13) {
            (,,,, uint64 token, uint64 weiAmount) =
                abi.decode(payload, (address, address, uint32, uint32, uint64, uint64));
            (uint64 total, uint64 hold) = coreBalance(user, token);
            if (total - hold < weiAmount) return; // insufficient: HyperCore rejects
            if (token != tokenBase) {
                // A non-HYPE HyperCore -> HyperEVM transfer is paid in HYPE on Core; without it the
                // action fails and nothing moves.
                (uint64 hb, uint64 hh) = coreBalance(user, tokenBase);
                if (hb - hh < transferGasWei) {
                    failedSends++;
                    return;
                }
                balances.setBalance(user, tokenBase, hb - transferGasWei, hh);
            }
            (total, hold) = coreBalance(user, token);
            balances.setBalance(user, token, total - weiAmount, hold);
            sendAssets++;
            if (token == tokenBase) {
                vm.deal(user, user.balance + uint256(weiAmount) * 1e10);
            } else {
                usdc.mint(user, uint256(weiAmount) / 100);
            }
        }
    }

    function _limit(address user, bool isBuy, uint64 px, uint64 sz, uint8 tif, uint128 cloid) internal {
        uint256 scale = 10 ** uint256(szDec);
        uint256 bid8 = uint256(bbo.bidOf(spotAsset)) * scale;
        uint256 ask8 = uint256(bbo.askOf(spotAsset)) * scale;
        bool crosses = isBuy ? px >= ask8 : px <= bid8;
        if (tif == 1) {
            if (crosses) {
                rejectedAlo++; // silent rejection: nothing changes on Core
                return;
            }
            uint256 lock = _lockAmount(isBuy, px, sz);
            uint64 token = isBuy ? tokenQuote : tokenBase;
            (uint64 total, uint64 hold) = coreBalance(user, token);
            if (total - hold < lock) {
                rejectedAlo++;
                return;
            }
            balances.setBalance(user, token, total, uint64(hold + lock));
            orders.push(Order(user, cloid, isBuy, px, sz, true));
            restedOrders++;
        } else if (tif == 3) {
            if (!crosses) return;
            uint64 fillPx = uint64(isBuy ? ask8 : bid8);
            (uint64 total, uint64 hold) = coreBalance(user, isBuy ? tokenQuote : tokenBase);
            if (total - hold < _lockAmount(isBuy, fillPx, sz)) return; // not enough free balance: rejected
            _settleFill(user, isBuy, fillPx, sz, false);
            iocFills++;
        }
    }

    function _lockAmount(bool isBuy, uint64 px, uint64 sz) internal pure returns (uint256) {
        // weiDecimals 8 on both sides: base wei = sz; quote wei = sz * px / 1e8.
        return isBuy ? uint256(sz) * uint256(px) / 1e8 : uint256(sz);
    }

    function _release(address user, bool isBuy, uint64 px, uint64 sz) internal {
        uint64 token = isBuy ? tokenQuote : tokenBase;
        (uint64 total, uint64 hold) = coreBalance(user, token);
        uint256 lock = _lockAmount(isBuy, px, sz);
        balances.setBalance(user, token, total, uint64(hold > lock ? hold - lock : 0));
    }

    function _settleFill(address user, bool isBuy, uint64 px, uint64 sz, bool fromHold) internal {
        uint256 quoteWei = uint256(sz) * uint256(px) / 1e8;
        (uint64 tb, uint64 hb) = coreBalance(user, tokenBase);
        (uint64 tq, uint64 hq) = coreBalance(user, tokenQuote);
        if (isBuy) {
            balances.setBalance(
                user, tokenQuote, uint64(tq - quoteWei), fromHold ? uint64(hq - quoteWei) : hq
            );
            balances.setBalance(user, tokenBase, tb + sz, hb);
        } else {
            balances.setBalance(user, tokenBase, tb - sz, fromHold ? hb - sz : hb);
            balances.setBalance(user, tokenQuote, uint64(tq + quoteWei), hq);
        }
    }

    function _credit(address user, uint64 token, uint256 weiAmount) internal {
        (uint64 total, uint64 hold) = coreBalance(user, token);
        balances.setBalance(user, token, uint64(total + weiAmount), hold);
    }
}
