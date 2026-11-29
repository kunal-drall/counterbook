// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Fixture} from "./utils/Fixture.sol";
import {V4Quoter} from "@uniswap/v4-periphery/src/lens/V4Quoter.sol";
import {IV4Quoter} from "@uniswap/v4-periphery/src/interfaces/IV4Quoter.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";

/// @notice Routers and aggregators quote Uniswap v4 pools through Uniswap's V4Quoter. These tests show the
/// quoter returns exactly what the swap then delivers, with the hook's dynamic fee applied, in both
/// directions and after the vault is skewed (when the inventory term changes the fee).
contract QuoterTest is Fixture {
    V4Quoter internal quoter;

    function setUp() public override {
        super.setUp();
        quoter = new V4Quoter(IPoolManager(address(manager)));
        _seed();
    }

    function _quoteThenSwap(bool zeroForOne, uint128 amountIn) internal {
        (uint256 quoted,) = quoter.quoteExactInputSingle(
            IV4Quoter.QuoteExactSingleParams({
                poolKey: key, zeroForOne: zeroForOne, exactAmount: amountIn, hookData: ""
            })
        );
        BalanceDelta delta = _swap(zeroForOne, amountIn);
        int128 out = zeroForOne ? delta.amount1() : delta.amount0();
        assertGt(quoted, 0, "non-zero quote");
        assertEq(quoted, uint256(uint128(out)), "quote equals executed output");
    }

    function test_quoterMatchesSwap_sellBase() public {
        _quoteThenSwap(true, 1 ether);
    }

    function test_quoterMatchesSwap_buyBase() public {
        _quoteThenSwap(false, 50_000_000); // 50 USDC
    }

    function test_quoterMatchesSwap_afterSkew() public {
        _swap(true, 20 ether);
        _quoteThenSwap(true, 2 ether);
        _quoteThenSwap(false, 100_000_000); // 100 USDC
    }
}
