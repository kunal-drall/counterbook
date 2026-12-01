// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {HyperCoreReader} from "../../src/libraries/HyperCoreReader.sol";

/// @notice Returns whatever bytes were stored for it; stands in for a precompile at its address.
contract RawReturner {
    bytes private data;

    function set(bytes calldata d) external {
        data = d;
    }

    fallback(bytes calldata) external returns (bytes memory) {
        return data;
    }
}

contract ReaderHarness {
    function bbo(uint32 asset) external view returns (bool ok, uint64 bid, uint64 ask) {
        return HyperCoreReader.bbo(asset);
    }

    function oraclePx(uint32 perpIndex) external view returns (bool ok, uint64 px) {
        return HyperCoreReader.oraclePx(perpIndex);
    }

    function spotPx(uint32 spotIndex) external view returns (bool ok, uint64 px) {
        return HyperCoreReader.spotPx(spotIndex);
    }
}

/// @notice Read-only check against the REAL HyperEVM mainnet precompiles. Forge cannot execute HyperCore
/// precompiles, so the raw return bytes are fetched with `eth_call` over RPC and replayed at the precompile
/// address; the test then asserts that HyperCoreReader decodes exactly what the chain returned and that the
/// live HYPE/USDC values are sane for the fee function (same price scales as FeeMath).
/// Opt in (network access): `HYPERCORE_LIVE=true forge test --match-path test/fork/HyperCoreLive.t.sol -vv`
contract HyperCoreLiveTest is Test {
    uint32 internal constant SPOT_ASSET = 10_107; // HYPE/USDC @107
    uint32 internal constant SPOT_INDEX = 107;
    uint32 internal constant PERP_INDEX = 159; // HYPE perp
    uint8 internal constant SZ_DECIMALS = 2; // HYPE spot and perp

    ReaderHarness internal harness;

    function setUp() public {
        if (!vm.envOr("HYPERCORE_LIVE", false)) vm.skip(true);
        harness = new ReaderHarness();
    }

    /// @dev eth_call the real precompile and install the returned bytes at its address locally.
    function _mirror(address precompile, bytes memory input) internal returns (bytes memory raw) {
        string memory params = string.concat(
            '[{"to":"', vm.toString(precompile), '","data":"', vm.toString(input), '"},"latest"]'
        );
        raw = vm.rpc("hyperevm", "eth_call", params);
        RawReturner r = new RawReturner();
        vm.etch(precompile, address(r).code);
        RawReturner(payable(precompile)).set(raw);
    }

    function test_live_bboDecodesExactlyAndIsSane() public {
        bytes memory raw = _mirror(HyperCoreReader.BBO, abi.encode(SPOT_ASSET));
        (uint64 wantBid, uint64 wantAsk) = abi.decode(raw, (uint64, uint64));
        (bool ok, uint64 bid, uint64 ask) = harness.bbo(SPOT_ASSET);
        emit log_named_uint("live bid (1e6 = 1 USDC)", bid);
        emit log_named_uint("live ask (1e6 = 1 USDC)", ask);
        assertTrue(ok, "reader accepts the live response");
        assertEq(bid, wantBid, "bid decoded exactly");
        assertEq(ask, wantAsk, "ask decoded exactly");
        assertGt(bid, 0);
        assertGe(ask, bid, "book not crossed");
        assertLt(uint256(ask - bid) * 1e6 / bid, 10_000, "spread under 100 bp");
    }

    function test_live_oracleAndSpotAgreeWithBook() public {
        _mirror(HyperCoreReader.BBO, abi.encode(SPOT_ASSET));
        _mirror(HyperCoreReader.ORACLE_PX, abi.encode(PERP_INDEX));
        _mirror(HyperCoreReader.SPOT_PX, abi.encode(SPOT_INDEX));

        (bool okB, uint64 bid, uint64 ask) = harness.bbo(SPOT_ASSET);
        (bool okO, uint64 oracle) = harness.oraclePx(PERP_INDEX);
        (bool okS, uint64 spot) = harness.spotPx(SPOT_INDEX);
        assertTrue(okB && okO && okS, "all live reads accepted");

        uint256 mid = (uint256(bid) + uint256(ask)) / 2;
        uint256 refX18 = mid * 1e18 / 10 ** (8 - SZ_DECIMALS); // spot scale
        uint256 oracleX18 = uint256(oracle) * 1e18 / 10 ** (6 - SZ_DECIMALS); // perp scale
        uint256 spotX18 = uint256(spot) * 1e18 / 10 ** (8 - SZ_DECIMALS);
        uint256 basisPips = (refX18 > oracleX18 ? refX18 - oracleX18 : oracleX18 - refX18) * 1e6 / refX18;
        emit log_named_decimal_uint("book mid (USDC)", refX18, 18);
        emit log_named_decimal_uint("perp oracle (USDC)", oracleX18, 18);
        emit log_named_uint("basis (pips)", basisPips);
        assertLt(basisPips, 20_000, "spot mid within 2% of the perp oracle");
        assertLt(
            (spotX18 > refX18 ? spotX18 - refX18 : refX18 - spotX18) * 1e6 / refX18,
            10_000,
            "spot px within 1% of mid"
        );
    }
}
