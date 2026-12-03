"use client";

import { useEffect, useRef, useState } from "react";
import { parseEventLogs, type Hex, type Log } from "viem";
import {
  coreWriterAbi,
  counterbookHookAbi,
  counterbookVaultAbi,
  decodeCoreAction,
  postQuantumCuratorAbi,
  type DecodedCoreAction,
} from "@counterbook/sdk";
import { useDocumentVisible } from "../lib/hooks";
import { useNetwork } from "../state/network";
import { getPublicClient } from "./clients";

export type ChainEvent = {
  key: string;
  blockNumber: number;
  txHash: Hex;
  logIndex: number;
  source: "vault" | "hook" | "curator" | "coreWriter";
  name: string;
  args: Record<string, unknown>;
  action?: DecodedCoreAction;
};

export type EventsState = {
  events: ChainEvent[];
  /** Lowest block covered so far (backfill walks down to the deploy block). */
  fromBlock: number | null;
  toBlock: number | null;
  backfillDone: boolean;
  /** Chain tip when scanning started; events above it arrived while the page was open. */
  liveFrom: number | null;
  error: string | null;
  blockTimes: Record<number, number>;
};

const EMPTY: EventsState = { events: [], fromBlock: null, toBlock: null, backfillDone: false, liveFrom: null, error: null, blockTimes: {} };

/** Blocks per getLogs request. The public HyperEVM RPC rate-limits bursts, so requests are spaced. */
const CHUNK = 1_000n;
const MAX_BACKFILL_CHUNKS = 80;
const SPACING_MS = 350;
const FORWARD_EVERY_MS = 4_000;

const rawActionEvent = coreWriterAbi.find((x) => x.type === "event" && x.name === "RawAction")!;
const eventAbi = [...counterbookVaultAbi, ...counterbookHookAbi].filter((x) => x.type === "event");
const curatorEventAbi = postQuantumCuratorAbi.filter((x) => x.type === "event");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Vault and hook events plus the CoreAgent's CoreWriter actions, from the deployment block on.
 * Recent blocks first, then forward every few seconds. Empty (and idle) before deployment.
 */
export function useEvents(curator?: Hex | null): EventsState {
  const { chainId, net } = useNetwork();
  const dep = net.deployment;
  const visible = useDocumentVisible();
  const [state, setState] = useState<EventsState>(EMPTY);
  const stateKey = useRef("");

  useEffect(() => {
    const key = `${chainId}:${dep?.vault ?? "none"}:${curator ?? ""}`;
    if (stateKey.current !== key) {
      stateKey.current = key;
      setState(EMPTY);
    }
    if (!dep || !visible) return;

    const client = getPublicClient(chainId);
    let stopped = false;
    let backoff = 0;
    const seen = new Set<string>();
    let low: bigint | null = null;
    let high: bigint | null = null;

    const fetchRange = async (from: bigint, to: bigint): Promise<ChainEvent[]> => {
      // The curator's address is included so a PostQuantumCurator's Executed events show up; an ordinary
      // account emits no logs, so including it costs nothing.
      const [contractLogs, rawLogs, curatorLogs] = await Promise.all([
        client.getLogs({ address: [dep.vault, dep.hook], fromBlock: from, toBlock: to }),
        client.getLogs({
          address: net.addresses.coreWriter,
          event: rawActionEvent,
          args: { user: dep.coreAgent },
          fromBlock: from,
          toBlock: to,
        }),
        curator ? client.getLogs({ address: curator, fromBlock: from, toBlock: to }) : Promise.resolve([] as Log[]),
      ]);
      const out: ChainEvent[] = [];
      const parsed = parseEventLogs({ abi: eventAbi, logs: contractLogs as Log[], strict: false });
      for (const l of parsed) {
        if (l.blockNumber == null || l.transactionHash == null || l.logIndex == null) continue;
        const source = l.address.toLowerCase() === dep.vault.toLowerCase() ? "vault" : "hook";
        out.push({
          key: `${l.transactionHash}:${l.logIndex}`,
          blockNumber: Number(l.blockNumber),
          txHash: l.transactionHash,
          logIndex: l.logIndex,
          source,
          name: l.eventName ?? "Unknown",
          args: (l.args ?? {}) as Record<string, unknown>,
        });
      }
      for (const l of parseEventLogs({ abi: curatorEventAbi, logs: curatorLogs as Log[], strict: false })) {
        if (l.blockNumber == null || l.transactionHash == null || l.logIndex == null) continue;
        out.push({
          key: `${l.transactionHash}:${l.logIndex}`,
          blockNumber: Number(l.blockNumber),
          txHash: l.transactionHash,
          logIndex: l.logIndex,
          source: "curator",
          name: l.eventName ?? "Unknown",
          args: (l.args ?? {}) as Record<string, unknown>,
        });
      }
      for (const l of rawLogs) {
        if (l.blockNumber == null || l.transactionHash == null || l.logIndex == null) continue;
        const data = (l.args as { data?: Hex }).data ?? "0x";
        out.push({
          key: `${l.transactionHash}:${l.logIndex}`,
          blockNumber: Number(l.blockNumber),
          txHash: l.transactionHash,
          logIndex: l.logIndex,
          source: "coreWriter",
          name: "RawAction",
          args: { user: (l.args as { user?: string }).user, data },
          action: decodeCoreAction(data),
        });
      }
      return out;
    };

    const merge = (found: ChainEvent[], patch: Partial<EventsState>) => {
      const fresh = found.filter((e) => !seen.has(e.key));
      fresh.forEach((e) => seen.add(e.key));
      setState((s) => ({
        ...s,
        ...patch,
        error: null,
        events: fresh.length
          ? [...s.events, ...fresh].sort((a, b) => b.blockNumber - a.blockNumber || b.logIndex - a.logIndex)
          : s.events,
      }));
    };

    const fail = (e: unknown) => {
      const msg = e instanceof Error ? (e.message.split("\n")[0] ?? "getLogs failed") : "getLogs failed";
      backoff = Math.min(30_000, backoff ? backoff * 2 : 2_000);
      setState((s) => ({ ...s, error: msg }));
    };

    const run = async (): Promise<void> => {
      // Backfill: newest chunk first, down to the deploy block (bounded).
      try {
        const latest = await client.getBlockNumber();
        high = latest;
        low = latest + 1n;
        setState((st) => ({ ...st, liveFrom: Number(latest) }));
        const floor = BigInt(dep.deployBlock);
        let chunks = 0;
        while (!stopped && low > floor && chunks < MAX_BACKFILL_CHUNKS) {
          const to: bigint = low - 1n;
          const from: bigint = to - CHUNK + 1n > floor ? to - CHUNK + 1n : floor;
          try {
            const found = await fetchRange(from, to);
            low = from;
            chunks++;
            backoff = 0;
            merge(found, {
              fromBlock: Number(low),
              toBlock: Number(high),
              backfillDone: low <= floor,
            });
          } catch (e) {
            fail(e);
            await sleep(backoff);
            continue;
          }
          await sleep(SPACING_MS);
        }
        if (!stopped) setState((s) => ({ ...s, backfillDone: true }));
      } catch (e) {
        fail(e);
      }

      // Forward.
      while (!stopped) {
        await sleep(backoff || FORWARD_EVERY_MS);
        if (stopped || high == null) continue;
        try {
          const latest = await client.getBlockNumber();
          if (net.localDevnet && latest < high) {
            // The devnet chain went back (the hosted devnet reverts to its post-seed snapshot between
            // walkthrough runs): drop what was read and scan again from the deployment block.
            seen.clear();
            setState(EMPTY);
            return run();
          }
          let from: bigint = high + 1n;
          while (!stopped && from <= latest) {
            const to: bigint = from + CHUNK - 1n < latest ? from + CHUNK - 1n : latest;
            const found = await fetchRange(from, to);
            high = to;
            from = to + 1n;
            merge(found, { toBlock: Number(high) });
            if (from <= latest) await sleep(SPACING_MS);
          }
          backoff = 0;
        } catch (e) {
          fail(e);
        }
      }
    };
    void run();
    return () => {
      stopped = true;
    };
  }, [chainId, dep, curator, net.addresses.coreWriter, net.localDevnet, visible]);

  // Block timestamps for the most recent event blocks (for readable times).
  const want = state.events
    .slice(0, 40)
    .map((e) => e.blockNumber)
    .filter((b, i, a) => a.indexOf(b) === i && state.blockTimes[b] == null);
  const wantKey = want.join(",");
  useEffect(() => {
    if (!wantKey) return;
    const client = getPublicClient(chainId);
    let cancelled = false;
    void Promise.all(
      wantKey.split(",").map((b) =>
        client
          .getBlock({ blockNumber: BigInt(b) })
          .then((blk) => [Number(b), Number(blk.timestamp) * 1000] as const)
          .catch(() => null),
      ),
    ).then((rows) => {
      if (cancelled) return;
      const add: Record<number, number> = {};
      for (const r of rows) if (r) add[r[0]] = r[1];
      if (Object.keys(add).length) setState((s) => ({ ...s, blockTimes: { ...s.blockTimes, ...add } }));
    });
    return () => {
      cancelled = true;
    };
  }, [wantKey, chainId]);

  return state;
}
