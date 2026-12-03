// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Test-only reference signer for docs/spec/hashsig.md, written in plain Solidity
/// (abi.encodePacked + keccak256, no assembly) so it cross-checks the assembly verifier in
/// src/libraries/HashSig.sol independently. Holds a test master secret (a constant such as
/// keccak256("...")); never use with a real key.
///
/// Two modes:
///  - `build()`: full keygen. Every leaf's 67 chains, every leaf hash, every tree level. Each leaf
///    is computed in its own external call so memory does not accumulate; practical up to height ~10.
///  - `buildSparse(leaf, salt)`: computes only `leaf`'s real one-time key and climbs with
///    pseudo-random siblings, so the root is a valid root for that one leaf at any height (for gas
///    tests at height 10+, where a full tree would be ~1M hashes).
contract HashSigSigner {
    uint256 internal constant L = 67;

    bytes32 internal immutable _master;
    uint8 public immutable height;
    bytes32 public immutable seed;

    bytes32 public root;
    bool public built;
    /// @dev Full mode: levels[0] = leaf hashes, levels[l][k] = node(l, k), levels[height][0] = root.
    bytes32[][] internal _levels;
    /// @dev Sparse mode: the only signable leaf and its proof.
    bool public sparse;
    uint32 public sparseLeaf;
    bytes32[] internal _sparseProof;

    constructor(bytes32 master, uint8 height_) {
        require(height_ >= 1 && height_ <= 20, "signer: height");
        _master = master;
        height = height_;
        seed = seedOf(master);
    }

    // ================================================================== spec hash functions

    /// @notice seed = keccak256(0x05 || master), 33 bytes.
    function seedOf(bytes32 master) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(bytes1(0x05), master));
    }

    /// @notice sk(leaf, i) = keccak256(0x00 || master || uint32 leaf || uint16 i), 39 bytes.
    function secretOf(bytes32 master, uint32 leaf, uint16 i) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(bytes1(0x00), master, leaf, i));
    }

    /// @notice F(leaf, i, j, x) = keccak256(0x01 || seed || uint32 leaf || uint16 i || uint8 j || x), 72 bytes.
    function chainStep(bytes32 seed_, uint32 leaf, uint16 i, uint8 j, bytes32 x)
        public
        pure
        returns (bytes32)
    {
        return keccak256(abi.encodePacked(bytes1(0x01), seed_, leaf, i, j, x));
    }

    /// @notice leafHash = keccak256(0x02 || seed || uint32 leaf || e_0 || ... || e_66), 2,181 bytes.
    function leafHashOf(bytes32 seed_, uint32 leaf, bytes32[67] memory ends) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(bytes1(0x02), seed_, leaf, ends));
    }

    /// @notice H(level, k, left, right) = keccak256(0x03 || seed || uint8 level || uint32 k || left || right), 102 bytes.
    function nodeHash(bytes32 seed_, uint8 level, uint32 k, bytes32 left, bytes32 right)
        public
        pure
        returns (bytes32)
    {
        return keccak256(abi.encodePacked(bytes1(0x03), seed_, level, k, left, right));
    }

    /// @notice Base-16 digits of `digest`: 64 big-endian nibbles, then the 3-nibble checksum
    /// C = sum (15 - b_k) as (C >> 8) & 0xF, (C >> 4) & 0xF, C & 0xF.
    function digits(bytes32 digest) public pure returns (uint8[67] memory b) {
        uint256 d = uint256(digest);
        uint256 c;
        for (uint256 k = 0; k < 64; k++) {
            b[k] = uint8((d >> (252 - 4 * k)) & 0xF);
            c += 15 - b[k];
        }
        b[64] = uint8((c >> 8) & 0xF);
        b[65] = uint8((c >> 4) & 0xF);
        b[66] = uint8(c & 0xF);
    }

    /// @notice Reference verifier: the root implied by (sig, proof), in plain Solidity.
    function rootFrom(
        bytes32 seed_,
        uint32 leaf,
        bytes32 digest,
        bytes32[67] memory sig,
        bytes32[] memory proof
    ) public pure returns (bytes32 node) {
        uint8[67] memory b = digits(digest);
        bytes32[67] memory ends;
        for (uint256 i = 0; i < L; i++) {
            bytes32 x = sig[i];
            for (uint256 j = b[i]; j < 15; j++) {
                x = chainStep(seed_, leaf, uint16(i), uint8(j), x);
            }
            ends[i] = x;
        }
        node = leafHashOf(seed_, leaf, ends);
        uint256 idx = leaf;
        for (uint256 l = 0; l < proof.length; l++) {
            node = idx % 2 == 0
                ? nodeHash(seed_, uint8(l + 1), uint32(idx >> 1), node, proof[l])
                : nodeHash(seed_, uint8(l + 1), uint32(idx >> 1), proof[l], node);
            idx >>= 1;
        }
    }

    // ================================================================== one-time keys

    /// @notice c_i^j for this signer's master: j chain steps from sk(leaf, i).
    function chainAt(uint32 leaf, uint16 i, uint256 j) public view returns (bytes32 x) {
        x = secretOf(_master, leaf, i);
        for (uint256 s = 0; s < j; s++) {
            x = chainStep(seed, leaf, i, uint8(s), x);
        }
    }

    /// @notice e_0 .. e_66 of one-time key `leaf`.
    function chainEnds(uint32 leaf) public view returns (bytes32[67] memory ends) {
        for (uint256 i = 0; i < L; i++) {
            ends[i] = chainAt(leaf, uint16(i), 15);
        }
    }

    /// @notice Level-0 node `leaf` (the one-time public key's hash).
    function leafHash(uint32 leaf) public view returns (bytes32) {
        return leafHashOf(seed, leaf, chainEnds(leaf));
    }

    // ================================================================== keygen

    /// @notice Full tree. Leaf hashes come from external self-calls so each leaf gets fresh memory.
    function build() external {
        require(!built, "signer: built");
        uint256 n = uint256(1) << height;
        bytes32[] memory lvl = new bytes32[](n);
        for (uint256 k = 0; k < n; k++) {
            lvl[k] = this.leafHash(uint32(k));
        }
        _levels.push(lvl);
        for (uint8 l = 1; l <= height; l++) {
            uint256 m = lvl.length / 2;
            bytes32[] memory up = new bytes32[](m);
            for (uint256 k = 0; k < m; k++) {
                up[k] = nodeHash(seed, l, uint32(k), lvl[2 * k], lvl[2 * k + 1]);
            }
            _levels.push(up);
            lvl = up;
        }
        root = lvl[0];
        built = true;
    }

    /// @notice Root for a tree whose only known leaf is `leaf`; siblings are keccak256(salt, level).
    function buildSparse(uint32 leaf, bytes32 salt) external {
        require(!built, "signer: built");
        require(uint256(leaf) < (uint256(1) << height), "signer: leaf");
        bytes32 node = leafHash(leaf);
        uint256 idx = leaf;
        for (uint256 l = 0; l < height; l++) {
            bytes32 sib = keccak256(abi.encode(salt, l));
            _sparseProof.push(sib);
            node = idx % 2 == 0
                ? nodeHash(seed, uint8(l + 1), uint32(idx >> 1), node, sib)
                : nodeHash(seed, uint8(l + 1), uint32(idx >> 1), sib, node);
            idx >>= 1;
        }
        root = node;
        sparse = true;
        sparseLeaf = leaf;
        built = true;
    }

    /// @notice All 2^height leaf hashes (full mode).
    function leafHashes() external view returns (bytes32[] memory) {
        require(built && !sparse, "signer: not full");
        return _levels[0];
    }

    /// @notice Tree level `l` (full mode).
    function levelAt(uint8 l) external view returns (bytes32[] memory) {
        require(built && !sparse, "signer: not full");
        return _levels[l];
    }

    /// @notice The `height` siblings of `leaf`, level 0 upwards.
    function proofOf(uint32 leaf) public view returns (bytes32[] memory proof) {
        require(built, "signer: not built");
        if (sparse) {
            require(leaf == sparseLeaf, "signer: sparse leaf");
            return _sparseProof;
        }
        proof = new bytes32[](height);
        uint256 idx = leaf;
        for (uint256 l = 0; l < height; l++) {
            proof[l] = _levels[l][idx ^ 1];
            idx >>= 1;
        }
    }

    // ================================================================== signing

    /// @notice WOTS+ signature: sig_i = c_i^{b_i}.
    function signWots(uint32 leaf, bytes32 digest) public view returns (bytes32[67] memory sig) {
        uint8[67] memory b = digits(digest);
        for (uint256 i = 0; i < L; i++) {
            sig[i] = chainAt(leaf, uint16(i), b[i]);
        }
    }

    /// @notice Signature plus Merkle proof for `digest` by one-time key `leaf`.
    /// @dev Unlike a real signer this does not refuse a second signature for the same leaf: tests
    /// need that to exercise the contract's own refusal.
    function sign(uint32 leaf, bytes32 digest)
        external
        view
        returns (bytes32[67] memory sig, bytes32[] memory proof)
    {
        sig = signWots(leaf, digest);
        proof = proofOf(leaf);
    }
}
