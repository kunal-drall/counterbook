// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {PostQuantumCurator} from "../src/PostQuantumCurator.sol";
import {IPostQuantumCurator} from "../src/interfaces/IPostQuantumCurator.sol";
import {HashSig} from "../src/libraries/HashSig.sol";
import {CounterbookVault} from "../src/CounterbookVault.sol";
import {ICounterbookVault} from "../src/interfaces/ICounterbookVault.sol";
import {Params} from "../src/interfaces/CounterbookTypes.sol";
import {ParamsLib} from "../src/libraries/ParamsLib.sol";
import {HashSigSigner} from "./utils/HashSigSigner.sol";
import {Fixture} from "./utils/Fixture.sol";

/// @dev External wrapper so tests can hand the library calldata arrays.
contract HashSigHarness {
    function computeRoot(
        bytes32 seed,
        uint32 leaf,
        bytes32 digest,
        bytes32[67] calldata sig,
        bytes32[] calldata proof
    ) external pure returns (bytes32) {
        return HashSig.computeRoot(seed, leaf, digest, sig, proof);
    }

    /// @notice Verification-only gas: the library call alone, measured inside this frame.
    function computeRootGas(
        bytes32 seed,
        uint32 leaf,
        bytes32 digest,
        bytes32[67] calldata sig,
        bytes32[] calldata proof
    ) external view returns (bytes32 r, uint256 used) {
        uint256 g = gasleft();
        r = HashSig.computeRoot(seed, leaf, digest, sig, proof);
        used = g - gasleft();
    }

    function executeDigest(
        uint256 chainId,
        address curator,
        uint64 epoch,
        uint32 leaf,
        address target,
        bytes32 dataHash
    ) external pure returns (bytes32) {
        return HashSig.executeDigest(chainId, curator, epoch, leaf, target, dataHash);
    }
}

contract MockTarget {
    error Boom(uint256 code, string why);

    uint256 public value;
    address public lastCaller;

    function set(uint256 v) external returns (uint256) {
        value = v;
        lastCaller = msg.sender;
        return v * 2;
    }

    function boom(uint256 code) external pure {
        revert Boom(code, "nope");
    }

    function boomString() external pure {
        revert("plain reason");
    }

    function boomEmpty() external pure {
        revert();
    }

    fallback() external {}
}

/// @dev During its call, records whether the leaf is already marked used and tries to replay the
/// exact signed payload that invoked it.
contract Reenterer {
    PostQuantumCurator internal immutable pq;
    uint32 internal leaf;
    bytes32[67] internal sig;
    bytes32[] internal proof;

    bool public sawUsed;
    uint32 public sawCount;
    bytes public replayError;

    constructor(PostQuantumCurator pq_) {
        pq = pq_;
    }

    function arm(uint32 leaf_, bytes32[67] calldata sig_, bytes32[] calldata proof_) external {
        leaf = leaf_;
        sig = sig_;
        proof = proof_;
    }

    function reenter() external {
        sawUsed = pq.isUsed(leaf);
        sawCount = pq.usedCount();
        try pq.execute(address(this), abi.encodeCall(this.reenter, ()), leaf, sig, proof) {}
        catch (bytes memory err) {
            replayError = err;
        }
    }
}

/// @notice PostQuantumCurator and HashSig against the independent Solidity signer, height 4.
contract PostQuantumCuratorTest is Test {
    uint8 internal constant H = 4;
    bytes32 internal constant MASTER = keccak256("counterbook.test.pqc.master.A");
    bytes32 internal constant MASTER_B = keccak256("counterbook.test.pqc.master.B");

    HashSigSigner internal signer;
    PostQuantumCurator internal pq;
    MockTarget internal mock;
    HashSigHarness internal harness;

    function setUp() public {
        signer = new HashSigSigner(MASTER, H);
        signer.build();
        pq = new PostQuantumCurator(signer.root(), signer.seed(), H, address(0));
        mock = new MockTarget();
        harness = new HashSigHarness();
    }

    // ------------------------------------------------------------------ helpers

    function _sign(PostQuantumCurator c, HashSigSigner s, address target, bytes memory data, uint32 leaf)
        internal
        view
        returns (bytes32[67] memory sig, bytes32[] memory proof)
    {
        (sig, proof) = s.sign(leaf, c.executeDigest(target, data, leaf));
    }

    function _setCall(uint256 v) internal pure returns (bytes memory) {
        return abi.encodeCall(MockTarget.set, (v));
    }

    /// @dev A copy of `sig` with word `i` XORed by `mask` (memory arrays assign by reference).
    function _flipped(bytes32[67] memory sig, uint256 i, bytes32 mask)
        internal
        pure
        returns (bytes32[67] memory out)
    {
        for (uint256 k = 0; k < 67; k++) {
            out[k] = sig[k];
        }
        out[i] ^= mask;
    }

    // ================================================================== construction and views

    function test_constructorAndViews() public view {
        assertEq(pq.root(), signer.root());
        assertEq(pq.seed(), signer.seed());
        assertEq(pq.seed(), keccak256(abi.encodePacked(bytes1(0x05), MASTER)));
        assertEq(pq.height(), H);
        assertEq(pq.operator(), address(0));
        assertEq(pq.epoch(), 0);
        assertEq(pq.usedCount(), 0);
        assertEq(pq.capacity(), 16);
        assertFalse(pq.isUsed(0));
        assertEq(pq.MAX_HEIGHT(), 20);
    }

    function test_constructorRejectsBadConfig() public {
        bytes32 r = signer.root();
        bytes32 s = signer.seed();
        vm.expectRevert(PostQuantumCurator.InvalidHeight.selector);
        new PostQuantumCurator(r, s, 0, address(0));
        vm.expectRevert(PostQuantumCurator.InvalidHeight.selector);
        new PostQuantumCurator(r, s, 21, address(0));
        vm.expectRevert(PostQuantumCurator.ZeroRoot.selector);
        new PostQuantumCurator(bytes32(0), s, H, address(0));
        assertEq(new PostQuantumCurator(r, s, 1, address(0)).capacity(), 2);
        assertEq(new PostQuantumCurator(r, s, 20, address(0)).capacity(), 1 << 20);
    }

    function test_typehashAndDigest() public view {
        assertEq(
            HashSig.EXECUTE_TYPEHASH,
            keccak256(
                "Counterbook.PostQuantumCurator.Execute(uint256 chainId,address curator,uint64 epoch,uint32 leaf,address target,bytes32 dataHash)"
            )
        );
        bytes memory data = _setCall(7);
        bytes32 expected = keccak256(
            abi.encode(
                HashSig.EXECUTE_TYPEHASH,
                block.chainid,
                address(pq),
                uint64(0),
                uint32(9),
                address(mock),
                keccak256(data)
            )
        );
        assertEq(pq.executeDigest(address(mock), data, 9), expected);
        assertEq(
            harness.executeDigest(block.chainid, address(pq), 0, 9, address(mock), keccak256(data)), expected
        );
    }

    // ================================================================== execute

    function test_executeValid() public {
        bytes memory data = _setCall(42);
        bytes32 digest = pq.executeDigest(address(mock), data, 0);
        (bytes32[67] memory sig, bytes32[] memory proof) = signer.sign(0, digest);

        vm.expectEmit(true, true, true, true, address(pq));
        emit IPostQuantumCurator.Executed(0, 0, address(mock), MockTarget.set.selector, digest);
        vm.prank(makeAddr("relayer"));
        bytes memory result = pq.execute(address(mock), data, 0, sig, proof);

        assertEq(abi.decode(result, (uint256)), 84);
        assertEq(mock.value(), 42);
        assertEq(mock.lastCaller(), address(pq));
        assertTrue(pq.isUsed(0));
        assertFalse(pq.isUsed(1));
        assertEq(pq.usedCount(), 1);
    }

    function test_executeLeavesInAnyOrder() public {
        uint32[3] memory leaves = [uint32(15), 3, 8];
        for (uint256 i = 0; i < leaves.length; i++) {
            bytes memory data = _setCall(i + 1);
            (bytes32[67] memory sig, bytes32[] memory proof) =
                _sign(pq, signer, address(mock), data, leaves[i]);
            pq.execute(address(mock), data, leaves[i], sig, proof);
            assertTrue(pq.isUsed(leaves[i]));
        }
        assertEq(pq.usedCount(), 3);
        assertEq(mock.value(), 3);
    }

    function test_emptyDataEmitsZeroSelector() public {
        (bytes32[67] memory sig, bytes32[] memory proof) = _sign(pq, signer, address(mock), "", 1);
        bytes32 digest = pq.executeDigest(address(mock), "", 1);
        vm.expectEmit(true, true, true, true, address(pq));
        emit IPostQuantumCurator.Executed(0, 1, address(mock), bytes4(0), digest);
        pq.execute(address(mock), "", 1, sig, proof);
    }

    function test_reusingLeafReverts() public {
        bytes memory data = _setCall(1);
        (bytes32[67] memory sig, bytes32[] memory proof) = _sign(pq, signer, address(mock), data, 6);
        pq.execute(address(mock), data, 6, sig, proof);

        vm.expectRevert(PostQuantumCurator.LeafAlreadyUsed.selector);
        pq.execute(address(mock), data, 6, sig, proof);

        // a fresh signature by the same leaf over a different call is refused too
        bytes memory data2 = _setCall(2);
        (bytes32[67] memory sig2, bytes32[] memory proof2) = _sign(pq, signer, address(mock), data2, 6);
        vm.expectRevert(PostQuantumCurator.LeafAlreadyUsed.selector);
        pq.execute(address(mock), data2, 6, sig2, proof2);
        assertEq(pq.usedCount(), 1);
    }

    function test_tamperedDataFails() public {
        (bytes32[67] memory sig, bytes32[] memory proof) = _sign(pq, signer, address(mock), _setCall(1), 2);
        vm.expectRevert(PostQuantumCurator.InvalidSignature.selector);
        pq.execute(address(mock), _setCall(2), 2, sig, proof);
    }

    function test_tamperedTargetFails() public {
        MockTarget other = new MockTarget();
        bytes memory data = _setCall(1);
        (bytes32[67] memory sig, bytes32[] memory proof) = _sign(pq, signer, address(mock), data, 2);
        vm.expectRevert(PostQuantumCurator.InvalidSignature.selector);
        pq.execute(address(other), data, 2, sig, proof);
    }

    function test_tamperedLeafIndexFails() public {
        bytes memory data = _setCall(1);
        (bytes32[67] memory sig, bytes32[] memory proof) = _sign(pq, signer, address(mock), data, 5);
        // sibling leaf (shares every proof element but the first) and a far leaf
        vm.expectRevert(PostQuantumCurator.InvalidSignature.selector);
        pq.execute(address(mock), data, 4, sig, proof);
        vm.expectRevert(PostQuantumCurator.InvalidSignature.selector);
        pq.execute(address(mock), data, 13, sig, proof);
        pq.execute(address(mock), data, 5, sig, proof);
    }

    function test_tamperedProofFails() public {
        bytes memory data = _setCall(1);
        (bytes32[67] memory sig, bytes32[] memory proof) = _sign(pq, signer, address(mock), data, 9);
        for (uint256 l = 0; l < H; l++) {
            bytes32[] memory bad = new bytes32[](H);
            for (uint256 k = 0; k < H; k++) {
                bad[k] = proof[k];
            }
            bad[l] ^= bytes32(uint256(1));
            vm.expectRevert(PostQuantumCurator.InvalidSignature.selector);
            pq.execute(address(mock), data, 9, sig, bad);
        }
        pq.execute(address(mock), data, 9, sig, proof);
    }

    function test_everySingleSigElementTamperedFails() public {
        bytes memory data = _setCall(1);
        (bytes32[67] memory sig, bytes32[] memory proof) = _sign(pq, signer, address(mock), data, 11);
        for (uint256 i = 0; i < 67; i++) {
            bytes32[67] memory bad = _flipped(sig, i, bytes32(uint256(1) << (i * 3)));
            vm.expectRevert(PostQuantumCurator.InvalidSignature.selector);
            pq.execute(address(mock), data, 11, bad, proof);
        }
        pq.execute(address(mock), data, 11, sig, proof);
    }

    function test_wrongSeedFails() public {
        // same root, different seed: every hash is domain-separated by the seed
        PostQuantumCurator pq2 =
            new PostQuantumCurator(signer.root(), signer.seed() ^ bytes32(uint256(1)), H, address(0));
        bytes memory data = _setCall(1);
        (bytes32[67] memory sig, bytes32[] memory proof) = _sign(pq2, signer, address(mock), data, 0);
        vm.expectRevert(PostQuantumCurator.InvalidSignature.selector);
        pq2.execute(address(mock), data, 0, sig, proof);
    }

    function test_otherContractFails() public {
        // same key set deployed twice: a signature for one contract does not verify on the other
        PostQuantumCurator pq2 = new PostQuantumCurator(signer.root(), signer.seed(), H, address(0));
        bytes memory data = _setCall(1);
        (bytes32[67] memory sig, bytes32[] memory proof) = _sign(pq, signer, address(mock), data, 0);
        vm.expectRevert(PostQuantumCurator.InvalidSignature.selector);
        pq2.execute(address(mock), data, 0, sig, proof);
    }

    function test_wrongChainIdFails() public {
        bytes memory data = _setCall(1);
        (bytes32[67] memory sig, bytes32[] memory proof) = _sign(pq, signer, address(mock), data, 3);
        vm.chainId(999);
        vm.expectRevert(PostQuantumCurator.InvalidSignature.selector);
        pq.execute(address(mock), data, 3, sig, proof);
    }

    function test_leafOutOfRange() public {
        bytes memory data = _setCall(1);
        (bytes32[67] memory sig, bytes32[] memory proof) = _sign(pq, signer, address(mock), data, 0);
        vm.expectRevert(PostQuantumCurator.LeafOutOfRange.selector);
        pq.execute(address(mock), data, 16, sig, proof);
        vm.expectRevert(PostQuantumCurator.LeafOutOfRange.selector);
        pq.execute(address(mock), data, type(uint32).max, sig, proof);
        assertFalse(pq.isUsed(16));
    }

    function test_wrongProofLength() public {
        bytes memory data = _setCall(1);
        (bytes32[67] memory sig, bytes32[] memory proof) = _sign(pq, signer, address(mock), data, 0);
        uint256[3] memory lens = [uint256(0), H - 1, H + 1];
        for (uint256 t = 0; t < lens.length; t++) {
            bytes32[] memory p = new bytes32[](lens[t]);
            for (uint256 k = 0; k < lens[t] && k < H; k++) {
                p[k] = proof[k];
            }
            vm.expectRevert(PostQuantumCurator.InvalidProofLength.selector);
            pq.execute(address(mock), data, 0, sig, p);
        }
    }

    function test_zeroTargetReverts() public {
        bytes memory data = _setCall(1);
        (bytes32[67] memory sig, bytes32[] memory proof) = _sign(pq, signer, address(0), data, 0);
        vm.expectRevert(PostQuantumCurator.ZeroTarget.selector);
        pq.execute(address(0), data, 0, sig, proof);
    }

    // ================================================================== operator

    function test_hybridModeRequiresOperator() public {
        address op = makeAddr("operator");
        PostQuantumCurator hyb = new PostQuantumCurator(signer.root(), signer.seed(), H, op);
        assertEq(hyb.operator(), op);
        bytes memory data = _setCall(5);
        (bytes32[67] memory sig, bytes32[] memory proof) = _sign(hyb, signer, address(mock), data, 0);

        // a valid hash-based signature alone is not enough
        vm.expectRevert(PostQuantumCurator.NotOperator.selector);
        hyb.execute(address(mock), data, 0, sig, proof);
        vm.prank(makeAddr("alice"));
        vm.expectRevert(PostQuantumCurator.NotOperator.selector);
        hyb.execute(address(mock), data, 0, sig, proof);

        // nor is the operator alone
        bytes32[67] memory bad = _flipped(sig, 0, bytes32(type(uint256).max));
        vm.prank(op);
        vm.expectRevert(PostQuantumCurator.InvalidSignature.selector);
        hyb.execute(address(mock), data, 0, bad, proof);

        vm.prank(op);
        hyb.execute(address(mock), data, 0, sig, proof);
        assertEq(mock.value(), 5);
    }

    function test_anyoneRelaysWhenOperatorZero() public {
        address[3] memory relayers = [makeAddr("r1"), makeAddr("r2"), address(0xdead)];
        for (uint256 i = 0; i < relayers.length; i++) {
            bytes memory data = _setCall(100 + i);
            (bytes32[67] memory sig, bytes32[] memory proof) =
                _sign(pq, signer, address(mock), data, uint32(i));
            vm.prank(relayers[i]);
            pq.execute(address(mock), data, uint32(i), sig, proof);
        }
        assertEq(mock.value(), 102);
        assertEq(pq.usedCount(), 3);
    }

    // ================================================================== rotation

    function test_rotateKeysOnlySelf() public {
        vm.expectRevert(PostQuantumCurator.NotSelf.selector);
        pq.rotateKeys(bytes32(uint256(1)), bytes32(uint256(2)));
        vm.prank(makeAddr("alice"));
        vm.expectRevert(PostQuantumCurator.NotSelf.selector);
        pq.rotateKeys(bytes32(uint256(1)), bytes32(uint256(2)));
    }

    function test_rotateKeysThroughExecute() public {
        HashSigSigner next = new HashSigSigner(MASTER_B, H);
        next.build();

        // epoch-0 signatures prepared before the rotation (leaf 7 never lands in epoch 0)
        bytes memory oldData = _setCall(1);
        (bytes32[67] memory oldSig, bytes32[] memory oldProof) = _sign(pq, signer, address(mock), oldData, 7);
        bytes memory usedData = _setCall(2);
        (bytes32[67] memory usedSig, bytes32[] memory usedProof) =
            _sign(pq, signer, address(mock), usedData, 1);
        pq.execute(address(mock), usedData, 1, usedSig, usedProof);
        assertEq(pq.usedCount(), 1);

        bytes memory rot = abi.encodeCall(IPostQuantumCurator.rotateKeys, (next.root(), next.seed()));
        bytes32 rotDigest = pq.executeDigest(address(pq), rot, 2);
        (bytes32[67] memory sig, bytes32[] memory proof) = signer.sign(2, rotDigest);
        vm.expectEmit(true, false, false, true, address(pq));
        emit IPostQuantumCurator.KeysRotated(1, next.root(), next.seed());
        vm.expectEmit(true, true, true, true, address(pq));
        emit IPostQuantumCurator.Executed(
            0, 2, address(pq), IPostQuantumCurator.rotateKeys.selector, rotDigest
        );
        pq.execute(address(pq), rot, 2, sig, proof);

        assertEq(pq.epoch(), 1);
        assertEq(pq.root(), next.root());
        assertEq(pq.seed(), next.seed());
        assertEq(pq.usedCount(), 0);
        assertFalse(pq.isUsed(1));
        assertFalse(pq.isUsed(2));

        // old-epoch signatures no longer verify (digest has the epoch; root and seed changed)
        vm.expectRevert(PostQuantumCurator.InvalidSignature.selector);
        pq.execute(address(mock), oldData, 7, oldSig, oldProof);
        // nor does the old key set signing the new epoch's digest
        (bytes32[67] memory staleSig, bytes32[] memory staleProof) =
            _sign(pq, signer, address(mock), oldData, 7);
        vm.expectRevert(PostQuantumCurator.InvalidSignature.selector);
        pq.execute(address(mock), oldData, 7, staleSig, staleProof);
        // replaying the leaf-1 payload of epoch 0 fails on the signature, not the bitmap
        vm.expectRevert(PostQuantumCurator.InvalidSignature.selector);
        pq.execute(address(mock), usedData, 1, usedSig, usedProof);

        // the new key set works, from leaf indices already used in epoch 0
        (bytes32[67] memory nSig, bytes32[] memory nProof) = _sign(pq, next, address(mock), oldData, 1);
        pq.execute(address(mock), oldData, 1, nSig, nProof);
        assertTrue(pq.isUsed(1));
        assertEq(pq.usedCount(), 1);
        assertEq(mock.value(), 1);
    }

    function test_rotateToZeroRootBubblesAndKeepsLeaf() public {
        bytes memory rot = abi.encodeCall(IPostQuantumCurator.rotateKeys, (bytes32(0), bytes32(uint256(1))));
        (bytes32[67] memory sig, bytes32[] memory proof) = _sign(pq, signer, address(pq), rot, 4);
        vm.expectRevert(PostQuantumCurator.ZeroRoot.selector);
        pq.execute(address(pq), rot, 4, sig, proof);
        assertFalse(pq.isUsed(4));
        assertEq(pq.epoch(), 0);
    }

    // ================================================================== external call

    function test_revertsBubbleVerbatim() public {
        bytes[3] memory calls = [
            abi.encodeCall(MockTarget.boom, (7)),
            abi.encodeCall(MockTarget.boomString, ()),
            abi.encodeCall(MockTarget.boomEmpty, ())
        ];
        bytes[3] memory expected = [
            abi.encodeWithSelector(MockTarget.Boom.selector, uint256(7), "nope"),
            abi.encodeWithSignature("Error(string)", "plain reason"),
            bytes("")
        ];
        for (uint256 t = 0; t < 3; t++) {
            (bytes32[67] memory sig, bytes32[] memory proof) =
                _sign(pq, signer, address(mock), calls[t], uint32(t));
            (bool ok, bytes memory ret) = address(pq)
                .call(
                    abi.encodeCall(
                        PostQuantumCurator.execute, (address(mock), calls[t], uint32(t), sig, proof)
                    )
                );
            assertFalse(ok);
            assertEq(ret, expected[t]);
            // the whole transaction reverted, so the leaf was not consumed
            assertFalse(pq.isUsed(uint32(t)));
        }
        assertEq(pq.usedCount(), 0);
    }

    function test_leafMarkedUsedBeforeCall() public {
        Reenterer re = new Reenterer(pq);
        bytes memory data = abi.encodeCall(Reenterer.reenter, ());
        (bytes32[67] memory sig, bytes32[] memory proof) = _sign(pq, signer, address(re), data, 12);
        re.arm(12, sig, proof);
        pq.execute(address(re), data, 12, sig, proof);
        assertTrue(re.sawUsed());
        assertEq(re.sawCount(), 1);
        assertEq(re.replayError(), abi.encodeWithSelector(PostQuantumCurator.LeafAlreadyUsed.selector));
        assertEq(pq.usedCount(), 1);
    }

    // ================================================================== HashSig library

    function test_extremeDigestsRoundTrip() public view {
        // all-zero digits (checksum 960 = 0x3C0, longest verify) and all-15 digits (checksum 0)
        bytes32[2] memory digests = [bytes32(0), bytes32(type(uint256).max)];
        for (uint256 t = 0; t < 2; t++) {
            (bytes32[67] memory sig, bytes32[] memory proof) = signer.sign(uint32(t), digests[t]);
            assertEq(harness.computeRoot(signer.seed(), uint32(t), digests[t], sig, proof), signer.root());
        }
        uint8[67] memory d = signer.digits(bytes32(0));
        assertEq(d[0], 0);
        assertEq(d[64], 3);
        assertEq(d[65], 12);
        assertEq(d[66], 0);
        d = signer.digits(bytes32(type(uint256).max));
        assertEq(d[63], 15);
        assertEq(d[64] + d[65] + d[66], 0);
        d = signer.digits(bytes32(uint256(0xAB) << 248));
        assertEq(d[0], 0xA);
        assertEq(d[1], 0xB);
    }

    /// @notice Random digest and leaf: sign then verify round-trips; any single corrupted
    /// signature word breaks it, and the assembly verifier agrees with the plain-Solidity one.
    function testFuzz_signVerifyAndCorrupt(bytes32 digest, uint32 leaf, uint8 at, bytes32 junk) public view {
        leaf = uint32(bound(leaf, 0, (1 << H) - 1));
        (bytes32[67] memory sig, bytes32[] memory proof) = signer.sign(leaf, digest);
        bytes32 seed = signer.seed();
        assertEq(harness.computeRoot(seed, leaf, digest, sig, proof), signer.root());

        uint256 i = uint256(at) % 67;
        if (junk == sig[i]) junk = ~junk;
        sig[i] = junk;
        bytes32 r = harness.computeRoot(seed, leaf, digest, sig, proof);
        assertNotEq(r, signer.root());
        assertEq(r, signer.rootFrom(seed, leaf, digest, sig, proof));
    }

    /// @notice Differential: arbitrary inputs (not valid signatures), any proof length up to 20.
    /// forge-config: default.fuzz.runs = 256
    function testFuzz_matchesReferenceVerifier(
        bytes32 seed,
        uint32 leaf,
        bytes32 digest,
        bytes32[67] memory sig,
        bytes32[20] memory words,
        uint8 len
    ) public view {
        bytes32[] memory proof = new bytes32[](bound(len, 0, 20));
        for (uint256 k = 0; k < proof.length; k++) {
            proof[k] = words[k];
        }
        assertEq(
            harness.computeRoot(seed, leaf, digest, sig, proof),
            signer.rootFrom(seed, leaf, digest, sig, proof)
        );
    }

    // ================================================================== gas

    /// @notice Verification only (HashSig.computeRoot), heights 4 and 10. Cost scales with the
    /// number of chain steps: sum over i of (15 - b_i) = C + 45 - (b_64 + b_65 + b_66), ~510 for a
    /// random digest and at most 990 (digest 0).
    function test_gas_verifyOnly() public {
        bytes32 digest = keccak256("counterbook.test.pqc.gas.digest");
        (bytes32[67] memory sig, bytes32[] memory proof) = signer.sign(3, digest);
        (bytes32 r, uint256 g4) = harness.computeRootGas(signer.seed(), 3, digest, sig, proof);
        assertEq(r, signer.root());

        HashSigSigner s10 = new HashSigSigner(keccak256("counterbook.test.pqc.master.h10"), 10);
        s10.buildSparse(777, keccak256("siblings"));
        (sig, proof) = s10.sign(777, digest);
        (bytes32 r10, uint256 g10) = harness.computeRootGas(s10.seed(), 777, digest, sig, proof);
        assertEq(r10, s10.root());
        (sig, proof) = s10.sign(777, bytes32(0));
        (bytes32 r10w, uint256 g10w) = harness.computeRootGas(s10.seed(), 777, bytes32(0), sig, proof);
        assertEq(r10w, s10.root());

        console2.log("chain steps for that digest:", _steps(signer.digits(digest)));
        console2.log("verify gas, h=4, random digest:", g4);
        console2.log("verify gas, h=10, random digest:", g10);
        console2.log("verify gas, h=10, worst-case digest (990 steps):", g10w);
        assertLt(g10w, 175_000, "verify regression");
    }

    function _steps(uint8[67] memory d) internal pure returns (uint256 n) {
        for (uint256 i = 0; i < 67; i++) {
            n += 15 - d[i];
        }
    }
}

/// @notice Shared setup: the real CounterbookVault (Fixture) with a PostQuantumCurator as its curator.
abstract contract PQCVaultBase is Fixture {
    bytes32 internal constant PQ_MASTER = keccak256("counterbook.test.pqc.vault.master");
    /// @dev HyperEVM small blocks.
    uint256 internal constant SMALL_BLOCK_GAS = 2_000_000;
    /// @dev Regression bound on the whole execute(proposeParams) transaction (intrinsic + execution).
    /// Verification cost depends on the digest (~510 chain steps typical, 990 worst case, about
    /// +70k gas), and the digest depends on deployed addresses, so the bound covers the worst case.
    uint256 internal constant EXECUTE_PROPOSE_BOUND = 475_000;

    HashSigSigner internal signer;
    PostQuantumCurator internal pq;

    function _pqHeight() internal pure virtual returns (uint8);

    /// @dev The leaf the gas test signs with (the only signable leaf in sparse mode).
    function _gasLeaf() internal pure virtual returns (uint32);

    function setUp() public virtual override {
        uint8 h = _pqHeight();
        signer = new HashSigSigner(PQ_MASTER, h);
        if (h <= 5) signer.build();
        else signer.buildSparse(_gasLeaf(), keccak256("counterbook.test.pqc.vault.siblings"));
        pq = new PostQuantumCurator(signer.root(), signer.seed(), h, address(0));
        curator = address(pq); // Fixture's _vaultConfig() wires `curator` into the vault
        super.setUp();
    }

    function _proposeCall(uint24 baseFee) internal pure returns (bytes memory) {
        Params memory p = _params();
        p.baseFee = baseFee;
        return abi.encodeCall(ICounterbookVault.proposeParams, (p));
    }

    /// @dev Signs for epoch `epoch` without touching `pq` (keeps its account and slots cold for gas).
    function _signFor(address target, bytes memory data, uint32 leaf, uint64 epoch)
        internal
        view
        returns (bytes32 digest, bytes32[67] memory sig, bytes32[] memory proof)
    {
        digest = HashSig.executeDigest(block.chainid, address(pq), epoch, leaf, target, keccak256(data));
        (sig, proof) = signer.sign(leaf, digest);
    }

    /// @notice Gas of a whole execute(proposeParams) transaction against the real vault: execution
    /// (callee-side, cold storage) plus intrinsic gas from the exact calldata (21,000 + 4 per zero
    /// byte + 16 per non-zero byte). HyperCore precompiles are mocks here, but proposeParams does
    /// not read them.
    function test_gas_executeProposeParams() public {
        uint32 leaf = _gasLeaf();
        bytes memory data = _proposeCall(800);
        (bytes32 digest, bytes32[67] memory sig, bytes32[] memory proof) =
            _signFor(address(vault), data, leaf, 0);
        uint8[67] memory d = signer.digits(digest);
        uint256 steps;
        for (uint256 i = 0; i < 67; i++) {
            steps += 15 - d[i];
        }
        bytes memory txData =
            abi.encodeCall(PostQuantumCurator.execute, (address(vault), data, leaf, sig, proof));

        uint256 g0 = gasleft();
        pq.execute(address(vault), data, leaf, sig, proof);
        uint256 outer = g0 - gasleft();
        uint256 execution = vm.lastFrameGas().gasTotalUsed;

        uint256 intrinsic = 21_000;
        for (uint256 i = 0; i < txData.length; i++) {
            intrinsic += txData[i] == 0 ? 4 : 16;
        }
        uint256 total = execution + intrinsic;
        console2.log("height:", uint256(_pqHeight()));
        console2.log("chain steps for this digest (typical ~510, max 990):", steps);
        console2.log("execute(proposeParams) execution gas (callee):", execution);
        console2.log("execute(proposeParams) gas seen by the caller:", outer);
        console2.log("calldata bytes:", txData.length);
        console2.log("intrinsic gas:", intrinsic);
        console2.log("total tx gas:", total);
        console2.log("headroom under the 2M small-block limit:", SMALL_BLOCK_GAS - total);

        (Params memory pend,, bool exists) = vault.pendingParams();
        assertTrue(exists);
        assertEq(pend.baseFee, 800);
        assertLt(total, EXECUTE_PROPOSE_BOUND, "execute(proposeParams) regression");
    }
}

/// @notice Integration: the real CounterbookVault governed by a height-4 PostQuantumCurator.
contract PostQuantumCuratorVaultTest is PQCVaultBase {
    function _pqHeight() internal pure override returns (uint8) {
        return 4;
    }

    function _gasLeaf() internal pure override returns (uint32) {
        return 0;
    }

    function test_vaultCuratorIsThePqc() public view {
        assertEq(vault.curator(), address(pq));
    }

    function test_proposeParamsOnlyThroughExecute() public {
        Params memory p = _params();
        p.baseFee = 800;
        bytes memory data = abi.encodeCall(ICounterbookVault.proposeParams, (p));

        // no EOA can propose directly, not even the relayer or the signer's host contract
        address[4] memory callers = [alice, bob, address(this), address(signer)];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(CounterbookVault.NotCurator.selector);
            vault.proposeParams(p);
        }

        (bytes32 digest, bytes32[67] memory sig, bytes32[] memory proof) =
            _signFor(address(vault), data, 5, pq.epoch());
        vm.expectEmit(true, false, false, true, address(vault));
        emit ICounterbookVault.ParamsProposed(keccak256(abi.encode(p)), uint64(_bn() + 86_400));
        vm.expectEmit(true, true, true, true, address(pq));
        emit IPostQuantumCurator.Executed(
            0, 5, address(vault), ICounterbookVault.proposeParams.selector, digest
        );
        vm.prank(bob); // anyone may relay (operator == 0)
        pq.execute(address(vault), data, 5, sig, proof);

        (Params memory pend, uint64 at, bool exists) = vault.pendingParams();
        assertTrue(exists);
        assertEq(pend.baseFee, 800);
        assertEq(at, _bn() + 86_400);
        assertTrue(pq.isUsed(5));

        // the vault's delay still applies on top, then anyone activates
        _roll(86_400);
        vault.activateParams();
        assertEq(vault.params().baseFee, 800);
        assertEq(hook.hookParams().baseFee, 800);

        // replaying the landed signature fails
        vm.expectRevert(PostQuantumCurator.LeafAlreadyUsed.selector);
        pq.execute(address(vault), data, 5, sig, proof);
    }

    function testFuzz_directProposeParamsReverts(address caller) public {
        vm.assume(caller != address(pq));
        vm.prank(caller);
        vm.expectRevert(CounterbookVault.NotCurator.selector);
        vault.proposeParams(_params());
    }

    function test_boundsViolationBubblesFromVault() public {
        Params memory bad = _params();
        bad.maxFee = 50_001; // above maxFeeCap
        bytes memory data = abi.encodeCall(ICounterbookVault.proposeParams, (bad));
        (, bytes32[67] memory sig, bytes32[] memory proof) = _signFor(address(vault), data, 2, 0);
        vm.expectRevert(abi.encodeWithSelector(ParamsLib.InvalidParams.selector, uint8(2)));
        pq.execute(address(vault), data, 2, sig, proof);
        assertFalse(pq.isUsed(2));
        (,, bool exists) = vault.pendingParams();
        assertFalse(exists);
    }

    function test_pauseDepositsThroughExecute() public {
        bytes memory data = abi.encodeCall(ICounterbookVault.setDepositsPaused, (true));
        vm.expectRevert(CounterbookVault.NotCurator.selector);
        vault.setDepositsPaused(true);
        (, bytes32[67] memory sig, bytes32[] memory proof) = _signFor(address(vault), data, 9, 0);
        pq.execute(address(vault), data, 9, sig, proof);
        assertTrue(vault.depositsPaused());
    }
}

/// @notice Gas at height 10 against the real vault. The signer builds only the signing leaf's real
/// one-time key and climbs with pseudo-random siblings (a full height-10 tree is ~1.1M hashes).
contract PostQuantumCuratorVaultH10Test is PQCVaultBase {
    function _pqHeight() internal pure override returns (uint8) {
        return 10;
    }

    function _gasLeaf() internal pure override returns (uint32) {
        return 777;
    }
}

/// @notice Cross-implementation vector generated by packages/sdk (TypeScript signer).
contract HashSigVectorTest is Test {
    string internal constant VECTOR = "test/vectors/hashsig_vector.json";

    HashSigHarness internal harness;

    function setUp() public {
        harness = new HashSigHarness();
    }

    function test_vector_crossImplementation() public {
        if (!vm.exists(VECTOR)) {
            vm.skip(true, "test/vectors/hashsig_vector.json not generated yet");
            return;
        }
        string memory json = vm.readFile(VECTOR);
        _checkSignature(json);
        _checkExecuteDigest(json);
        _checkKeygenAndSigner(json);
        _checkEndToEnd(json);
        console2.log("vector: computeRoot, executeDigest, digits, keygen and signature all match");
    }

    function _sig(string memory json) internal pure returns (bytes32[67] memory sig) {
        bytes32[] memory s = vm.parseJsonBytes32Array(json, ".sig");
        assertEq(s.length, 67, "sig length");
        for (uint256 i = 0; i < 67; i++) {
            sig[i] = s[i];
        }
    }

    /// @dev HashSig.computeRoot(seed, leaf, digest, sig, proof) == root.
    function _checkSignature(string memory json) internal view {
        bytes32 seed = vm.parseJsonBytes32(json, ".seed");
        uint32 leaf = uint32(vm.parseJsonUint(json, ".leaf"));
        bytes32 digest = vm.parseJsonBytes32(json, ".digest");
        bytes32[] memory proof = vm.parseJsonBytes32Array(json, ".proof");
        assertEq(proof.length, vm.parseJsonUint(json, ".height"), "proof length");
        assertEq(
            harness.computeRoot(seed, leaf, digest, _sig(json), proof),
            vm.parseJsonBytes32(json, ".root"),
            "HashSig.computeRoot != vector root"
        );
    }

    /// @dev executeDigest(execute.*) == execute.digest == digest.
    function _checkExecuteDigest(string memory json) internal view {
        bytes32 d = harness.executeDigest(
            vm.parseJsonUint(json, ".execute.chainId"),
            vm.parseJsonAddress(json, ".execute.curator"),
            uint64(vm.parseJsonUint(json, ".execute.epoch")),
            uint32(vm.parseJsonUint(json, ".execute.leaf")),
            vm.parseJsonAddress(json, ".execute.target"),
            keccak256(vm.parseJsonBytes(json, ".execute.data"))
        );
        assertEq(d, vm.parseJsonBytes32(json, ".execute.digest"), "executeDigest != execute.digest");
        assertEq(d, vm.parseJsonBytes32(json, ".digest"), "execute.digest != digest");
        assertEq(vm.parseJsonUint(json, ".execute.leaf"), vm.parseJsonUint(json, ".leaf"), "execute.leaf");
    }

    /// @dev The Solidity signer, from the same master, reproduces seed, digits, leaf hashes, root,
    /// proof and the signature itself.
    function _checkKeygenAndSigner(string memory json) internal {
        bytes32 master = vm.parseJsonBytes32(json, ".master");
        uint8 h = uint8(vm.parseJsonUint(json, ".height"));
        uint32 leaf = uint32(vm.parseJsonUint(json, ".leaf"));
        bytes32 digest = vm.parseJsonBytes32(json, ".digest");

        HashSigSigner s = new HashSigSigner(master, h);
        assertEq(s.seed(), vm.parseJsonBytes32(json, ".seed"), "seed");

        uint256[] memory digits = vm.parseJsonUintArray(json, ".digits");
        uint8[67] memory mine = s.digits(digest);
        assertEq(digits.length, 67, "digits length");
        for (uint256 i = 0; i < 67; i++) {
            assertEq(digits[i], mine[i], "digit");
        }

        s.build();
        bytes32[] memory leafHashes = vm.parseJsonBytes32Array(json, ".leafHashes");
        assertEq(leafHashes, s.leafHashes(), "leafHashes");
        assertEq(s.root(), vm.parseJsonBytes32(json, ".root"), "root");
        assertEq(s.proofOf(leaf), vm.parseJsonBytes32Array(json, ".proof"), "proof");
        bytes32[67] memory sig = _sig(json);
        bytes32[67] memory mySig = s.signWots(leaf, digest);
        for (uint256 i = 0; i < 67; i++) {
            assertEq(mySig[i], sig[i], "sig word");
        }
    }

    /// @dev The vector's call executes on a PostQuantumCurator placed at `execute.curator` on
    /// `execute.chainId` (epoch-0 vectors only, since a fresh contract starts at epoch 0).
    function _checkEndToEnd(string memory json) internal {
        address at = vm.parseJsonAddress(json, ".execute.curator");
        address target = vm.parseJsonAddress(json, ".execute.target");
        if (vm.parseJsonUint(json, ".execute.epoch") != 0 || at.code.length != 0 || target == address(0)) {
            return;
        }
        uint8 h = uint8(vm.parseJsonUint(json, ".height"));
        uint32 leaf = uint32(vm.parseJsonUint(json, ".leaf"));
        deployCodeTo(
            "PostQuantumCurator.sol:PostQuantumCurator",
            abi.encode(vm.parseJsonBytes32(json, ".root"), vm.parseJsonBytes32(json, ".seed"), h, address(0)),
            at
        );
        vm.chainId(vm.parseJsonUint(json, ".execute.chainId"));
        PostQuantumCurator pq = PostQuantumCurator(at);
        bytes memory data = vm.parseJsonBytes(json, ".execute.data");
        assertEq(
            pq.executeDigest(target, data, leaf), vm.parseJsonBytes32(json, ".digest"), "on-chain digest"
        );
        if (target.code.length == 0) {
            pq.execute(target, data, leaf, _sig(json), vm.parseJsonBytes32Array(json, ".proof"));
            assertTrue(pq.isUsed(leaf));
            console2.log("vector: end-to-end execute on a PostQuantumCurator at execute.curator passed");
        }
    }
}
