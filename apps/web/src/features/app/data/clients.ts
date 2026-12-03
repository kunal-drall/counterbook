import { createPublicClient, http, type PublicClient } from "viem";
import { getNetworkConfig } from "@counterbook/sdk";
import type { AppChainId } from "../state/chain";

/**
 * One viem public client per chain, shared by the server route and the browser's direct path.
 * JSON-RPC batching folds the per-block reads into one HTTP request, which is what the public
 * HyperEVM RPC rate limit counts.
 *
 * Server-side, `HYPEREVM_RPC_URL_999` / `HYPEREVM_RPC_URL_998` may point at a private endpoint.
 * The browser always uses the chain's public RPC so anyone can reproduce the reads.
 * With the dev-only local devnet overrides on, the devnet chain's RPC (NEXT_PUBLIC_RPC_URL_<id>, the
 * local anvil) is used on both sides: it is the chain object's default RPC (the hosted devnet's server reads
 * anvil through DEVNET_SERVER_RPC_URL instead).
 */
const clients = new Map<string, PublicClient>();

function rpcUrlFor(chainId: AppChainId): string | undefined {
  if (typeof window !== "undefined") return undefined;
  // Hosted devnet: the browser reads through the public read-only gateway (/rpc, a relative URL the server
  // can't fetch); the server reads the container's anvil directly (DEVNET_SERVER_RPC_URL, set by hosted.mjs).
  if (getNetworkConfig(chainId).localDevnet) return process.env.DEVNET_SERVER_RPC_URL || undefined;
  const v = chainId === 999 ? process.env.HYPEREVM_RPC_URL_999 : process.env.HYPEREVM_RPC_URL_998;
  return v && /^https:\/\//.test(v) ? v : undefined;
}

export function getPublicClient(chainId: AppChainId): PublicClient {
  const side = typeof window === "undefined" ? "server" : "browser";
  const key = `${side}:${chainId}`;
  let c = clients.get(key);
  if (!c) {
    const { chain } = getNetworkConfig(chainId);
    c = createPublicClient({
      chain,
      transport: http(rpcUrlFor(chainId), { batch: { wait: 8 }, timeout: 6_000, retryCount: 1 }),
    }) as PublicClient;
    clients.set(key, c);
  }
  return c;
}
