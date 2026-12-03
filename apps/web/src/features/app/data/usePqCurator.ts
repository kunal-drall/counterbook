"use client";

import { useEffect, useRef, useState } from "react";
import type { Hex } from "viem";
import { postQuantumCuratorAbi } from "@counterbook/sdk";
import { useNetwork } from "../state/network";
import { getPublicClient } from "./clients";

/** What holds the vault's curator role: an ordinary account, or a PostQuantumCurator (hash-based key). */
export type PqCuratorState =
  | { kind: "loading" }
  | { kind: "account" }
  | { kind: "contract" }
  | {
      kind: "pq";
      height: number;
      capacity: number;
      used: number;
      epoch: number;
      operator: Hex;
      root: Hex;
    };

const REFRESH_MS = 3_000;

/**
 * Reads the curator address's code and, if it is a PostQuantumCurator, its key state: one-time keys used of
 * the tree's capacity, the key epoch, the optional hybrid operator and the Merkle root. Refreshed every few
 * seconds while a block number is moving, and at once when `refresh` changes (for example when a proposal
 * appears, so the keys-used count never lags the pending change it paid for).
 */
export function usePqCurator(curator: Hex | null, blockNumber: number | null, refresh = ""): PqCuratorState {
  const { chainId } = useNetwork();
  const [state, setState] = useState<{ key: string; value: PqCuratorState }>({ key: "", value: { kind: "loading" } });
  const lastRead = useRef({ key: "", at: 0 });
  const liveKey = useRef("");
  const key = `${chainId}:${curator ?? ""}`;
  useEffect(() => {
    liveKey.current = key;
  }, [key]);

  useEffect(() => {
    if (!curator) return;
    const now = Date.now();
    // Throttle per curator; a read in flight is never cancelled by a newer block (only by a curator change).
    const readKey = `${key}:${refresh}`;
    if (lastRead.current.key === readKey && now - lastRead.current.at < REFRESH_MS) return;
    lastRead.current = { key: readKey, at: now };
    const client = getPublicClient(chainId);
    (async () => {
      const code = await client.getCode({ address: curator });
      if (!code || code === "0x") return { kind: "account" } as const;
      const pq = { address: curator, abi: postQuantumCuratorAbi } as const;
      try {
        const [height, capacity, used, epoch, operator, root] = await Promise.all([
          client.readContract({ ...pq, functionName: "height" }),
          client.readContract({ ...pq, functionName: "capacity" }),
          client.readContract({ ...pq, functionName: "usedCount" }),
          client.readContract({ ...pq, functionName: "epoch" }),
          client.readContract({ ...pq, functionName: "operator" }),
          client.readContract({ ...pq, functionName: "root" }),
        ]);
        return {
          kind: "pq",
          height: Number(height),
          capacity: Number(capacity),
          used: Number(used),
          epoch: Number(epoch),
          operator: operator as Hex,
          root: root as Hex,
        } as const;
      } catch {
        return { kind: "contract" } as const;
      }
    })()
      .then((value) => {
        if (liveKey.current === key) setState({ key, value });
      })
      .catch(() => {
        // keep the last good value; the next block retries
      });
  }, [chainId, curator, key, blockNumber, refresh]);

  return state.key === key ? state.value : { kind: "loading" };
}
