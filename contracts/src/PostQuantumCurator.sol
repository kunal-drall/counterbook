// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {HashSig} from "./libraries/HashSig.sol";
import {IPostQuantumCurator} from "./interfaces/IPostQuantumCurator.sol";

/// @title PostQuantumCurator
/// @notice Holds the Counterbook vault's curator role and acts only on a hash-based one-time
/// signature (WOTS+ under a Merkle tree, keccak-256 only) verified on-chain. Its security rests on
/// keccak-256 alone: no elliptic-curve or lattice assumption. The vault is unchanged: its
/// `curator` is simply this contract's address. docs/spec/hashsig.md is the byte-exact reference.
///  - Each epoch has 2^height one-time keys (leaves). Each leaf signs at most one call; the
///    contract refuses a leaf a second time, and the leaf is marked used before the external call.
///  - The signed digest binds chain id, this contract, the epoch, the leaf and the exact call.
///  - `operator == address(0)`: anyone may relay a signed call. Otherwise (hybrid mode) the
///    transaction must also come from `operator`, so an attacker needs both keys.
///  - `rotateKeys` is reachable only through `execute`, i.e. with a signature from the current set.
/// @dev Stateful scheme: the signer must never sign two digests with the same leaf, even off-chain.
contract PostQuantumCurator is IPostQuantumCurator {
    /// @notice Largest supported tree height (2^20 one-time keys per epoch).
    uint8 public constant MAX_HEIGHT = 20;

    /// @inheritdoc IPostQuantumCurator
    uint8 public immutable override height;
    /// @inheritdoc IPostQuantumCurator
    address public immutable override operator;

    /// @inheritdoc IPostQuantumCurator
    bytes32 public override root;
    /// @inheritdoc IPostQuantumCurator
    bytes32 public override seed;
    /// @inheritdoc IPostQuantumCurator
    uint64 public override epoch;
    /// @inheritdoc IPostQuantumCurator
    uint32 public override usedCount;

    /// @dev epoch => word (leaf >> 8) => bitmap of used leaves (bit leaf & 0xff).
    mapping(uint64 => mapping(uint256 => uint256)) internal _used;

    error InvalidHeight();
    error ZeroRoot();
    error NotOperator();
    error NotSelf();
    error LeafOutOfRange();
    error InvalidProofLength();
    error LeafAlreadyUsed();
    error ZeroTarget();
    error InvalidSignature();

    /// @param root_ Merkle root of the first epoch's one-time public keys.
    /// @param seed_ Public seed of that key set (keccak256(0x05 || master)).
    /// @param height_ Tree height, 1..20.
    /// @param operator_ Required submitter (hybrid mode), or address(0) to let anyone relay.
    constructor(bytes32 root_, bytes32 seed_, uint8 height_, address operator_) {
        if (height_ == 0 || height_ > MAX_HEIGHT) revert InvalidHeight();
        if (root_ == bytes32(0)) revert ZeroRoot();
        root = root_;
        seed = seed_;
        height = height_;
        operator = operator_;
    }

    /// @inheritdoc IPostQuantumCurator
    function execute(
        address target,
        bytes calldata data,
        uint32 leaf,
        bytes32[67] calldata sig,
        bytes32[] calldata proof
    ) external override returns (bytes memory result) {
        // 1. operator (hybrid mode)
        if (operator != address(0) && msg.sender != operator) revert NotOperator();

        // 2. leaf range, proof length, leaf unused this epoch, target
        uint8 h = height;
        if (uint256(leaf) >= (uint256(1) << h)) revert LeafOutOfRange();
        if (proof.length != h) revert InvalidProofLength();
        uint64 e = epoch;
        uint256 word = uint256(leaf) >> 8;
        uint256 bit = uint256(1) << (uint256(leaf) & 0xff);
        uint256 bits = _used[e][word];
        if (bits & bit != 0) revert LeafAlreadyUsed();
        if (target == address(0)) revert ZeroTarget();

        // 3. digest and signature
        bytes32 digest = HashSig.executeDigest(block.chainid, address(this), e, leaf, target, keccak256(data));
        if (HashSig.computeRoot(seed, leaf, digest, sig, proof) != root) revert InvalidSignature();

        // 4. consume the leaf before the external call
        _used[e][word] = bits | bit;
        unchecked {
            ++usedCount; // at most 2^20 per epoch
        }

        // 5. call, bubbling any revert verbatim
        bool ok;
        (ok, result) = target.call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(result, 0x20), mload(result))
            }
        }
        emit Executed(e, leaf, target, bytes4(data), digest);
    }

    /// @inheritdoc IPostQuantumCurator
    function rotateKeys(bytes32 newRoot, bytes32 newSeed) external override {
        if (msg.sender != address(this)) revert NotSelf();
        if (newRoot == bytes32(0)) revert ZeroRoot();
        root = newRoot;
        seed = newSeed;
        uint64 e = epoch + 1;
        epoch = e;
        usedCount = 0;
        emit KeysRotated(e, newRoot, newSeed);
    }

    /// @inheritdoc IPostQuantumCurator
    function capacity() external view override returns (uint32) {
        return uint32(1) << height;
    }

    /// @inheritdoc IPostQuantumCurator
    function isUsed(uint32 leaf) external view override returns (bool) {
        return _used[epoch][uint256(leaf) >> 8] & (uint256(1) << (uint256(leaf) & 0xff)) != 0;
    }

    /// @inheritdoc IPostQuantumCurator
    function executeDigest(address target, bytes calldata data, uint32 leaf)
        external
        view
        override
        returns (bytes32)
    {
        return HashSig.executeDigest(block.chainid, address(this), epoch, leaf, target, keccak256(data));
    }
}
