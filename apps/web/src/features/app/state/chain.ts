/** Shared by server and client code (no "use client"), so the page can parse `?network=`. */

export type AppChainId = 998 | 999;

/** Testnet is the default while only the testnet deployment exists. */
export const DEFAULT_CHAIN_ID: AppChainId = 998;

export function chainIdFromParam(v: string | string[] | undefined | null): AppChainId {
  const s = Array.isArray(v) ? v[0] : v;
  if (s === "mainnet" || s === "999") return 999;
  if (s === "testnet" || s === "998") return 998;
  return DEFAULT_CHAIN_ID;
}

export const NETWORK_LABEL: Record<AppChainId, { short: string; long: string }> = {
  998: { short: "Testnet", long: "HyperEVM testnet" },
  999: { short: "Mainnet", long: "HyperEVM mainnet" },
};

export function isAppChainId(n: number | undefined | null): n is AppChainId {
  return n === 998 || n === 999;
}
