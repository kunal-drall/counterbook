"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useDocumentVisible } from "../lib/hooks";
import { useNetwork } from "../state/network";
import { useReadPath } from "../state/readPath";
import { decodeMarket } from "./decode";
import { readSnapshot } from "./snapshot";
import type { SnapshotJSON } from "./types";

async function fetchSnapshot(chainId: number, signal: AbortSignal): Promise<SnapshotJSON> {
  const res = await fetch(`/api/snapshot?chain=${chainId}`, { signal, cache: "no-store" });
  if (!res.ok) {
    let msg = `Snapshot route answered ${res.status}`;
    try {
      const j = (await res.json()) as { error?: string };
      if (j.error) msg = j.error;
    } catch {
      /* keep status message */
    }
    throw new Error(msg);
  }
  return (await res.json()) as SnapshotJSON;
}

/** Per-block snapshot (~1 s). Keyed by chain, so switching networks never shows the other chain's numbers. */
export function useSnapshot() {
  const { chainId, net } = useNetwork();
  const path = useReadPath();
  const visible = useDocumentVisible();

  const q = useQuery({
    queryKey: ["snapshot", chainId, path],
    queryFn: async ({ signal }) => {
      const snap = path === "server" ? await fetchSnapshot(chainId, signal) : await readSnapshot(chainId, "browser");
      // A read that returned no book (transport failure) becomes a query error, so the previous
      // block's values stay on screen, labelled with their own block number and flagged stale.
      if (snap.market.bid == null || snap.market.ask == null) throw new Error(snap.market.error ?? "Precompile read failed");
      return snap;
    },
    refetchInterval: visible ? 1_000 : false,
    refetchIntervalInBackground: false,
    staleTime: 0,
    retry: 1,
  });

  const shown = q.data && q.data.chainId === chainId ? q.data : undefined;
  const market = useMemo(
    () => (shown ? decodeMarket(shown.market, net.mandate.base.szDecimals) : null),
    [shown, net.mandate.base.szDecimals],
  );

  return {
    data: shown,
    market,
    vault: shown?.vault ?? null,
    vaultError: shown?.vaultError ?? null,
    error: q.error as Error | null,
    isPending: q.isPending,
    /** The values shown come from an earlier block because the latest read failed. */
    isStale: q.isError && !!shown,
    path,
  };
}

export type SnapshotState = ReturnType<typeof useSnapshot>;
