import { getNetworkConfig, readMarketSnapshot, type MarketSnapshot, type PrecompileCall } from "@counterbook/sdk";
import type { AppChainId } from "../state/chain";
import { getPublicClient } from "./clients";
import type { MarketJSON, PrecompileCallJSON, SnapshotJSON } from "./types";
import { readVault } from "./vault";

const CALL_LABEL: Record<string, string> = {
  bbo: "Best bid and offer",
  oraclePx: "Perp oracle price",
  spotPx: "Spot price",
};

function s(v: bigint | null | undefined): string | null {
  return v == null ? null : v.toString();
}

function callToJSON(call: PrecompileCall, snap: MarketSnapshot): PrecompileCallJSON {
  let decoded: string[] = [];
  if (call.name === "bbo" && snap.bbo.ok) decoded = [snap.bbo.value.bid.toString(), snap.bbo.value.ask.toString()];
  if (call.name === "oraclePx" && snap.oracle.ok) decoded = [snap.oracle.value.toString()];
  if (call.name === "spotPx" && snap.spot.ok) decoded = [snap.spot.value.toString()];
  return {
    label: CALL_LABEL[call.name] ?? call.name,
    address: call.precompile,
    input: call.input,
    output: call.output,
    ok: call.error == null,
    decoded,
    ...(call.error ? { error: `${call.error.kind}: ${call.error.message}` } : {}),
  };
}

/**
 * One block's worth of reads: the precompile snapshot the hook itself would see, plus the vault
 * and hook views once a deployment exists. Never throws for read failures; they come back as data.
 */
export async function readSnapshot(chainId: AppChainId, source: SnapshotJSON["source"]): Promise<SnapshotJSON> {
  const net = getNetworkConfig(chainId);
  const client = getPublicClient(chainId);

  const t0 = performance.now();
  const snap = await readMarketSnapshot(client, net.mandate);
  const latencyMs = Math.round(performance.now() - t0);

  const transportDown = snap.failures.length > 0 && snap.failures.every((f) => f.kind === "transport");
  const market: MarketJSON = {
    chainId,
    blockNumber: s(snap.blockNumber) ?? "0",
    readAt: snap.timestamp,
    latencyMs,
    bid: s(snap.raw.bid),
    ask: s(snap.raw.ask),
    oraclePx: s(snap.raw.oraclePx),
    spotPx: s(snap.raw.spotPx),
    calls: snap.calls.map((c) => callToJSON(c, snap)),
    error: transportDown
      ? "HyperEVM RPC did not answer"
      : snap.failures.length
        ? snap.failures.map((f) => f.message).join("; ")
        : null,
  };

  let vault: SnapshotJSON["vault"] = null;
  let vaultError: string | null = null;
  if (net.deployment) {
    try {
      vault = await readVault(client, net);
    } catch (e) {
      vaultError = e instanceof Error ? e.message.split("\n")[0] ?? "Vault read failed" : "Vault read failed";
    }
  }

  return { chainId, source, market, vault, vaultError };
}
