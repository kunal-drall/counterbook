"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { getNetworkConfig, type NetworkConfig } from "@counterbook/sdk";
import { DEFAULT_CHAIN_ID, type AppChainId } from "./chain";

export type { AppChainId } from "./chain";

type NetworkContextValue = {
  chainId: AppChainId;
  net: NetworkConfig;
  isTestnet: boolean;
  setChainId: (id: AppChainId) => void;
};

const NetworkContext = createContext<NetworkContextValue | null>(null);

export function NetworkProvider({ initialChainId, children }: { initialChainId: AppChainId; children: ReactNode }) {
  const [chainId, setChainIdState] = useState<AppChainId>(initialChainId);

  const setChainId = useCallback((id: AppChainId) => {
    setChainIdState(id);
    // Keep the choice in the URL so it survives reloads and can be shared.
    try {
      const url = new URL(window.location.href);
      if (id === DEFAULT_CHAIN_ID) url.searchParams.delete("network");
      else url.searchParams.set("network", id === 999 ? "mainnet" : "testnet");
      window.history.replaceState(window.history.state, "", url);
    } catch {
      /* URL sync is a convenience */
    }
  }, []);

  const value = useMemo<NetworkContextValue>(() => {
    const net = getNetworkConfig(chainId);
    return { chainId, net, isTestnet: chainId === 998, setChainId };
  }, [chainId, setChainId]);

  return <NetworkContext.Provider value={value}>{children}</NetworkContext.Provider>;
}

export function useNetwork(): NetworkContextValue {
  const ctx = useContext(NetworkContext);
  if (!ctx) throw new Error("useNetwork must be used inside NetworkProvider");
  return ctx;
}
