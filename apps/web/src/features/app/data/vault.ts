import { decodeFunctionResult, encodeAbiParameters, encodeFunctionData, erc20Abi, parseAbi, type Abi, type PublicClient } from "viem";
import { coreAgentAbi, counterbookHookAbi, counterbookVaultAbi, stateViewAbi, type NetworkConfig } from "@counterbook/sdk";
import type { Hex, ParamsJSON, VaultJSON } from "./types";

const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11" as const;
const cancelSentBlockAbi = parseAbi(["function cancelSentBlock() view returns (uint64)"]);
const aggregate3Abi = parseAbi([
  "function aggregate3((address target, bool allowFailure, bytes callData)[] calls) view returns ((bool success, bytes returnData)[])",
]);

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
    // Public on CounterbookHook, not part of the ICounterbookHook ABI: the block a cancel was sent for the live order.
    { address: dep.hook, abi: cancelSentBlockAbi, functionName: "cancelSentBlock" },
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
    "cancelSentBlock",
    "getSlot0",
  ];

  // One eth_call through Multicall3 (canonical on 999; viem's 998 chain has no multicall3 entry but the
  // canonical deployment exists there, bytecode checked). The same call also reads the BBO and oracle
  // precompiles (raw abi.encode input, no selector), so the fee check below compares quoteFee with
  // inputs from the very same state instead of a read that may land one block apart.
  const calls = [
    ...contracts.map((c) => ({
      target: c.address,
      allowFailure: true,
      callData: encodeFunctionData({ abi: c.abi as Abi, functionName: c.functionName, args: ("args" in c ? c.args : []) as readonly unknown[] }),
    })),
    { target: net.addresses.precompiles.bbo, allowFailure: true, callData: encodeAbiParameters([{ type: "uint32" }], [net.mandate.spotAsset]) },
    { target: net.addresses.precompiles.oraclePx, allowFailure: true, callData: encodeAbiParameters([{ type: "uint32" }], [net.mandate.perpIndex]) },
  ];
  const raw = await client.readContract({ address: MULTICALL3, abi: aggregate3Abi, functionName: "aggregate3", args: [calls] });
  const res = contracts.map((c, i) => {
    const r = raw[i];
    if (!r || !r.success) return { status: "failure" as const, error: new Error("reverted") };
    try {
      return { status: "success" as const, result: decodeFunctionResult({ abi: c.abi as Abi, functionName: c.functionName, data: r.returnData }) };
    } catch (error) {
      return { status: "failure" as const, error: error as Error };
    }
  });
  const word = (hex: `0x${string}`, i: number): bigint | null => (hex.length >= 2 + 64 * (i + 1) ? BigInt(`0x${hex.slice(2 + 64 * i, 2 + 64 * (i + 1))}`) : null);
  const bboRaw = raw[contracts.length];
  const orcRaw = raw[contracts.length + 1];
  const market =
    bboRaw?.success && orcRaw?.success && bboRaw.returnData.length === 2 + 128 && orcRaw.returnData.length === 2 + 64
      ? { bid: String(word(bboRaw.returnData, 0)), ask: String(word(bboRaw.returnData, 1)), oraclePx: String(word(orcRaw.returnData, 0)) }
      : null;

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
  const cancelSent = res[16]?.status === "success" ? (res[16].result as bigint) : undefined; // optional: not a failure if absent
  const slot0 = net.v4 ? (get(17) as readonly [bigint, number, number, number] | undefined) : undefined;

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
    cancelSentBlock: cancelSent != null && cancelSent !== 0n ? cancelSent.toString() : null,
    market,
    failed,
  };
}
