/** Shared by server and client code (no "use client"), so the page can parse `?network=`. */
import { getDeployment, localDevnetChainId } from "@counterbook/sdk";

export type AppChainId = 998 | 999;

/**
 * Mainnet unless testnet is the only network with a deployment record. With no deployment on either
 * network the app opens on mainnet's live book; testnet stays one click away.
 */
export const DEFAULT_CHAIN_ID: AppChainId = getDeployment(998) && !getDeployment(999) ? 998 : 999;

export function chainIdFromParam(v: string | string[] | undefined | null): AppChainId {
  const s = Array.isArray(v) ? v[0] : v;
  if (s === "mainnet" || s === "999") return 999;
  if (s === "testnet" || s === "998") return 998;
  return DEFAULT_CHAIN_ID;
}

/**
 * Chain id served by the dev-only local devnet (tools/local-devnet, NEXT_PUBLIC_LOCAL_DEVNET=1), or null.
 * That chain id is labelled "Local devnet" everywhere, so a screenshot never reads as a live network.
 */
export const LOCAL_DEVNET_CHAIN_ID: AppChainId | null = (() => {
  const id = localDevnetChainId();
  return id === 998 || id === 999 ? id : null;
})();

/**
 * The public, read-only hosted devnet (deploy/railway, NEXT_PUBLIC_DEVNET_HOSTED=1 on top of the local devnet
 * overrides): the banner says so and the app offers no writes. Always false in production.
 */
export const DEVNET_HOSTED: boolean = LOCAL_DEVNET_CHAIN_ID != null && process.env.NEXT_PUBLIC_DEVNET_HOSTED === "1";

const DEVNET_LABEL = { short: "Devnet", long: DEVNET_HOSTED ? "the hosted devnet" : "the local devnet" } as const;

export const NETWORK_LABEL: Record<AppChainId, { short: string; long: string }> = {
  998: LOCAL_DEVNET_CHAIN_ID === 998 ? DEVNET_LABEL : { short: "Testnet", long: "HyperEVM testnet" },
  999: LOCAL_DEVNET_CHAIN_ID === 999 ? DEVNET_LABEL : { short: "Mainnet", long: "HyperEVM mainnet" },
};

export function isAppChainId(n: number | undefined | null): n is AppChainId {
  return n === 998 || n === 999;
}
