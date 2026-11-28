import { cacheLife } from "next/cache";
import type { NextRequest } from "next/server";
import { readSnapshot } from "@/features/app/data/snapshot";
import { chainIdFromParam, type AppChainId } from "@/features/app/state/chain";

/**
 * GET /api/snapshot?chain=998|999
 *
 * One block's reads (HyperCore precompiles via eth_call, plus vault and hook views once deployed),
 * shared by every viewer for about a second so the public HyperEVM RPC sees at most about one
 * batched request per second per chain from this deployment. The browser can also read directly
 * (Inspector, "Read path"), and the response carries the raw calldata and return bytes either way.
 */
export async function GET(request: NextRequest) {
  const chainId = chainIdFromParam(request.nextUrl.searchParams.get("chain"));
  try {
    const snapshot = await cachedSnapshot(chainId);
    return Response.json(snapshot, {
      headers: { "Cache-Control": "public, max-age=0, s-maxage=1, stale-while-revalidate=2" },
    });
  } catch (e) {
    const message = e instanceof Error ? e.message.split("\n")[0] : "Snapshot read failed";
    return Response.json({ error: message }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}

async function cachedSnapshot(chainId: AppChainId) {
  "use cache";
  cacheLife({ stale: 1, revalidate: 1, expire: 4 });
  return readSnapshot(chainId, "server");
}
