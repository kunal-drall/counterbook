// The local devnet's post-quantum curator key: a PUBLIC test secret, so anyone can reproduce the walkthrough.
// Never use it for anything of value. devnet.mjs passes its root to Devnet.s.sol (PQ_ROOT / PQ_SEED /
// PQ_HEIGHT), which deploys a PostQuantumCurator as the vault's curator; scenario.mjs signs with it.
//
// Keygen at height 10 is about a million keccak calls (a few seconds), so the tree is cached in the state
// directory, keyed by the master and height.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { keccak256, toBytes } from 'viem';
import { hashSigKeygen } from '@counterbook/sdk';
import { STATE_DIR, ensureStateDir } from './common.mjs';

/** keccak256("counterbook-devnet-curator-hashsig"): public, devnet only. */
export const DEVNET_PQ_MASTER = keccak256(toBytes('counterbook-devnet-curator-hashsig'));
export const DEVNET_PQ_HEIGHT = 10;

let memo = null;

/** The devnet curator's hash-based key tree ({ root, seed, height, levels }), from cache when possible. */
export function devnetCuratorKeys() {
  if (memo) return memo;
  ensureStateDir();
  const file = join(STATE_DIR, `pq-keys-h${DEVNET_PQ_HEIGHT}.json`);
  if (existsSync(file)) {
    try {
      const k = JSON.parse(readFileSync(file, 'utf8'));
      if (k.master === DEVNET_PQ_MASTER && k.keys?.height === DEVNET_PQ_HEIGHT) return (memo = k.keys);
    } catch {
      // regenerate below
    }
  }
  memo = hashSigKeygen({ master: DEVNET_PQ_MASTER, height: DEVNET_PQ_HEIGHT });
  writeFileSync(file, JSON.stringify({ master: DEVNET_PQ_MASTER, keys: memo }));
  return memo;
}
