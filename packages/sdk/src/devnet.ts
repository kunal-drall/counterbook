import type { Chain } from 'viem';

/**
 * Dev-only overrides for the local devnet (tools/local-devnet). Everything here is off unless
 * `NEXT_PUBLIC_LOCAL_DEVNET === '1'`; with the flag unset the SDK behaves exactly as without this file.
 *
 *   NEXT_PUBLIC_LOCAL_DEVNET=1                    turn the overrides on
 *   NEXT_PUBLIC_LOCAL_DEVNET_DEPLOYMENT=<json>    the local deployment record (packages/sdk/src/deployments/local.json,
 *                                                 gitignored); getDeployment / getNetworkConfig return it for its chainId
 *   NEXT_PUBLIC_RPC_URL_<chainId>                 RPC for that chain (the local anvil), used by the chain object the
 *                                                 app's browser and server clients are built from
 *   NEXT_PUBLIC_HL_INFO_URL_<chainId>             HyperCore info endpoint (the devnet's simulated HyperCore)
 *
 * The record travels in an environment variable rather than an import so a fresh clone without local.json
 * still builds. Each variable is read with a literal `process.env.NAME` so Next.js inlines it at build time.
 */
export interface LocalDevnetEnv {
  enabled: boolean;
  deploymentJson: string | undefined;
  rpcUrl: Record<number, string | undefined>;
  infoUrl: Record<number, string | undefined>;
}

export function localDevnetEnv(): LocalDevnetEnv {
  let enabled: string | undefined;
  let deploymentJson: string | undefined;
  let rpc999: string | undefined;
  let rpc998: string | undefined;
  let info999: string | undefined;
  let info998: string | undefined;
  try {
    enabled = process.env.NEXT_PUBLIC_LOCAL_DEVNET;
    deploymentJson = process.env.NEXT_PUBLIC_LOCAL_DEVNET_DEPLOYMENT;
    rpc999 = process.env.NEXT_PUBLIC_RPC_URL_999;
    rpc998 = process.env.NEXT_PUBLIC_RPC_URL_998;
    info999 = process.env.NEXT_PUBLIC_HL_INFO_URL_999;
    info998 = process.env.NEXT_PUBLIC_HL_INFO_URL_998;
  } catch {
    // No `process` (a plain browser bundle): overrides stay off.
  }
  return {
    enabled: enabled === '1',
    deploymentJson,
    rpcUrl: { 999: rpc999, 998: rpc998 },
    infoUrl: { 999: info999, 998: info998 },
  };
}

/** True when the dev-only local devnet overrides are on. */
export function isLocalDevnet(): boolean {
  return localDevnetEnv().enabled;
}

/** Chain id of the local devnet record, or null when the overrides are off or no record is set. */
export function localDevnetChainId(): number | null {
  const env = localDevnetEnv();
  if (!env.enabled || !env.deploymentJson) return null;
  try {
    const id = (JSON.parse(env.deploymentJson) as { chainId?: unknown }).chainId;
    return typeof id === 'number' ? id : null;
  } catch {
    return null;
  }
}

/**
 * `chain` with the devnet RPC and no block explorer (local transactions are on no public explorer), when
 * the overrides are on for this chain id; otherwise `chain` itself, unchanged.
 */
export function withLocalDevnet<C extends Chain>(chain: C): C {
  const env = localDevnetEnv();
  const rpc = env.rpcUrl[chain.id];
  if (!env.enabled || localDevnetChainId() !== chain.id || !rpc) return chain;
  return {
    ...chain,
    name: `${chain.name} (local devnet)`,
    rpcUrls: { default: { http: [rpc] } },
    blockExplorers: undefined,
  } as C;
}
