// Post-quantum curator signatures: WOTS+-style one-time keys (w = 16) under a Merkle tree, keccak-256 only.
//
// Byte-exact reference: docs/spec/hashsig.md. This is the off-chain signer plus a verifier that mirrors
// contracts/src/libraries/HashSig.sol. The shared vector contracts/test/vectors/hashsig_vector.json
// (written by scripts/gen-hashsig-vector.mjs) proves the two agree.
//
// Stateful scheme: a leaf is a ONE-TIME key. Never sign two different digests with the same leaf, even
// off-chain or for a transaction that never landed. Use the curator contract's `usedCount` as the next leaf.
//
// Imports only from 'viem' (and with `import type` for types) so Node can run it straight from source with
// its built-in type stripping, which the vector generator relies on.
import { bytesToHex, encodeAbiParameters, hexToBytes, keccak256, toBytes } from 'viem';
import type { Address, Hex } from 'viem';

const N = 32;
const W = 16;
const L1 = 64;
const L2 = 3;
const L = L1 + L2;
const LAST_STEP = W - 1; // chain end index: e_i = c_i^15

const TAG_SECRET = 0x00;
const TAG_CHAIN = 0x01;
const TAG_LEAF = 0x02;
const TAG_NODE = 0x03;
const TAG_SEED = 0x05;

// Byte offsets inside the hash inputs (docs/spec/hashsig.md, "Hash functions").
const SK_LEN = 39; //    0x00 | master(32) | uint32 leaf | uint16 i
const CHAIN_LEN = 72; // 0x01 | seed(32) | uint32 leaf | uint16 i | uint8 j | x(32)
const LEAF_LEN = 37 + L * N; // 0x02 | seed(32) | uint32 leaf | e_0 .. e_66  (2,181)
const NODE_LEN = 102; // 0x03 | seed(32) | uint8 level | uint32 k | left(32) | right(32)
const LEAF_ENDS_OFFSET = 37;

const EXECUTE_TYPE =
  'Counterbook.PostQuantumCurator.Execute(uint256 chainId,address curator,uint64 epoch,uint32 leaf,address target,bytes32 dataHash)';

/** Scheme parameters, domain tags and the execute typehash. */
export const HASHSIG = {
  /** Hash output size in bytes (keccak-256, untruncated). */
  N,
  /** Winternitz parameter (4-bit digits). */
  W,
  /** Message digits (256 / 4). */
  L1,
  /** Checksum digits. */
  L2,
  /** Chains per one-time key. */
  L,
  /** Largest checksum: L1 * (W - 1). */
  MAX_CHECKSUM: L1 * (W - 1),
  MIN_HEIGHT: 1,
  MAX_HEIGHT: 20,
  /** Signature body size in bytes (excluding the Merkle proof). */
  SIG_BYTES: L * N,
  TAG_SECRET,
  TAG_CHAIN,
  TAG_LEAF,
  TAG_NODE,
  TAG_SEED,
  EXECUTE_TYPE,
  EXECUTE_TYPEHASH: keccak256(toBytes(EXECUTE_TYPE)),
} as const;

/** A full key set: the public part (root, seed, height) plus every tree level, so leaves can be signed later. */
export type HashSigKeys = {
  root: Hex;
  seed: Hex;
  height: number;
  /** levels[0] = the 2^height leaf hashes, levels[l] = 2^(height - l) nodes, levels[height] = [root]. */
  levels: Hex[][];
};

/** What a verifier needs: the contract's `root`, `seed` and `height`. A `HashSigKeys` works too. */
export type HashSigPublicKey = Pick<HashSigKeys, 'root' | 'seed' | 'height'>;

export type HashSigSignature = {
  /** 67 chain values, `bytes32[67]` on-chain. */
  sig: Hex[];
  /** `height` Merkle siblings from level 0 upwards. */
  proof: Hex[];
};

export type PostQuantumExecuteArgs = {
  chainId: number | bigint;
  /** The PostQuantumCurator contract's address. */
  curator: Address;
  epoch: number | bigint;
  leaf: number;
  target: Address;
  data: Hex;
};

export class HashSigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HashSigError';
  }
}

// ---------------------------------------------------------------- internals

const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;

function toBytes32(value: Hex, what: string): Uint8Array {
  if (typeof value !== 'string' || !BYTES32_RE.test(value)) throw new HashSigError(`${what} must be 0x-prefixed 32-byte hex, got ${String(value)}`);
  return hexToBytes(value);
}

function checkLeaf(leaf: number): void {
  if (!Number.isInteger(leaf) || leaf < 0 || leaf > 0xffffffff) throw new HashSigError(`leaf must be a uint32, got ${leaf}`);
}

function checkHeight(height: number): void {
  if (!Number.isInteger(height) || height < HASHSIG.MIN_HEIGHT || height > HASHSIG.MAX_HEIGHT) {
    throw new HashSigError(`height must be an integer in ${HASHSIG.MIN_HEIGHT}..${HASHSIG.MAX_HEIGHT}, got ${height}`);
  }
}

function writeU32(buf: Uint8Array, off: number, v: number): void {
  buf[off] = (v >>> 24) & 0xff;
  buf[off + 1] = (v >>> 16) & 0xff;
  buf[off + 2] = (v >>> 8) & 0xff;
  buf[off + 3] = v & 0xff;
}

function digitsOf(d: Uint8Array): number[] {
  const out = new Array<number>(L);
  let checksum = 0;
  for (let k = 0; k < N; k++) {
    const byte = d[k]!;
    const hi = byte >>> 4;
    const lo = byte & 0xf;
    out[2 * k] = hi;
    out[2 * k + 1] = lo;
    checksum += 2 * LAST_STEP - hi - lo;
  }
  out[L1] = (checksum >>> 8) & 0xf;
  out[L1 + 1] = (checksum >>> 4) & 0xf;
  out[L1 + 2] = checksum & 0xf;
  return out;
}

/**
 * Preallocated hash inputs for one seed (and optionally one master). The tag and seed bytes are written
 * once; the loops only patch the leaf, indices and chain value, so no per-hash allocation besides
 * keccak's own output.
 */
class HashSigHasher {
  private readonly sk: Uint8Array | undefined;
  private readonly chainBuf = new Uint8Array(CHAIN_LEN);
  private readonly leafBuf = new Uint8Array(LEAF_LEN);
  private readonly nodeBuf = new Uint8Array(NODE_LEN);

  constructor(seed: Uint8Array, master?: Uint8Array) {
    if (master) {
      this.sk = new Uint8Array(SK_LEN);
      this.sk[0] = TAG_SECRET;
      this.sk.set(master, 1);
    }
    this.chainBuf[0] = TAG_CHAIN;
    this.chainBuf.set(seed, 1);
    this.leafBuf[0] = TAG_LEAF;
    this.leafBuf.set(seed, 1);
    this.nodeBuf[0] = TAG_NODE;
    this.nodeBuf.set(seed, 1);
  }

  /** Point the secret, chain and leaf inputs at `leaf`. Call before secret/chain/setEnd/leafHash. */
  setLeaf(leaf: number): void {
    if (this.sk) writeU32(this.sk, 33, leaf);
    writeU32(this.chainBuf, 33, leaf);
    writeU32(this.leafBuf, 33, leaf);
  }

  /** sk(leaf, i) = c_i^0. */
  secret(i: number): Uint8Array {
    const b = this.sk;
    if (!b) throw new HashSigError('no master');
    b[37] = i >>> 8;
    b[38] = i & 0xff;
    return keccak256(b, 'bytes');
  }

  /** Given x = c_i^from, apply F(leaf, i, j, .) for j = from .. to - 1 and return c_i^to. */
  chain(i: number, from: number, to: number, x: Uint8Array): Uint8Array {
    const b = this.chainBuf;
    b[37] = i >>> 8;
    b[38] = i & 0xff;
    for (let j = from; j < to; j++) {
      b[39] = j;
      b.set(x, 40);
      x = keccak256(b, 'bytes');
    }
    return x;
  }

  setEnd(i: number, e: Uint8Array): void {
    this.leafBuf.set(e, LEAF_ENDS_OFFSET + i * N);
  }

  /** leafHash over the 67 chain ends written with setEnd. */
  leafHash(): Uint8Array {
    return keccak256(this.leafBuf, 'bytes');
  }

  /** H(level, k, left, right). */
  node(level: number, k: number, left: Uint8Array, right: Uint8Array): Uint8Array {
    const b = this.nodeBuf;
    b[33] = level;
    writeU32(b, 34, k);
    b.set(left, 38);
    b.set(right, 70);
    return keccak256(b, 'bytes');
  }
}

const sameHex = (a: Hex, b: Hex): boolean => a.toLowerCase() === b.toLowerCase();

// ---------------------------------------------------------------- public API

/** The 67 base-16 digits signed for `digest`: 64 big-endian nibbles, then the 12-bit checksum as 3 nibbles. */
export function hashSigDigits(digest: Hex): number[] {
  return digitsOf(toBytes32(digest, 'digest'));
}

/** Public seed: keccak256(0x05 || master). */
export function deriveHashSigSeed(master: Hex): Hex {
  const m = toBytes32(master, 'master');
  const b = new Uint8Array(1 + N);
  b[0] = TAG_SEED;
  b.set(m, 1);
  return keccak256(b);
}

/**
 * Generate the full key set for `master`: 2^height one-time keys and their Merkle tree. Costs about
 * 2^height * 67 * 16 keccak calls (height 10 is ~1.1M), so keep the result rather than regenerating.
 */
export function hashSigKeygen({ master, height }: { master: Hex; height: number }): HashSigKeys {
  checkHeight(height);
  const m = toBytes32(master, 'master');
  const seed = deriveHashSigSeed(master);
  const h = new HashSigHasher(hexToBytes(seed), m);

  const count = 2 ** height;
  let level: Uint8Array[] = new Array(count);
  for (let leaf = 0; leaf < count; leaf++) {
    h.setLeaf(leaf);
    for (let i = 0; i < L; i++) h.setEnd(i, h.chain(i, 0, LAST_STEP, h.secret(i)));
    level[leaf] = h.leafHash();
  }

  const levels: Hex[][] = [level.map((x) => bytesToHex(x))];
  for (let l = 1; l <= height; l++) {
    const next: Uint8Array[] = new Array(level.length >>> 1);
    for (let k = 0; k < next.length; k++) next[k] = h.node(l, k, level[2 * k]!, level[2 * k + 1]!);
    level = next;
    levels.push(level.map((x) => bytesToHex(x)));
  }
  return { root: levels[height]![0]!, seed, height, levels };
}

/** The `height` Merkle siblings of `leaf`, from level 0 upwards. */
export function hashSigProof(keys: HashSigKeys, leaf: number): Hex[] {
  checkLeaf(leaf);
  if (leaf >= 2 ** keys.height) throw new HashSigError(`leaf ${leaf} out of range for height ${keys.height}`);
  if (keys.levels.length !== keys.height + 1) throw new HashSigError('keys.levels does not match keys.height');
  const proof: Hex[] = [];
  for (let l = 0; l < keys.height; l++) {
    const sibling = keys.levels[l]?.[(leaf >>> l) ^ 1];
    if (!sibling) throw new HashSigError(`keys.levels[${l}] is incomplete`);
    proof.push(sibling);
  }
  return proof;
}

/**
 * Sign `digest` with one-time key `leaf`. The caller owns leaf bookkeeping: never sign twice with a leaf.
 * Throws if `master` does not belong to `keys` (seed or leaf hash mismatch).
 */
export function hashSigSign(keys: HashSigKeys, master: Hex, leaf: number, digest: Hex): HashSigSignature {
  checkHeight(keys.height);
  const m = toBytes32(master, 'master');
  const d = toBytes32(digest, 'digest');
  if (!sameHex(deriveHashSigSeed(master), keys.seed)) throw new HashSigError('master does not match keys.seed');
  const proof = hashSigProof(keys, leaf);

  const h = new HashSigHasher(toBytes32(keys.seed, 'seed'), m);
  h.setLeaf(leaf);
  const digits = digitsOf(d);
  const sig: Hex[] = new Array(L);
  for (let i = 0; i < L; i++) {
    const b = digits[i]!;
    const s = h.chain(i, 0, b, h.secret(i));
    sig[i] = bytesToHex(s);
    h.setEnd(i, h.chain(i, b, LAST_STEP, s));
  }
  if (!sameHex(bytesToHex(h.leafHash()), keys.levels[0]![leaf]!)) {
    throw new HashSigError(`leaf hash ${leaf} does not match keys.levels[0]: wrong master or corrupted keys`);
  }
  return { sig, proof };
}

/**
 * Recompute the Merkle root from a signature (verifier side, mirrors HashSig.sol). The caller compares the
 * result with the stored root and enforces `leaf < 2^height` and `proof.length == height`.
 */
export function hashSigComputeRoot(seed: Hex, leaf: number, digest: Hex, sig: readonly Hex[], proof: readonly Hex[]): Hex {
  checkLeaf(leaf);
  if (sig.length !== L) throw new HashSigError(`sig must have ${L} elements, got ${sig.length}`);
  if (proof.length > 0xff) throw new HashSigError(`proof too long: ${proof.length}`);
  const digits = digitsOf(toBytes32(digest, 'digest'));
  const h = new HashSigHasher(toBytes32(seed, 'seed'));
  h.setLeaf(leaf);
  for (let i = 0; i < L; i++) h.setEnd(i, h.chain(i, digits[i]!, LAST_STEP, toBytes32(sig[i]!, `sig[${i}]`)));

  let node = h.leafHash();
  let idx = leaf;
  for (let l = 0; l < proof.length; l++) {
    const sibling = toBytes32(proof[l]!, `proof[${l}]`);
    node = (idx & 1) === 0 ? h.node(l + 1, idx >>> 1, node, sibling) : h.node(l + 1, idx >>> 1, sibling, node);
    idx >>>= 1;
  }
  return bytesToHex(node);
}

/** Full check as the contract does it: height and leaf range, proof length, then root equality. Never throws. */
export function hashSigVerify(pub: HashSigPublicKey, leaf: number, digest: Hex, signature: HashSigSignature): boolean {
  try {
    checkHeight(pub.height);
    checkLeaf(leaf);
    if (leaf >= 2 ** pub.height || signature.proof.length !== pub.height) return false;
    return sameHex(hashSigComputeRoot(pub.seed, leaf, digest, signature.sig, signature.proof), pub.root);
  } catch {
    return false;
  }
}

/**
 * keccak256(abi.encode(EXECUTE_TYPEHASH, chainId, curator, epoch, leaf, target, keccak256(data))): what the
 * curator key signs for `PostQuantumCurator.execute(target, data, leaf, sig, proof)`.
 */
export function postQuantumExecuteDigest({ chainId, curator, epoch, leaf, target, data }: PostQuantumExecuteArgs): Hex {
  checkLeaf(leaf);
  return keccak256(
    encodeAbiParameters(
      [
        { type: 'bytes32' },
        { type: 'uint256' },
        { type: 'address' },
        { type: 'uint64' },
        { type: 'uint32' },
        { type: 'address' },
        { type: 'bytes32' },
      ],
      [HASHSIG.EXECUTE_TYPEHASH, BigInt(chainId), curator, BigInt(epoch), leaf, target, keccak256(data)],
    ),
  );
}

/**
 * Digest and sign one curator call. Returns the `execute(target, data, leaf, sig, proof)` arguments.
 * Same one-time rule: `leaf` must be fresh (the contract's `usedCount`).
 */
export function signPostQuantumExecute(
  keys: HashSigKeys,
  master: Hex,
  args: PostQuantumExecuteArgs,
): { digest: Hex; target: Address; data: Hex; leaf: number; sig: Hex[]; proof: Hex[] } {
  const digest = postQuantumExecuteDigest(args);
  const { sig, proof } = hashSigSign(keys, master, args.leaf, digest);
  return { digest, target: args.target, data: args.data, leaf: args.leaf, sig, proof };
}
