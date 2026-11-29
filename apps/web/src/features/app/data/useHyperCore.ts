"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  createHyperCoreClient,
  getNetworkConfig,
  hyperCore,
  hyperCoreTestnet,
  subscribe,
  type CandleInterval,
  type HyperCoreClient,
  type L2Book,
  type WsStatus,
} from "@counterbook/sdk";
import { useDocumentVisible } from "../lib/hooks";
import { useNetwork } from "../state/network";
import type { AppChainId } from "../state/chain";
import type { BookView, Candle } from "./types";

let devnetClient: HyperCoreClient | null = null;

/**
 * Info API client for the network. With the dev-only local devnet overrides on, the devnet chain's
 * HyperCore is the simulator (tools/local-devnet/hypercore.mjs), which answers for the simulated
 * accounts and proxies market data from mainnet.
 */
export function coreClient(chainId: AppChainId): HyperCoreClient {
  const net = getNetworkConfig(chainId);
  if (net.localDevnet) return (devnetClient ??= createHyperCoreClient({ url: net.infoApiUrl }));
  return chainId === 999 ? hyperCore : hyperCoreTestnet;
}

function toBookView(b: L2Book): BookView {
  const map = (l: { px: string; sz: string; n: number }) => ({ px: Number(l.px), sz: Number(l.sz), n: l.n });
  return { coin: b.coin, time: b.time, bids: b.levels[0].map(map), asks: b.levels[1].map(map) };
}

export type FeedStatus = "connecting" | "live" | "polling" | "error";

/**
 * Top of book for the mandate's spot pair: HyperCore WebSocket `l2Book` (pushed per block),
 * falling back to info-API polling while the socket is down. On the local devnet there is no socket:
 * the simulator's l2Book (the mainnet book with the simulated resting orders merged in) is polled.
 */
export function useBook() {
  const { chainId, net } = useNetwork();
  const devnet = net.localDevnet;
  const coin = net.mandate.coin;
  const [state, setState] = useState<{ key: string; book: BookView | null; status: FeedStatus; error: string | null }>({
    key: "",
    book: null,
    status: "connecting",
    error: null,
  });
  const key = `${chainId}:${coin}`;
  const visible = useDocumentVisible();
  const wsOpen = useRef(false);

  useEffect(() => {
    if (!visible) return;
    wsOpen.current = false;
    setState((s) => (s.key === key ? s : { key, book: null, status: "connecting", error: null }));
    let off: (() => void) | null = null;
    try {
      if (devnet) throw new Error("local devnet: poll the simulator");
      off = subscribe(
        "l2Book",
        { coin },
        (d) => setState({ key, book: toBookView(d), status: "live", error: null }),
        {
          url: net.wsUrl,
          onStatus: (s: WsStatus) => {
            wsOpen.current = s === "open";
          },
        },
      );
    } catch {
      /* no WebSocket: the polling loop below takes over */
    }

    // Poll while the socket isn't delivering.
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const client = coreClient(chainId);
    const poll = async () => {
      if (stopped) return;
      if (!wsOpen.current) {
        try {
          const b = await client.l2Book(coin);
          if (!stopped && !wsOpen.current) setState({ key, book: toBookView(b), status: "polling", error: null });
        } catch (e) {
          if (!stopped)
            setState((s) => ({ ...s, key, status: "error", error: e instanceof Error ? e.message : "HyperCore read failed" }));
        }
      }
      timer = setTimeout(poll, 1_500);
    };
    timer = setTimeout(poll, devnet ? 0 : 3_000);

    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      off?.();
    };
  }, [key, coin, chainId, net.wsUrl, visible, devnet]);

  return state.key === key ? state : { key, book: null, status: "connecting" as FeedStatus, error: null };
}

export type ReferenceMid = { coin: string; mid: number; time: number };

/**
 * Mainnet HYPE/USDC mid from the mainnet HyperCore `bbo` feed, shown on testnet as a labelled
 * reference only. Never mixed into testnet numbers.
 */
export function useReference(enabled: boolean): ReferenceMid | null {
  const [ref, setRef] = useState<ReferenceMid | null>(null);
  const visible = useDocumentVisible();
  useEffect(() => {
    if (!enabled || !visible) return;
    const main = getNetworkConfig(999);
    let off: (() => void) | null = null;
    try {
      off = subscribe(
        "bbo",
        { coin: main.mandate.coin },
        (d) => {
          const [b, a] = d.bbo;
          if (b && a) setRef({ coin: d.coin, mid: (Number(b.px) + Number(a.px)) / 2, time: d.time });
        },
        { url: main.wsUrl },
      );
    } catch {
      /* reference is optional */
    }
    return () => off?.();
  }, [enabled, visible]);
  return enabled ? ref : null;
}

export const CANDLE_INTERVALS: { key: CandleInterval; label: string; ms: number }[] = [
  { key: "1m", label: "1m", ms: 60_000 },
  { key: "5m", label: "5m", ms: 300_000 },
  { key: "15m", label: "15m", ms: 900_000 },
  { key: "1h", label: "1h", ms: 3_600_000 },
];

/** Real HyperCore candles (trades), used to seed the chart's history. */
export function useCandles(interval: CandleInterval, enabled = true) {
  const { chainId, net } = useNetwork();
  const coin = net.mandate.coin;
  const ms = CANDLE_INTERVALS.find((i) => i.key === interval)?.ms ?? 60_000;
  return useQuery({
    queryKey: ["candles", chainId, coin, interval],
    queryFn: async (): Promise<Candle[]> => {
      const rows = await coreClient(chainId).candleSnapshot({ coin, interval, startTime: Date.now() - ms * 360 });
      return rows.map((r) => ({ t: r.t, o: Number(r.o), h: Number(r.h), l: Number(r.l), c: Number(r.c), v: Number(r.v) }));
    },
    enabled,
    refetchInterval: Math.min(ms, 30_000),
    staleTime: 10_000,
  });
}

/**
 * The CoreAgent's resting orders on HyperCore (deployed only), every 3 s. Info API budget is
 * 1200 weight per minute per IP and these requests weigh 20, so orders and fills together stay
 * near 600.
 */
export function useAgentOrders(agent: `0x${string}` | null | undefined) {
  const { chainId } = useNetwork();
  const visible = useDocumentVisible();
  return useQuery({
    queryKey: ["agentOrders", chainId, agent],
    queryFn: () => coreClient(chainId).frontendOpenOrders(agent as `0x${string}`),
    enabled: !!agent,
    refetchInterval: visible ? 3_000 : false,
  });
}

/** The CoreAgent's fills on HyperCore (deployed only). */
export function useAgentFills(agent: `0x${string}` | null | undefined) {
  const { chainId } = useNetwork();
  const visible = useDocumentVisible();
  return useQuery({
    queryKey: ["agentFills", chainId, agent],
    queryFn: () => coreClient(chainId).userFills(agent as `0x${string}`),
    enabled: !!agent,
    refetchInterval: visible ? 6_000 : false,
  });
}
