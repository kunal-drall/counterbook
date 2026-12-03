// Shared constants and helpers for the local devnet scripts (devnet.mjs, hypercore.mjs, scenario.mjs,
// capture.mjs). Everything here talks to a local anvil only; the one public endpoint used is the
// HyperEVM mainnet RPC / HyperCore info API that the mirror reads prices from.
import { existsSync, mkdirSync, readFileSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeAbiParameters, keccak256, numberToHex, pad, toHex } from 'viem';

export const DEVNET_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
export const ROOT = join(DEVNET_DIR, '..', '..');
export const STATE_DIR = join(DEVNET_DIR, '.state');
export const CONTRACTS_DIR = join(ROOT, 'contracts');
export const WEB_DIR = join(ROOT, 'apps', 'web');
export const LOCAL_RECORD = join(ROOT, 'packages', 'sdk', 'src', 'deployments', 'local.json');
export const COMMITTED_DEPLOYMENT_FILES = [
  'packages/sdk/src/deployments/998.json',
  'packages/sdk/src/deployments/999.json',
  'contracts/deployments',
];

export const CHAIN_ID = 999;
export const ANVIL_HOST = '127.0.0.1';
export const ANVIL_PORT = Number(process.env.DEVNET_ANVIL_PORT ?? 8545);
export const RPC_URL = process.env.DEVNET_RPC_URL ?? `http://${ANVIL_HOST}:${ANVIL_PORT}`;
export const INFO_PORT = Number(process.env.DEVNET_INFO_PORT ?? 8547);
export const INFO_URL = process.env.DEVNET_INFO_URL ?? `http://${ANVIL_HOST}:${INFO_PORT}/info`;
export const APP_PORT = Number(process.env.DEVNET_APP_PORT ?? 3105);
export const APP_URL = `http://localhost:${APP_PORT}`;
/** anvil's flags (devnet.mjs; hosted.mjs starts the baked chain with the same ones plus --load-state). */
export const ANVIL_ARGS = [
  '--host', ANVIL_HOST,
  '--port', String(ANVIL_PORT),
  '--chain-id', String(CHAIN_ID),
  '--block-time', '1',
  '--gas-limit', '100000000',
  '--hardfork', 'cancun',
  '--accounts', '10',
  '--balance', '100000',
];
export const MAINNET_RPC_URL = process.env.MAINNET_RPC_URL ?? 'https://rpc.hyperliquid.xyz/evm';
export const MAINNET_INFO_URL = process.env.MAINNET_INFO_URL ?? 'https://api.hyperliquid.xyz/info';

/** HyperEVM system addresses and the mainnet token / bridge addresses the mocks sit at. */
export const ADDR = {
  spotBalance: '0x0000000000000000000000000000000000000801',
  oraclePx: '0x0000000000000000000000000000000000000807',
  spotPx: '0x0000000000000000000000000000000000000808',
  bbo: '0x000000000000000000000000000000000000080e',
  coreUserExists: '0x0000000000000000000000000000000000000810',
  coreWriter: '0x3333333333333333333333333333333333333333',
  hypeSystem: '0x2222222222222222222222222222222222222222',
  usdc: '0xb88339CB7199b77E23DB6E890353E22632Ba630f',
  coreDepositWallet: '0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24',
  multicall3: '0xcA11bde05977b3631167028862bE2a173976CA11',
};

/** Mainnet HYPE/USDC mandate constants (contracts/script/DeployConfig.sol mainnetMandate). */
export const MANDATE = {
  spotIndex: 107,
  spotAsset: 10107,
  perpIndex: 159,
  coin: '@107',
  tokenBase: 150,
  tokenQuote: 0,
  szDecimals: 2,
  weiDecimals: 8,
};

/** Indices into anvil's default dev accounts (anvil signs for them; no key ever leaves anvil). */
export const ROLE = { deployer: 0, curator: 1, protocol: 2, alice: 3, trader: 4, uiWallet: 5, coreSystem: 9 };

export function ensureStateDir() {
  if (!existsSync(STATE_DIR)) mkdirSync(STATE_DIR, { recursive: true });
  return STATE_DIR;
}

export function readRecord() {
  if (!existsSync(LOCAL_RECORD)) throw new Error(`${LOCAL_RECORD} not found: start the devnet first (pnpm devnet)`);
  return JSON.parse(readFileSync(LOCAL_RECORD, 'utf8'));
}

/** Sets the dev-only SDK overrides for this process so getDeployment(999) returns the local record. */
export function applySdkDevnetEnv(record = readRecord()) {
  process.env.NEXT_PUBLIC_LOCAL_DEVNET = '1';
  process.env.NEXT_PUBLIC_LOCAL_DEVNET_DEPLOYMENT = JSON.stringify(record);
  process.env.NEXT_PUBLIC_RPC_URL_999 = RPC_URL;
  process.env.NEXT_PUBLIC_HL_INFO_URL_999 = INFO_URL;
  return record;
}

// ------------------------------------------------------------------ raw JSON-RPC

let rpcId = 0;
export async function rpc(method, params = [], url = RPC_URL) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  });
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
}

export async function rpcUp(url = RPC_URL) {
  try {
    await rpc('eth_chainId', [], url);
    return true;
  } catch {
    return false;
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ mock storage layout
// Slots verified with `forge inspect test/utils/Mocks.sol:<Mock> storageLayout`: every precompile mock
// has `uint8 mode` at slot 0 and its mapping(s) from slot 1.

const word = (v) => pad(toHex(v), { size: 32 });
const mapSlot = (keyType, key, slot) =>
  keccak256(encodeAbiParameters([{ type: keyType }, { type: 'uint256' }], [key, BigInt(slot)]));

export const slots = {
  bid: (asset) => mapSlot('uint32', asset, 1),
  ask: (asset) => mapSlot('uint32', asset, 2),
  px: (index) => mapSlot('uint32', index, 1),
  exists: (user) => mapSlot('address', user, 1),
  /** SpotBalanceMock.bal[user][token]: struct {uint64 total; uint64 hold; uint64 entryNtl} in one slot. */
  balance: (user, token) =>
    keccak256(encodeAbiParameters([{ type: 'uint256' }, { type: 'bytes32' }], [BigInt(token), mapSlot('address', user, 1)])),
};

export function packBalance(total, hold, entryNtl = 0n) {
  return word(BigInt(total) | (BigInt(hold) << 64n) | (BigInt(entryNtl) << 128n));
}

export async function setStorage(address, slot, value) {
  await rpc('anvil_setStorageAt', [address, slot, typeof value === 'string' ? value : word(BigInt(value))]);
}

export { numberToHex, word };

// ------------------------------------------------------------------ logging

export function makeLogger(name, file) {
  const path = file ? join(ensureStateDir(), file) : null;
  const stamp = () => new Date().toISOString().slice(11, 19);
  return {
    info(msg) {
      const line = `${stamp()} [${name}] ${msg}`;
      console.log(line);
      if (path) appendFileSync(path, `${line}\n`);
    },
    file(msg) {
      if (path) appendFileSync(path, `${stamp()} [${name}] ${msg}\n`);
    },
    warn(msg) {
      const line = `${stamp()} [${name}] warning: ${msg}`;
      console.warn(line);
      if (path) appendFileSync(path, `${line}\n`);
    },
  };
}
