// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Curator contract that acts only on a hash-based (post-quantum) one-time signature
/// verified on-chain. See docs/spec/hashsig.md for the byte-exact scheme.
/// Implementations may add functions; do not rename or remove these without updating packages/sdk.
interface IPostQuantumCurator {
    /// @notice A signed call was made. `epoch` is the key epoch the signature was verified under
    /// (the epoch before the call, even when the call is `rotateKeys`).
    event Executed(
        uint64 indexed epoch, uint32 indexed leaf, address indexed target, bytes4 selector, bytes32 digest
    );
    /// @notice The key set was rotated; `epoch` is the new epoch.
    event KeysRotated(uint64 indexed epoch, bytes32 root, bytes32 seed);

    /// @notice Verifies a one-time signature by key `leaf` of the current epoch over
    /// `executeDigest(target, data, leaf)`, marks the leaf used, then calls `target` with `data` and
    /// zero value. Any revert from `target` is bubbled up verbatim (and the leaf stays unused).
    /// If `operator` is non-zero, only `operator` may submit.
    function execute(
        address target,
        bytes calldata data,
        uint32 leaf,
        bytes32[67] calldata sig,
        bytes32[] calldata proof
    ) external returns (bytes memory result);

    /// @notice Replaces the key set and starts a new epoch. Callable only by this contract itself,
    /// i.e. through `execute` with a valid signature from the current key set.
    function rotateKeys(bytes32 newRoot, bytes32 newSeed) external;

    /// @notice Merkle root of the current epoch's 2^height one-time public keys.
    function root() external view returns (bytes32);
    /// @notice Public seed of the current key set (domain-separates every hash).
    function seed() external view returns (bytes32);
    /// @notice Merkle tree height, 1..20 (immutable).
    function height() external view returns (uint8);
    /// @notice Address that must submit `execute`, or address(0) if anyone may relay.
    function operator() external view returns (address);
    /// @notice Current key epoch; starts at 0 and increments on every `rotateKeys`.
    function epoch() external view returns (uint64);
    /// @notice One-time keys used in the current epoch. Signers should use it as the next leaf.
    function usedCount() external view returns (uint32);
    /// @notice One-time keys per epoch: 2^height.
    function capacity() external view returns (uint32);
    /// @notice True if `leaf` has been used in the current epoch.
    function isUsed(uint32 leaf) external view returns (bool);
    /// @notice The digest a signature by `leaf` must cover for this call, on this chain, contract
    /// and epoch.
    function executeDigest(address target, bytes calldata data, uint32 leaf) external view returns (bytes32);
}
