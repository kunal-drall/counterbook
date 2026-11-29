import type { Address, Hex } from 'viem';
import { localDevnetChainId } from './devnet';
import { CORE_EXPLORER_URL } from './network';

/**
 * HyperEVM explorer base URL per chain. Mainnet: hyperevmscan.io (listed in the Hyperliquid docs,
 * "HyperEVM Tools"; viem's chain definition uses it too). Testnet: no official EVM explorer is
 * listed and none was verified, so links for 998 are `null` (show the raw hash instead).
 */
export const EVM_EXPLORER_URL: Record<number, string | null> = {
  999: 'https://hyperevmscan.io',
  998: null,
};

/** HyperEVM transaction link (default chain 999). `null` when the chain has no verified explorer. */
function txUrl(hash: Hex, chainId?: 999): string;
function txUrl(hash: Hex, chainId: number): string | null;
function txUrl(hash: Hex, chainId: number = 999): string | null {
  // Dev-only local devnet: its transactions are on no public explorer.
  if (localDevnetChainId() === chainId) return null;
  const base = EVM_EXPLORER_URL[chainId];
  return base ? `${base}/tx/${hash}` : null;
}

/** HyperEVM address link (default chain 999). `null` when the chain has no verified explorer. */
function addressUrl(address: Address, chainId?: 999): string;
function addressUrl(address: Address, chainId: number): string | null;
function addressUrl(address: Address, chainId: number = 999): string | null {
  if (localDevnetChainId() === chainId) return null;
  const base = EVM_EXPLORER_URL[chainId];
  return base ? `${base}/address/${address}` : null;
}

/** HyperCore explorer link for an account (e.g. the CoreAgent): app.hyperliquid.xyz/explorer/address/<addr>. */
function coreAddressUrl(address: Address, chainId: number = 999): string {
  const base = chainId === 998 ? CORE_EXPLORER_URL[998] : CORE_EXPLORER_URL[999];
  return `${base}/address/${address}`;
}

/** HyperCore explorer link for an L1 transaction hash (e.g. `UserFill.hash`). */
function coreTxUrl(hash: string, chainId: number = 999): string {
  const base = chainId === 998 ? CORE_EXPLORER_URL[998] : CORE_EXPLORER_URL[999];
  return `${base}/tx/${hash}`;
}

/** Explorer link helpers. URL patterns verified to load (HTTP 200) on 2026-11-28. */
export const explorer = { txUrl, addressUrl, coreAddressUrl, coreTxUrl };
