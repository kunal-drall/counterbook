// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @title DevnetCoreWriter
/// @notice Local-devnet stand-in for HyperEVM's CoreWriter system contract, installed at
/// 0x3333333333333333333333333333333333333333 with anvil_setCode. Same entry point and event as the
/// system contract (`sendRawAction(bytes)`, `RawAction(address indexed user, bytes data)`, as in
/// hyper-evm-lib's CoreWriterSim). The log is the record: tools/local-devnet/hypercore.mjs reads
/// RawAction logs and applies them on the simulated HyperCore a few blocks later.
/// @dev Not contracts/test/utils/Mocks.sol's MockCoreWriter: that one records actions in storage and
/// pauses forge gas metering through the cheatcode address, which doesn't exist on anvil, and its
/// storage writes (~240k gas per order) would exceed the hook's AGENT_GAS stipend. Here the call
/// spends a fixed ~25k gas before the log, the cost the Hyperliquid docs give for the system contract.
contract DevnetCoreWriter {
    event RawAction(address indexed user, bytes data);

    uint256 internal constant BURN_GAS = 25_000;

    function sendRawAction(bytes calldata data) external {
        uint256 start = gasleft();
        while (start - gasleft() < BURN_GAS) {}
        emit RawAction(msg.sender, data);
    }
}
