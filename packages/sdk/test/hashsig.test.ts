import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { concat, encodeAbiParameters, encodeFunctionData, getAddress, keccak256, numberToHex, size, toBytes, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  counterbookVaultAbi,
  deriveHashSigSeed,
  HASHSIG,
  HashSigError,
  hashSigComputeRoot,
  hashSigDigits,
  hashSigKeygen,
  hashSigProof,
  hashSigSign,
  hashSigVerify,
  postQuantumExecuteDigest,
  signPostQuantumExecute,
  type HashSigKeys,
  type PostQuantumExecuteArgs,
} from '../src';

const here = dirname(fileURLToPath(import.meta.url));
const VECTOR = resolve(here, '../../../contracts/test/vectors/hashsig_vector.json');

const MASTER = keccak256(toBytes('counterbook-hashsig-test'));
const ZERO = `0x${'00'.repeat(32)}` as Hex;
const ONES = `0x${'ff'.repeat(32)}` as Hex;
const msg = (s: string): Hex => keccak256(toBytes(s));

/** Flip the lowest bit of the last byte of a 32-byte hex word. */
const flip = (x: Hex): Hex => {
  const b = toBytes(x);
  b[31] = b[31]! ^ 1;
  return `0x${Buffer.from(b).toString('hex')}` as Hex;
};

// Slow reference built directly from the spec's hash table with concat (no shared buffers or offsets), so
// the fast implementation's byte layout is checked against an independent encoding.
const u8 = (v: number) => numberToHex(v, { size: 1 });
const u16 = (v: number) => numberToHex(v, { size: 2 });
const u32 = (v: number) => numberToHex(v, { size: 4 });
const ref = {
  seedInput: (master: Hex) => concat(['0x05', master]),
  skInput: (master: Hex, leaf: number, i: number) => concat(['0x00', master, u32(leaf), u16(i)]),
  fInput: (seed: Hex, leaf: number, i: number, j: number, x: Hex) => concat(['0x01', seed, u32(leaf), u16(i), u8(j), x]),
  leafInput: (seed: Hex, leaf: number, ends: Hex[]) => concat(['0x02', seed, u32(leaf), ...ends]),
  nodeInput: (seed: Hex, level: number, k: number, l: Hex, r: Hex) => concat(['0x03', seed, u8(level), u32(k), l, r]),
  chain(seed: Hex, leaf: number, i: number, from: number, to: number, x: Hex): Hex {
    for (let j = from; j < to; j++) x = keccak256(ref.fInput(seed, leaf, i, j, x));
    return x;
  },
  /** Spec formula: b_k = (d >> (252 - 4k)) & 0xF, then the checksum nibbles. */
  digits(d: Hex): number[] {
    const n = BigInt(d);
    const b = Array.from({ length: 64 }, (_, k) => Number((n >> BigInt(252 - 4 * k)) & 0xfn));
    const c = b.reduce((acc, x) => acc + (15 - x), 0);
    return [...b, (c >> 8) & 0xf, (c >> 4) & 0xf, c & 0xf];
  },
  keygen(master: Hex, height: number) {
    const seed = keccak256(ref.seedInput(master));
    let level = Array.from({ length: 2 ** height }, (_, leaf) =>
      keccak256(
        ref.leafInput(
          seed,
          leaf,
          Array.from({ length: 67 }, (_, i) => ref.chain(seed, leaf, i, 0, 15, keccak256(ref.skInput(master, leaf, i)))),
        ),
      ),
    );
    const levels = [level];
    for (let l = 1; l <= height; l++) {
      level = Array.from({ length: level.length / 2 }, (_, k) => keccak256(ref.nodeInput(seed, l, k, level[2 * k]!, level[2 * k + 1]!)));
      levels.push(level);
    }
    return { seed, root: level[0]!, levels };
  },
};

const checksumOf = (digits: number[]) => (digits[64]! << 8) | (digits[65]! << 4) | digits[66]!;

describe('HASHSIG constants', () => {
  it('matches the spec parameters', () => {
    expect([HASHSIG.N, HASHSIG.W, HASHSIG.L1, HASHSIG.L2, HASHSIG.L]).toEqual([32, 16, 64, 3, 67]);
    expect(HASHSIG.MAX_CHECKSUM).toBe(960);
    expect(HASHSIG.SIG_BYTES).toBe(2144);
    expect([HASHSIG.TAG_SECRET, HASHSIG.TAG_CHAIN, HASHSIG.TAG_LEAF, HASHSIG.TAG_NODE, HASHSIG.TAG_SEED]).toEqual([0, 1, 2, 3, 5]);
    expect([HASHSIG.MIN_HEIGHT, HASHSIG.MAX_HEIGHT]).toEqual([1, 20]);
  });

  it('EXECUTE_TYPEHASH is keccak256 of the spec type string', () => {
    expect(HASHSIG.EXECUTE_TYPEHASH).toBe(
      keccak256(
        toBytes(
          'Counterbook.PostQuantumCurator.Execute(uint256 chainId,address curator,uint64 epoch,uint32 leaf,address target,bytes32 dataHash)',
        ),
      ),
    );
    expect(HASHSIG.EXECUTE_TYPEHASH).toBe('0x626e40af56073c37b87265cc2f0bc777cf04d7f791da1acc2fb30bc1a59b785b');
  });

  it('reference hash inputs have the spec byte lengths', () => {
    expect(size(ref.seedInput(ZERO))).toBe(33);
    expect(size(ref.skInput(ZERO, 0, 0))).toBe(39);
    expect(size(ref.fInput(ZERO, 0, 0, 0, ZERO))).toBe(72);
    expect(size(ref.leafInput(ZERO, 0, Array(67).fill(ZERO)))).toBe(2181);
    expect(size(ref.nodeInput(ZERO, 0, 0, ZERO, ZERO))).toBe(102);
  });
});

describe('hashSigDigits', () => {
  it('digest 0x00..00: all message digits 0, checksum 960 = [3, 12, 0]', () => {
    const d = hashSigDigits(ZERO);
    expect(d).toHaveLength(67);
    expect(d.slice(0, 64).every((x) => x === 0)).toBe(true);
    expect(checksumOf(d)).toBe(960);
    expect(d.slice(64)).toEqual([3, 12, 0]);
  });

  it('digest 0xff..ff: all message digits 15, checksum 0', () => {
    const d = hashSigDigits(ONES);
    expect(d.slice(0, 64).every((x) => x === 15)).toBe(true);
    expect(checksumOf(d)).toBe(0);
    expect(d.slice(64)).toEqual([0, 0, 0]);
  });

  it('b_0 is the high nibble of byte 0 (big-endian nibbles)', () => {
    const d = hashSigDigits(`0xf1${'00'.repeat(30)}2e`);
    expect(d.slice(0, 2)).toEqual([15, 1]);
    expect(d.slice(62, 64)).toEqual([2, 14]);
    expect(checksumOf(d)).toBe(960 - 15 - 1 - 2 - 14);
  });

  it('0x0123..ef repeated has checksum 480 = [1, 14, 0]', () => {
    const d = hashSigDigits(`0x${'0123456789abcdef'.repeat(4)}`);
    expect(d.slice(0, 16)).toEqual([...Array(16).keys()]);
    expect(checksumOf(d)).toBe(480);
    expect(d.slice(64)).toEqual([1, 14, 0]);
  });

  it('matches the spec shift formula on random digests', () => {
    for (let n = 0; n < 50; n++) {
      const digest = msg(`digits-${n}`);
      const d = hashSigDigits(digest);
      expect(d).toEqual(ref.digits(digest));
      expect(checksumOf(d)).toBe(d.slice(0, 64).reduce((a, x) => a + 15 - x, 0));
      expect(d.every((x) => Number.isInteger(x) && x >= 0 && x <= 15)).toBe(true);
    }
  });

  it('rejects anything but 32-byte hex', () => {
    expect(() => hashSigDigits('0x1234')).toThrow(HashSigError);
    expect(() => hashSigDigits(`0x${'00'.repeat(33)}`)).toThrow(HashSigError);
    expect(() => hashSigDigits(`0x${'zz'.repeat(32)}` as Hex)).toThrow(HashSigError);
    expect(() => hashSigDigits('00'.repeat(32) as Hex)).toThrow(HashSigError);
  });
});

describe('hashSigKeygen', () => {
  it('matches the slow spec reference byte for byte (height 2)', () => {
    const keys = hashSigKeygen({ master: MASTER, height: 2 });
    const want = ref.keygen(MASTER, 2);
    expect(keys.seed).toBe(want.seed);
    expect(keys.levels).toEqual(want.levels);
    expect(keys.root).toBe(want.root);
  });

  it('seed = keccak256(0x05 || master)', () => {
    expect(deriveHashSigSeed(MASTER)).toBe(keccak256(concat(['0x05', MASTER])));
  });

  it('returns height + 1 levels shrinking to [root]', () => {
    const keys = hashSigKeygen({ master: MASTER, height: 3 });
    expect(keys.height).toBe(3);
    expect(keys.levels.map((l) => l.length)).toEqual([8, 4, 2, 1]);
    expect(keys.levels[3]).toEqual([keys.root]);
    for (const level of keys.levels) for (const x of level) expect(x).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it('is deterministic and master-specific', () => {
    const a = hashSigKeygen({ master: MASTER, height: 2 });
    expect(hashSigKeygen({ master: MASTER, height: 2 })).toEqual(a);
    const b = hashSigKeygen({ master: msg('other master'), height: 2 });
    expect(b.seed).not.toBe(a.seed);
    expect(b.root).not.toBe(a.root);
    // Height changes the root but not the leaves.
    const c = hashSigKeygen({ master: MASTER, height: 3 });
    expect(c.levels[0]!.slice(0, 4)).toEqual(a.levels[0]);
    expect(c.root).not.toBe(a.root);
  });

  it('validates height and master', () => {
    for (const height of [0, 21, 1.5, -1, Number.NaN]) {
      expect(() => hashSigKeygen({ master: MASTER, height })).toThrow(HashSigError);
    }
    expect(() => hashSigKeygen({ master: '0x1234', height: 1 })).toThrow(HashSigError);
  });
});

describe('sign / verify round trips', () => {
  for (const height of [1, 2, 3]) {
    it(`every leaf at height ${height}`, () => {
      const keys = hashSigKeygen({ master: MASTER, height });
      for (let leaf = 0; leaf < 2 ** height; leaf++) {
        const digest = msg(`round-trip-${height}-${leaf}`);
        const s = hashSigSign(keys, MASTER, leaf, digest);
        expect(s.sig).toHaveLength(67);
        expect(s.proof).toHaveLength(height);
        expect(hashSigComputeRoot(keys.seed, leaf, digest, s.sig, s.proof)).toBe(keys.root);
        expect(hashSigVerify(keys, leaf, digest, s)).toBe(true);
        expect(hashSigVerify({ root: keys.root, seed: keys.seed, height }, leaf, digest, s)).toBe(true);
      }
    });
  }

  it('signature matches the slow spec reference', () => {
    const height = 2;
    const leaf = 2;
    const digest = msg('reference-sign');
    const keys = hashSigKeygen({ master: MASTER, height });
    const r = ref.keygen(MASTER, height);
    const digits = ref.digits(digest);
    const s = hashSigSign(keys, MASTER, leaf, digest);
    expect(s.sig).toEqual(digits.map((b, i) => ref.chain(r.seed, leaf, i, 0, b, keccak256(ref.skInput(MASTER, leaf, i)))));
    expect(s.proof).toEqual([r.levels[0]![3], r.levels[1]![0]]);
  });

  it('extreme digests (all digits 0 / all 15) round-trip', () => {
    const keys = hashSigKeygen({ master: MASTER, height: 1 });
    for (const digest of [ZERO, ONES]) {
      const s = hashSigSign(keys, MASTER, 1, digest);
      expect(hashSigVerify(keys, 1, digest, s)).toBe(true);
    }
    // digit 0 means sig_i is the secret itself; digit 15 means sig_i is the chain end.
    const z = hashSigSign(keys, MASTER, 0, ZERO);
    expect(z.sig[0]).toBe(keccak256(ref.skInput(MASTER, 0, 0)));
  });

  it('signing is deterministic', () => {
    const keys = hashSigKeygen({ master: MASTER, height: 2 });
    const digest = msg('det');
    expect(hashSigSign(keys, MASTER, 3, digest)).toEqual(hashSigSign(keys, MASTER, 3, digest));
  });

  it('hashSigProof returns the siblings from level 0 upwards', () => {
    const keys = hashSigKeygen({ master: MASTER, height: 3 });
    expect(hashSigProof(keys, 5)).toEqual([keys.levels[0]![4], keys.levels[1]![3], keys.levels[2]![0]]);
  });
});

describe('tampering fails', () => {
  const height = 3;
  const leaf = 5;
  const keys: HashSigKeys = hashSigKeygen({ master: MASTER, height });
  const digest = msg('tamper');
  const good = hashSigSign(keys, MASTER, leaf, digest);

  it('baseline verifies', () => {
    expect(hashSigVerify(keys, leaf, digest, good)).toBe(true);
  });

  it('a different digest', () => {
    expect(hashSigVerify(keys, leaf, flip(digest), good)).toBe(false);
    expect(hashSigVerify(keys, leaf, msg('another'), good)).toBe(false);
  });

  it('a different leaf index', () => {
    for (let other = 0; other < 2 ** height; other++) {
      if (other !== leaf) expect(hashSigVerify(keys, other, digest, good)).toBe(false);
    }
    // Out of range for the height (even though leaf + 8 has the same low bits).
    expect(hashSigVerify(keys, leaf + 8, digest, good)).toBe(false);
    expect(hashSigVerify(keys, -1, digest, good)).toBe(false);
  });

  it('any single sig element', () => {
    for (let i = 0; i < 67; i++) {
      const sig = [...good.sig];
      sig[i] = flip(sig[i]!);
      expect(hashSigComputeRoot(keys.seed, leaf, digest, sig, good.proof)).not.toBe(keys.root);
      expect(hashSigVerify(keys, leaf, digest, { sig, proof: good.proof })).toBe(false);
    }
  });

  it('swapped or truncated sig elements', () => {
    const swapped = [...good.sig];
    [swapped[0], swapped[1]] = [swapped[1]!, swapped[0]!];
    expect(hashSigVerify(keys, leaf, digest, { sig: swapped, proof: good.proof })).toBe(false);
    expect(hashSigVerify(keys, leaf, digest, { sig: good.sig.slice(0, 66), proof: good.proof })).toBe(false);
  });

  it('any proof element, and a wrong proof length', () => {
    for (let l = 0; l < height; l++) {
      const proof = [...good.proof];
      proof[l] = flip(proof[l]!);
      expect(hashSigVerify(keys, leaf, digest, { sig: good.sig, proof })).toBe(false);
    }
    expect(hashSigVerify(keys, leaf, digest, { sig: good.sig, proof: good.proof.slice(0, -1) })).toBe(false);
    expect(hashSigVerify(keys, leaf, digest, { sig: good.sig, proof: [...good.proof, keys.root] })).toBe(false);
  });

  it('a different seed, root or height', () => {
    expect(hashSigVerify({ ...keys, seed: flip(keys.seed) }, leaf, digest, good)).toBe(false);
    expect(hashSigVerify({ ...keys, root: flip(keys.root) }, leaf, digest, good)).toBe(false);
    expect(hashSigVerify({ ...keys, height: 4 }, leaf, digest, good)).toBe(false);
    expect(hashSigComputeRoot(flip(keys.seed), leaf, digest, good.sig, good.proof)).not.toBe(keys.root);
  });

  it('the checksum blocks advancing a chain to sign a larger digit', () => {
    // Raise one message nibble by 1 and advance that sig element one F step: without the checksum this
    // would be a valid forgery; with it, the checksum digits drop and their chains cannot be reversed.
    const digits = hashSigDigits(digest);
    const k = digits.findIndex((b, i) => i < 64 && b < 15);
    const n = BigInt(digest) + (1n << BigInt(252 - 4 * k));
    const forgedDigest = `0x${n.toString(16).padStart(64, '0')}` as Hex;
    expect(hashSigDigits(forgedDigest)[k]).toBe(digits[k]! + 1);
    const sig = [...good.sig];
    sig[k] = keccak256(ref.fInput(keys.seed, leaf, k, digits[k]!, sig[k]!));
    expect(hashSigVerify(keys, leaf, forgedDigest, { sig, proof: good.proof })).toBe(false);
  });

  it('never throws on malformed input', () => {
    expect(hashSigVerify(keys, leaf, '0x12', good)).toBe(false);
    expect(hashSigVerify(keys, leaf, digest, { sig: [...good.sig.slice(0, 66), '0x00'], proof: good.proof })).toBe(false);
    expect(hashSigVerify({ ...keys, height: 0 }, leaf, digest, good)).toBe(false);
  });
});

describe('signer guards', () => {
  const keys = hashSigKeygen({ master: MASTER, height: 2 });

  it('rejects a master that does not belong to the keys', () => {
    expect(() => hashSigSign(keys, msg('wrong'), 0, msg('x'))).toThrow(/master does not match/);
  });

  it('rejects corrupted keys (leaf hash mismatch)', () => {
    const levels = keys.levels.map((l) => [...l]);
    levels[0]![1] = flip(levels[0]![1]!);
    expect(() => hashSigSign({ ...keys, levels }, MASTER, 1, msg('x'))).toThrow(/leaf hash 1/);
  });

  it('rejects a leaf out of range', () => {
    expect(() => hashSigSign(keys, MASTER, 4, msg('x'))).toThrow(HashSigError);
    expect(() => hashSigSign(keys, MASTER, -1, msg('x'))).toThrow(HashSigError);
    expect(() => hashSigSign(keys, MASTER, 1.5, msg('x'))).toThrow(HashSigError);
  });
});

describe('postQuantumExecuteDigest', () => {
  const base: PostQuantumExecuteArgs = {
    chainId: 999,
    curator: getAddress('0x4c0b000000000000000000000000000000000001'),
    epoch: 0,
    leaf: 5,
    target: getAddress('0x4c0b0000000000000000000000000000000000a1'),
    data: encodeFunctionData({ abi: counterbookVaultAbi, functionName: 'setDepositsPaused', args: [true] }),
  };

  it('is keccak256(abi.encode(TYPEHASH, chainId, curator, epoch, leaf, target, keccak256(data)))', () => {
    const want = keccak256(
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
        [HASHSIG.EXECUTE_TYPEHASH, 999n, base.curator, 0n, 5, base.target, keccak256(base.data)],
      ),
    );
    expect(postQuantumExecuteDigest(base)).toBe(want);
  });

  it('accepts bigint or number for chainId and epoch, and any address casing', () => {
    const d = postQuantumExecuteDigest(base);
    expect(postQuantumExecuteDigest({ ...base, chainId: 999n, epoch: 0n })).toBe(d);
    expect(postQuantumExecuteDigest({ ...base, curator: base.curator.toLowerCase() as Hex })).toBe(d);
  });

  it('changes with every field', () => {
    const d = postQuantumExecuteDigest(base);
    const variants: Partial<PostQuantumExecuteArgs>[] = [
      { chainId: 998 },
      { curator: getAddress('0x4c0b000000000000000000000000000000000002') },
      { epoch: 1 },
      { leaf: 6 },
      { target: getAddress('0x4c0b0000000000000000000000000000000000a2') },
      { data: encodeFunctionData({ abi: counterbookVaultAbi, functionName: 'setDepositsPaused', args: [false] }) },
      { data: '0x' },
    ];
    const seen = new Set([d]);
    for (const v of variants) {
      const x = postQuantumExecuteDigest({ ...base, ...v });
      expect(seen.has(x)).toBe(false);
      seen.add(x);
    }
  });

  it('rejects out-of-range integers', () => {
    expect(() => postQuantumExecuteDigest({ ...base, leaf: 2 ** 32 })).toThrow();
    expect(() => postQuantumExecuteDigest({ ...base, epoch: 2n ** 64n })).toThrow();
  });

  it('signPostQuantumExecute signs the digest with the given leaf', () => {
    const keys = hashSigKeygen({ master: MASTER, height: 3 });
    const out = signPostQuantumExecute(keys, MASTER, base);
    expect(out.digest).toBe(postQuantumExecuteDigest(base));
    expect([out.target, out.data, out.leaf]).toEqual([base.target, base.data, 5]);
    expect(hashSigVerify(keys, 5, out.digest, out)).toBe(true);
  });
});

describe('shared vector (contracts/test/vectors/hashsig_vector.json)', () => {
  // Regenerate with `pnpm --filter @counterbook/sdk gen:hashsig-vector` if the scheme changes on purpose.
  it('exists', () => {
    expect(existsSync(VECTOR)).toBe(true);
  });

  type Vector = {
    master: Hex;
    seed: Hex;
    height: number;
    root: Hex;
    leaf: number;
    digest: Hex;
    sig: Hex[];
    proof: Hex[];
    digits: number[];
    leafHashes: Hex[];
    execute: { chainId: number; curator: Hex; epoch: number; leaf: number; target: Hex; data: Hex; digest: Hex };
  };
  const v = (existsSync(VECTOR) ? JSON.parse(readFileSync(VECTOR, 'utf8')) : {}) as Vector;

  it('has exactly the agreed schema and canonical inputs', () => {
    expect(Object.keys(v)).toEqual(['master', 'seed', 'height', 'root', 'leaf', 'digest', 'sig', 'proof', 'digits', 'leafHashes', 'execute']);
    expect(Object.keys(v.execute)).toEqual(['chainId', 'curator', 'epoch', 'leaf', 'target', 'data', 'digest']);
    expect(v.master).toBe(keccak256(toBytes('counterbook-hashsig-vector')));
    expect([v.height, v.leaf, v.execute.chainId, v.execute.epoch, v.execute.leaf]).toEqual([4, 5, 999, 0, 5]);
    expect(v.execute.curator).toBe(getAddress('0x4c0b000000000000000000000000000000000001'));
    expect(v.execute.target).toBe(getAddress(v.execute.target));
    expect(v.execute.data).toBe(encodeFunctionData({ abi: counterbookVaultAbi, functionName: 'setDepositsPaused', args: [true] }));
    const words = [v.master, v.seed, v.root, v.digest, v.execute.digest, ...v.sig, ...v.proof, ...v.leafHashes];
    for (const w of words) expect(w).toMatch(/^0x[0-9a-f]{64}$/);
    expect(v.execute.data).toMatch(/^0x[0-9a-f]*$/);
    expect([v.sig.length, v.proof.length, v.digits.length, v.leafHashes.length]).toEqual([67, 4, 67, 16]);
  });

  it('still matches what the code generates', () => {
    const keys = hashSigKeygen({ master: v.master, height: v.height });
    expect(keys.seed).toBe(v.seed);
    expect(keys.root).toBe(v.root);
    expect(keys.levels[0]).toEqual(v.leafHashes);
    const { digest: executeDigest, ...executeArgs } = v.execute;
    const digest = postQuantumExecuteDigest(executeArgs);
    expect(digest).toBe(executeDigest);
    expect(digest).toBe(v.digest);
    expect(hashSigDigits(v.digest)).toEqual(v.digits);
    expect(hashSigSign(keys, v.master, v.leaf, v.digest)).toEqual({ sig: v.sig, proof: v.proof });
    expect(hashSigComputeRoot(v.seed, v.leaf, v.digest, v.sig, v.proof)).toBe(v.root);
    expect(hashSigVerify({ root: v.root, seed: v.seed, height: v.height }, v.leaf, v.digest, v)).toBe(true);
  });
});
