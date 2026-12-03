// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @title HashSig
/// @notice Verifier for the post-quantum curator's hash-based signatures: WOTS+-style one-time keys
/// (w = 16, 67 chains) under a Merkle tree, all over keccak-256. docs/spec/hashsig.md is the
/// byte-exact reference; packages/sdk/src/hashsig.ts signs against the same spec and
/// test/vectors/hashsig_vector.json pins the two together.
///
/// Hash functions (spec "Hash functions"; `||` is abi.encodePacked, integers big-endian):
///
/// | name       | preimage                                                       | bytes |
/// |------------|----------------------------------------------------------------|-------|
/// | chain step | 0x01 || seed || uint32 leaf || uint16 i || uint8 j || x          | 72    |
/// | leaf       | 0x02 || seed || uint32 leaf || e_0 || ... || e_66                | 2,181 |
/// | tree node  | 0x03 || seed || uint8 level || uint32 k || left || right         | 102   |
///
/// The secret (0x00) and seed (0x05) derivations are signer-side only.
library HashSig {
    /// @notice Chains per one-time key: 64 message digits + 3 checksum digits.
    uint256 internal constant L = 67;
    /// @notice Winternitz parameter: digits are 4-bit, so chains are 15 steps long.
    uint256 internal constant W = 16;

    /// @notice Type hash of the signed execute message (spec "What gets signed").
    bytes32 internal constant EXECUTE_TYPEHASH = keccak256(
        "Counterbook.PostQuantumCurator.Execute(uint256 chainId,address curator,uint64 epoch,uint32 leaf,address target,bytes32 dataHash)"
    );

    /// @notice The message a curator signature commits to:
    /// keccak256(abi.encode(EXECUTE_TYPEHASH, chainId, curator, epoch, leaf, target, dataHash)).
    /// @param curator The PostQuantumCurator contract's address.
    /// @param dataHash keccak256 of the call data the curator will send to `target`.
    function executeDigest(
        uint256 chainId,
        address curator,
        uint64 epoch,
        uint32 leaf,
        address target,
        bytes32 dataHash
    ) internal pure returns (bytes32) {
        return keccak256(abi.encode(EXECUTE_TYPEHASH, chainId, curator, epoch, leaf, target, dataHash));
    }

    /// @notice Recomputes the Merkle root implied by a one-time signature on `digest` by key `leaf`.
    /// The signature is valid iff the result equals the stored root.
    /// @dev The caller must check `proof.length` against the tree height and `leaf < 2^height`:
    /// this function climbs exactly `proof.length` levels and does not know the height.
    ///
    /// Steps (spec "One-time key (WOTS+)" and "Merkle tree"):
    ///  1. Digits: b_k = (digest >> (252 - 4k)) & 0xF for k = 0..63 (b_0 = high nibble of byte 0);
    ///     C = sum (15 - b_k); b_64 = (C >> 8) & 0xF, b_65 = (C >> 4) & 0xF, b_66 = C & 0xF.
    ///  2. Chain completion: e_i = F(leaf, i, 14, ... F(leaf, i, b_i, sig_i)), i.e. apply the chain
    ///     step for j = b_i .. 14. (b_i == 15 means sig_i is already the chain end.)
    ///  3. leafHash = keccak256(0x02 || seed || uint32 leaf || e_0 || ... || e_66).
    ///  4. node = leafHash, idx = leaf; for l = 0 .. proof.length - 1:
    ///     node = H(l + 1, idx >> 1, node, proof[l]) if idx is even, else H(l + 1, idx >> 1, proof[l], node);
    ///     idx >>= 1.
    ///
    /// Memory: two transient buffers above the free memory pointer (never allocated, so this is
    /// memory-safe): `buf` holds the 2,181-byte leaf preimage (later reused for the 102-byte tree
    /// node preimage) and `f`, just past it, the 72-byte chain-step preimage. Only the bytes that
    /// change between hashes are rewritten.
    function computeRoot(
        bytes32 seed,
        uint32 leaf,
        bytes32 digest,
        bytes32[67] calldata sig,
        bytes32[] calldata proof
    ) internal pure returns (bytes32 node) {
        assembly ("memory-safe") {
            let lf := and(leaf, 0xffffffff)
            let buf := mload(0x40)
            // 2,181 rounded up to a whole word, so `f` never overlaps the leaf preimage.
            let f := add(buf, 2208)

            // ---- leaf preimage header: buf[0] = 0x02 | buf[1..32] = seed | buf[33..36] = leaf
            //      chain ends e_i go to buf[37 + 32i .. 68 + 32i]
            mstore(buf, shl(248, 0x02))
            mstore(add(buf, 1), seed)
            mstore(add(buf, 33), shl(224, lf)) // bytes 37.. are overwritten by e_0 below

            // ---- chain-step preimage header: f[0] = 0x01 | f[1..32] = seed
            //      per chain: f[33..36] = leaf | f[37..38] = i;  per step: f[39] = j | f[40..71] = x
            mstore(f, shl(248, 0x01))
            mstore(add(f, 1), seed)

            let csum := 0
            for { let i := 0 } lt(i, 67) { i := add(i, 1) } {
                // digit b_i
                let b
                switch lt(i, 64)
                case 1 {
                    // message digit: nibble k = i of the digest, most significant first
                    b := and(shr(sub(252, shl(2, i)), digest), 0xf)
                    csum := add(csum, sub(15, b))
                }
                default {
                    // checksum digits b_64, b_65, b_66 = C >> 8, C >> 4, C (each & 0xF);
                    // the shift is 4 * (66 - i). C is complete here because i < 64 ran first.
                    b := and(shr(shl(2, sub(66, i)), csum), 0xf)
                }

                // complete chain i from sig_i: x = F(leaf, i, j, x) for j = b .. 14
                let x := calldataload(add(sig, shl(5, i)))
                // writes f[33..64]: leaf (4 bytes) || i (2 bytes) || zeros; f[39..] is set per step
                mstore(add(f, 33), or(shl(224, lf), shl(208, i)))
                for { let j := b } lt(j, 15) { j := add(j, 1) } {
                    mstore8(add(f, 39), j)
                    mstore(add(f, 40), x)
                    x := keccak256(f, 72)
                }
                // chain end e_i into the leaf preimage
                mstore(add(buf, add(37, shl(5, i))), x)
            }

            // ---- leaf hash over 1 + 32 + 4 + 67 * 32 = 2,181 bytes
            node := keccak256(buf, 2181)

            // ---- Merkle climb. Tree-node preimage reuses `buf`:
            //      buf[0] = 0x03 | buf[1..32] = seed | buf[33] = level | buf[34..37] = k
            //      buf[38..69] = left | buf[70..101] = right
            mstore(buf, shl(248, 0x03))
            mstore(add(buf, 1), seed)
            let idx := lf
            let po := proof.offset
            for { let l := 0 } lt(l, proof.length) { l := add(l, 1) } {
                let sibling := calldataload(add(po, shl(5, l)))
                // writes buf[33..64]: uint8 level = l + 1 || uint32 k = idx >> 1 || zeros
                mstore(add(buf, 33), or(shl(248, and(add(l, 1), 0xff)), shl(216, shr(1, idx))))
                switch and(idx, 1)
                case 0 {
                    mstore(add(buf, 38), node)
                    mstore(add(buf, 70), sibling)
                }
                default {
                    mstore(add(buf, 38), sibling)
                    mstore(add(buf, 70), node)
                }
                node := keccak256(buf, 102)
                idx := shr(1, idx)
            }
        }
    }
}
