import { hyperEvm as viemHyperEvm, hyperliquidEvmTestnet } from 'viem/chains';

/**
 * HyperEVM mainnet (chain 999). Re-exported from viem 2.58 (`viem/chains` -> `hyperEvm`):
 * rpc https://rpc.hyperliquid.xyz/evm, explorer https://hyperevmscan.io, native HYPE (18 decimals),
 * multicall3 at 0xcA11bde05977b3631167028862bE2a173976CA11.
 */
export const hyperEvm = viemHyperEvm;

/**
 * HyperEVM testnet (chain 998). Re-exported from viem 2.58 (`hyperliquidEvmTestnet`):
 * rpc https://rpc.hyperliquid-testnet.xyz/evm, native HYPE (18 decimals).
 * viem defines no block explorer for it and no official testnet EVM explorer is listed in the
 * Hyperliquid docs, so `blockExplorers` is undefined.
 */
export const hyperEvmTestnet = hyperliquidEvmTestnet;

export const SUPPORTED_CHAIN_IDS = [999, 998] as const;
export type SupportedChainId = (typeof SUPPORTED_CHAIN_IDS)[number];

export function isSupportedChainId(chainId: number): chainId is SupportedChainId {
  return chainId === 999 || chainId === 998;
}
