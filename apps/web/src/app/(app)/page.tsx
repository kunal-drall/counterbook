import { Suspense } from "react";
import { BootShell } from "@/features/app/components/BootShell";
import { Terminal } from "@/features/app/components/Terminal";
import { chainIdFromParam } from "@/features/app/state/chain";
import { Providers } from "@/features/app/state/providers";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * The terminal is live data end to end, so it renders at request time behind Suspense; the static
 * shell is the frame and a loading line. `?network=mainnet` selects HyperEVM mainnet.
 */
export default function AppHome({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<BootShell />}>
      <TerminalEntry searchParams={searchParams} />
    </Suspense>
  );
}

async function TerminalEntry({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const chainId = chainIdFromParam(sp.network);
  return (
    <Providers initialChainId={chainId}>
      <Terminal />
    </Providers>
  );
}
