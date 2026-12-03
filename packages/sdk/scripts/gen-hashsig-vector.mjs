#!/usr/bin/env node
// Generate the shared hash-based signature vector that proves the SDK signer and the Solidity verifier agree.
//   Writes contracts/test/vectors/hashsig_vector.json (spec: docs/spec/hashsig.md)
// Run: pnpm --filter @counterbook/sdk gen:hashsig-vector
//   or node --no-warnings packages/sdk/scripts/gen-hashsig-vector.mjs
// Needs Node 22.18+, which loads src/hashsig.ts straight from source with its built-in type stripping.
// test/hashsig.test.ts recomputes every field from the file's inputs, so a stale vector fails the SDK tests.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeFunctionData, getAddress, keccak256, toBytes } from 'viem';
import { counterbookVaultAbi } from '../src/abis/counterbookVault.ts';
import {
  deriveHashSigSeed,
  hashSigComputeRoot,
  hashSigDigits,
  hashSigKeygen,
  hashSigSign,
  hashSigVerify,
  postQuantumExecuteDigest,
} from '../src/hashsig.ts';

const here = dirname(fileURLToPath(import.meta.url));
const dest = resolve(here, '..', '..', '..', 'contracts', 'test', 'vectors', 'hashsig_vector.json');

const HEIGHT = 4;
const LEAF = 5;
const master = keccak256(toBytes('counterbook-hashsig-vector'));
const execute = {
  chainId: 999,
  curator: getAddress('0x4c0b000000000000000000000000000000000001'),
  epoch: 0,
  leaf: LEAF,
  target: getAddress('0x4c0b0000000000000000000000000000000000a1'),
  data: encodeFunctionData({ abi: counterbookVaultAbi, functionName: 'setDepositsPaused', args: [true] }),
};

const keys = hashSigKeygen({ master, height: HEIGHT });
const digest = postQuantumExecuteDigest(execute);
const { sig, proof } = hashSigSign(keys, master, LEAF, digest);

// Self-checks before writing anything.
const fail = (msg) => {
  console.error(`gen-hashsig-vector: ${msg}`);
  process.exit(1);
};
if (keys.seed !== deriveHashSigSeed(master)) fail('seed mismatch');
if (!hashSigVerify(keys, LEAF, digest, { sig, proof })) fail('signature does not verify');
if (hashSigComputeRoot(keys.seed, LEAF, digest, sig, proof) !== keys.root) fail('computed root mismatch');
if (sig.length !== 67 || proof.length !== HEIGHT || keys.levels[0].length !== 2 ** HEIGHT) fail('bad lengths');

const vector = {
  master,
  seed: keys.seed,
  height: HEIGHT,
  root: keys.root,
  leaf: LEAF,
  digest,
  sig,
  proof,
  digits: hashSigDigits(digest),
  leafHashes: keys.levels[0],
  execute: { ...execute, digest },
};

mkdirSync(dirname(dest), { recursive: true });
writeFileSync(dest, `${JSON.stringify(vector, null, 2)}\n`);
console.log(`wrote ${dest}\n  root   ${keys.root}\n  digest ${digest}`);
