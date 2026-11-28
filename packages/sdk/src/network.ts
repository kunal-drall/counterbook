import type { Address, Chain } from 'viem';
import { ADDRESSES, ADDRESSES_TESTNET } from './addresses';
import { hyperEvm, hyperEvmTestnet, type SupportedChainId } from './chains';
import { getDeployment, type Deployment } from './deployments';
import { MANDATE_HYPE_USDC, MANDATE_HYPE_USDC_TESTNET, type Mandate } from './mandate';

/** HyperCore info API endpoints (POST JSON). Source: Hyperliquid docs, info endpoint. */
export const INFO_API_URL = {
  999: 'https://api.hyperliquid.xyz/info',
  998: 'https://api.hyperliquid-testnet.xyz/info',
} as const;

/** HyperCore WebSocket endpoints. Source: Hyperliquid docs, "Websocket" page. */
export const WS_URL = {
  999: 'wss://api.hyperliquid.xyz/ws',
  998: 'wss://api.hyperliquid-testnet.xyz/ws',
} as const;

/** HyperCore explorer base URLs (verified to load 2026-11-28). */
export const CORE_EXPLORER_URL = {
  999: 'https://app.hyperliquid.xyz/explorer',
  998: 'https://app.hyperliquid-testnet.xyz/explorer',
} as const;

/** Uniswap v4 contracts the app talks to. On 998 they come from our own deployment file. */
export interface V4Addresses {
  poolManager: Address;
  stateView: Address;
  quoter?: Address;
  positionManager?: Address;
  universalRouter?: Address;
  permit2?: Address;
}

export type NetworkAddresses = typeof ADDRESSES | typeof ADDRESSES_TESTNET;

export interface NetworkConfig {
  chainId: SupportedChainId;
  chain: Chain;
  /** Static, verified addresses. Mainnet includes Uniswap v4; testnet does not (see `v4`). */
  addresses: NetworkAddresses;
  mandate: Mandate;
  infoApiUrl: string;
  wsUrl: string;
  coreExplorerUrl: string;
  /**
   * Uniswap v4 addresses: from `ADDRESSES` on 999; from `deployments/998.json` (`uniswap` field)
   * on 998. `null` when not available (testnet before our own PoolManager is deployed).
   */
  v4: V4Addresses | null;
  /** Counterbook deployment record, or `null` if not deployed on this chain yet. */
  deployment: Deployment | null;
}

/**
 * Everything chain-specific in one place. Throws for chains other than 999 and 998 so a wrong
 * wallet network surfaces as an explicit error instead of silently using mainnet values.
 */
export function getNetworkConfig(chainId: number): NetworkConfig {
  if (chainId === 999) {
    const deployment = getDeployment(999);
    return {
      chainId: 999,
      chain: hyperEvm,
      addresses: ADDRESSES,
      mandate: MANDATE_HYPE_USDC,
      infoApiUrl: INFO_API_URL[999],
      wsUrl: WS_URL[999],
      coreExplorerUrl: CORE_EXPLORER_URL[999],
      v4: {
        poolManager: ADDRESSES.poolManager,
        stateView: ADDRESSES.stateView,
        quoter: ADDRESSES.quoter,
        positionManager: ADDRESSES.positionManager,
        universalRouter: ADDRESSES.universalRouter,
        permit2: ADDRESSES.permit2,
      },
      deployment,
    };
  }
  if (chainId === 998) {
    const deployment = getDeployment(998);
    return {
      chainId: 998,
      chain: hyperEvmTestnet,
      addresses: ADDRESSES_TESTNET,
      mandate: MANDATE_HYPE_USDC_TESTNET,
      infoApiUrl: INFO_API_URL[998],
      wsUrl: WS_URL[998],
      coreExplorerUrl: CORE_EXPLORER_URL[998],
      v4: deployment?.uniswap ?? null,
      deployment,
    };
  }
  throw new Error(`Unsupported chainId ${chainId}: Counterbook supports 999 (HyperEVM) and 998 (HyperEVM testnet)`);
}
