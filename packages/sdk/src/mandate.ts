import { zeroAddress, type Address } from 'viem';
import { ADDRESSES, ADDRESSES_TESTNET } from './addresses';

export interface MandateToken {
  symbol: string;
  /** EVM address; `zeroAddress` for native HYPE (v4 currency0). */
  address: Address;
  evmDecimals: number;
  /** HyperCore token index (spotMeta `tokens[].index`). */
  coreToken: number;
  /** HyperCore wei decimals (spotMeta `weiDecimals`): Core balances are in these units. */
  weiDecimals: number;
  /** HyperCore size decimals (spotMeta `szDecimals`); only meaningful for the base token. */
  szDecimals?: number;
}

export interface Mandate {
  /** Index of the spot pair in spotMeta `universe` (HYPE/USDC = 107 on mainnet). */
  spotIndex: number;
  /** Spot asset id for orders and the BBO precompile: 10000 + spotIndex. */
  spotAsset: number;
  /** Perp index in `meta` (basis sanity check against the perp oracle). */
  perpIndex: number;
  /** Info API / WebSocket coin name for the spot pair, e.g. '@107'. */
  coin: string;
  /** Info API coin name for the perp. */
  perpCoin: string;
  base: MandateToken & { szDecimals: number };
  quote: MandateToken;
}

/**
 * v0 mandate on HyperEVM mainnet: HYPE/USDC. Verified live 2026-11-28 against `spotMeta`
 * (pair @107 tokens [150, 0]; HYPE szDecimals 2 weiDecimals 8; USDC weiDecimals 8) and `meta`
 * (HYPE perp index 159, szDecimals 2).
 */
export const MANDATE_HYPE_USDC = {
  spotIndex: 107,
  spotAsset: 10107,
  perpIndex: 159,
  coin: '@107',
  perpCoin: 'HYPE',
  base: { symbol: 'HYPE', address: zeroAddress, evmDecimals: 18, coreToken: 150, szDecimals: 2, weiDecimals: 8 },
  quote: { symbol: 'USDC', address: ADDRESSES.usdc, evmDecimals: 6, coreToken: 0, weiDecimals: 8 },
} as const satisfies Mandate;

/**
 * Same mandate on HyperEVM testnet (998). Verified live 2026-11-28: testnet `spotMeta` pair @1035
 * tokens [1105, 0]; HYPE token 1105 szDecimals 2 weiDecimals 8; testnet `meta` HYPE perp index 135
 * (szDecimals 2); testnet USDC ERC-20 decimals 6. The docs' asset-id page also lists testnet HYPE
 * token 1105 / spot 1035. The testnet book is thin, so fee params tuned for mainnet will often read
 * DISLOCATED there.
 */
export const MANDATE_HYPE_USDC_TESTNET = {
  spotIndex: 1035,
  spotAsset: 11035,
  perpIndex: 135,
  coin: '@1035',
  perpCoin: 'HYPE',
  base: { symbol: 'HYPE', address: zeroAddress, evmDecimals: 18, coreToken: 1105, szDecimals: 2, weiDecimals: 8 },
  quote: { symbol: 'USDC', address: ADDRESSES_TESTNET.usdc, evmDecimals: 6, coreToken: 0, weiDecimals: 8 },
} as const satisfies Mandate;
