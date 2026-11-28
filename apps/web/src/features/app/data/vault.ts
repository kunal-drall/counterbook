import { erc20Abi, type PublicClient } from "viem";
import { coreAgentAbi, counterbookHookAbi, counterbookVaultAbi, stateViewAbi, type NetworkConfig } from "@counterbook/sdk";
import type { Hex, ParamsJSON, VaultJSON } from "./types";

const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11" as const;

/** bigint -> decimal string, recursively, so the result survives JSON. */
export function jsonSafe(v: unknown): unknown {
  if (typeof v === "bigint") return v.toString();
  if (Array.isArray(v)) return v.map(jsonSafe);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = jsonSafe(x);
    return out;
  }
  return v;
}

function params(v: unknown): ParamsJSON | null {
  if (!v || typeof v !== "object") return null;
  return jsonSafe(v) as ParamsJSON;
}

/**
 * Vault, hook, agent and pool views in one multicall (one eth_call). Each call may fail on its
 * own; failures are listed by name instead of failing the whole snapshot.
 */
export async function readVault(client: PublicClient, net: NetworkConfig): Promise<VaultJSON> {
  const dep = net.deployment;
  if (!dep) throw new Error("No deployment on this network");
  const vault = { address: dep.vault, abi: counterbookVaultAbi } as const;
  const hook = { address: dep.hook, abi: counterbookHookAbi } as const;

  const contracts = [
    { ...vault, functionName: "nav" },
    { ...vault, functionName: "params" },
    { ...vault, functionName: "bounds" },
    { ...vault, functionName: "pendingParams" },
    { ...vault, functionName: "pricePerShare" },
    { ...vault, functionName: "hodlBasket" },
    { ...vault, functionName: "depositsPaused" },
    { ...vault, functionName: "inTransit" },
    { ...vault, functionName: "position" },
    { address: dep.vault, abi: erc20Abi, functionName: "totalSupply" },
    { ...hook, functionName: "quoteFee", args: [true] },
    { ...hook, functionName: "quoteFee", args: [false] },
    { ...hook, functionName: "liveOrder" },
    { ...hook, functionName: "lastDispatchBlock" },
    { address: dep.coreAgent, abi: coreAgentAbi, functionName: "coreAccountActive" },
    { ...vault, functionName: "curator" },
    ...(net.v4 ? [{ address: net.v4.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [dep.poolId] } as const] : []),
  ] as const;

  const names = [
    "nav",
    "params",
    "bounds",
    "pendingParams",
    "pricePerShare",
    "hodlBasket",
    "depositsPaused",
    "inTransit",
    "position",
    "totalSupply",
    "quoteFee(sell)",
    "quoteFee(buy)",
    "liveOrder",
    "lastDispatchBlock",
    "coreAccountActive",
    "curator",
    "getSlot0",
  ];

  // The tuple of heterogeneous ABIs is wider than viem's inference handles; results are narrowed below.
  const res = (await client.multicall({
    contracts: contracts as never,
    allowFailure: true,
    // viem's 998 chain has no multicall3 entry; the canonical deployment exists there (bytecode checked).
    multicallAddress: MULTICALL3,
  })) as Array<
    { status: "success"; result: unknown } | { status: "failure"; error: Error }
  >;

  const failed: string[] = [];
  const get = (i: number): unknown => {
    const r = res[i];
    if (!r) return undefined;
    if (r.status === "success") return r.result;
    failed.push(names[i] ?? String(i));
    return undefined;
  };

  const nav = get(0);
  const p = get(1);
  const b = get(2);
  const pend = get(3) as readonly [unknown, bigint, boolean] | undefined;
  const pps = get(4) as bigint | undefined;
  const hodl = get(5) as readonly [bigint, bigint] | undefined;
  const paused = get(6) as boolean | undefined;
  const transit = get(7) as boolean | undefined;
  const pos = get(8) as readonly [number, number, bigint] | undefined;
  const supply = get(9) as bigint | undefined;
  const qSell = get(10) as readonly [number, number, bigint, bigint, bigint] | undefined;
  const qBuy = get(11) as readonly [number, number, bigint, bigint, bigint] | undefined;
  const live = get(12) as
    | { cloid: bigint; isBuy: boolean; limitPx: bigint; sz: bigint; tif: number; placedBlock: bigint }
    | undefined;
  const lastDispatch = get(13) as bigint | undefined;
  const active = get(14) as boolean | undefined;
  const curator = get(15) as Hex | undefined;
  const slot0 = net.v4 ? (get(16) as readonly [bigint, number, number, number] | undefined) : undefined;

  const quote = (q: typeof qSell) =>
    q
      ? { fee: String(q[0]), regime: Number(q[1]), gapPips: q[2].toString(), spreadPips: q[3].toString(), skewPips: q[4].toString() }
      : null;

  return {
    address: dep.vault as Hex,
    hook: dep.hook as Hex,
    coreAgent: dep.coreAgent as Hex,
    nav: (nav ? jsonSafe(nav) : {}) as VaultJSON["nav"],
    quoteSell: quote(qSell),
    quoteBuy: quote(qBuy),
    liveOrder:
      live && live.cloid !== 0n
        ? {
            cloid: live.cloid.toString(),
            isBuy: live.isBuy,
            limitPx: live.limitPx.toString(),
            sz: live.sz.toString(),
            tif: Number(live.tif),
            placedBlock: live.placedBlock.toString(),
          }
        : null,
    lastDispatchBlock: lastDispatch != null ? lastDispatch.toString() : null,
    params: params(p),
    bounds: params(b),
    pending: pend ? { params: params(pend[0]) ?? {}, activatesAt: pend[1].toString(), exists: pend[2] } : null,
    pricePerShare: pps != null ? pps.toString() : null,
    hodlBasket: hodl ? { base: hodl[0].toString(), quote: hodl[1].toString() } : null,
    depositsPaused: paused ?? null,
    inTransit: transit ?? null,
    totalSupply: supply != null ? supply.toString() : null,
    position: pos ? { tickLower: Number(pos[0]), tickUpper: Number(pos[1]), liquidity: pos[2].toString() } : null,
    slot0: slot0 ? { sqrtPriceX96: slot0[0].toString(), tick: Number(slot0[1]), lpFee: Number(slot0[3]) } : null,
    coreAccountActive: active ?? null,
    curator: curator ?? null,
    failed,
  };
}
