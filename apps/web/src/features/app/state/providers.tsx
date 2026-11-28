"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { WagmiProvider } from "wagmi";
import type { AppChainId } from "./chain";
import { NetworkProvider } from "./network";
import { wagmiConfig } from "./wagmi";

let browserQueryClient: QueryClient | undefined;

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // Live data: keep the last good value on screen while the next read is in flight.
        staleTime: 1_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        retry: 2,
        retryDelay: (n) => Math.min(1_000 * 2 ** n, 8_000),
      },
    },
  });
}

function getQueryClient() {
  if (typeof window === "undefined") return makeQueryClient();
  browserQueryClient ??= makeQueryClient();
  return browserQueryClient;
}

export function Providers({ initialChainId, children }: { initialChainId: AppChainId; children: ReactNode }) {
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={getQueryClient()}>
        <NetworkProvider initialChainId={initialChainId}>{children}</NetworkProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
