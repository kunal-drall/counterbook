// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Fixture} from "./utils/Fixture.sol";

/// @notice Every deployed contract fits EIP-170 (24,576 bytes), including the linked VaultLib.
contract SizesTest is Fixture {
    uint256 internal constant LIMIT = 24_576;

    function test_codeSizes() public view {
        assertLt(address(hook).code.length, LIMIT, "hook");
        assertLt(address(vault).code.length, LIMIT, "vault");
        assertLt(address(agent).code.length, LIMIT, "agent");
        assertLt(vm.getDeployedCode("VaultLib.sol:VaultLib").length, LIMIT, "VaultLib");
    }
}
