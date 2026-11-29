// viem clients and contract handles for the local devnet. Transactions are sent with
// `eth_sendTransaction` from anvil's unlocked dev accounts, so no private key is handled here.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createPublicClient, createWalletClient, defineChain, http, parseAbi } from 'viem';
import { ADDR, CHAIN_ID, ROOT, RPC_URL, rpc } from './common.mjs';

export const devnetChain = defineChain({
  id: CHAIN_ID,
  name: 'Counterbook local devnet (anvil, chain 999)',
  nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
  contracts: { multicall3: { address: ADDR.multicall3 } },
});

export const publicClient = createPublicClient({ chain: devnetChain, transport: http(RPC_URL, { batch: { wait: 4 } }), pollingInterval: 250 });

const wallets = new Map();
/** Wallet client for an anvil dev account (anvil signs; the account is unlocked by default). */
export function walletFor(address) {
  let w = wallets.get(address);
  if (!w) {
    w = createWalletClient({ chain: devnetChain, transport: http(RPC_URL), account: address });
    wallets.set(address, w);
  }
  return w;
}

export async function devAccounts() {
  return rpc('eth_accounts');
}

export const mockUsdcAbi = parseAbi([
  'function mint(address to, uint256 amount)',
  'function balanceOf(address) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);

export const hypeSystemAbi = parseAbi([
  'function count() view returns (uint256)',
  'function creditAt(uint256 i) view returns (address from, uint256 amount, uint64 blockNumber)',
]);

export const cdwAbi = parseAbi([
  'function deposit(uint256 amount, uint32 destinationDex)',
  'function count() view returns (uint256)',
  'function depositAt(uint256 i) view returns (address from, uint256 amount, uint32 dex, uint64 blockNumber)',
]);

export const coreWriterAbi = parseAbi(['function sendRawAction(bytes data)', 'event RawAction(address indexed user, bytes data)']);

export const poolSwapTestAbi = [
  {
    type: 'function',
    name: 'swap',
    stateMutability: 'payable',
    inputs: [
      {
        name: 'key',
        type: 'tuple',
        components: [
          { name: 'currency0', type: 'address' },
          { name: 'currency1', type: 'address' },
          { name: 'fee', type: 'uint24' },
          { name: 'tickSpacing', type: 'int24' },
          { name: 'hooks', type: 'address' },
        ],
      },
      {
        name: 'params',
        type: 'tuple',
        components: [
          { name: 'zeroForOne', type: 'bool' },
          { name: 'amountSpecified', type: 'int256' },
          { name: 'sqrtPriceLimitX96', type: 'uint160' },
        ],
      },
      {
        name: 'testSettings',
        type: 'tuple',
        components: [
          { name: 'takeClaims', type: 'bool' },
          { name: 'settleUsingBurn', type: 'bool' },
        ],
      },
      { name: 'hookData', type: 'bytes' },
    ],
    outputs: [{ name: 'delta', type: 'int256' }],
  },
];

/** PoolManager Swap event (v4-core IPoolManager). */
export const poolManagerEventsAbi = parseAbi([
  'event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)',
]);

/**
 * Canonical Multicall3 creation code, taken from the workspace's viem (it ships it for deployless
 * multicall). viem's `multicall` and wagmi's `useReadContracts` call 0xcA11...CA11, which anvil
 * doesn't have.
 */
export function multicall3CreationCode() {
  const req = createRequire(join(ROOT, 'packages', 'sdk', 'package.json'));
  const viemEntry = req.resolve('viem');
  let dir = dirname(viemEntry);
  while (!dir.endsWith('/viem') && dir !== '/') dir = dirname(dir);
  const src = readFileSync(join(dir, '_esm', 'constants', 'contracts.js'), 'utf8');
  const m = src.match(/multicall3Bytecode\s*=\s*'(0x[0-9a-fA-F]+)'/);
  if (!m) throw new Error('multicall3Bytecode not found in viem');
  return m[1];
}
