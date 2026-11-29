// Reads the real HyperCore market for HYPE/USDC from HyperEVM mainnet and writes it into the local
// precompile mocks. Primary source: eth_call to the mainnet precompiles 0x080e (bbo 10107), 0x0807
// (oraclePx 159) and 0x0808 (spotPx 107) through @counterbook/sdk's readMarketSnapshot, exactly what the
// hook reads on chain. If the public RPC refuses (rate limit, outage), the same HyperCore values are
// taken from the info API (l2Book top of book, perp oraclePx), and the source is reported.
import { createPublicClient, http } from 'viem';
import { MANDATE_HYPE_USDC, readMarketSnapshot } from '@counterbook/sdk';
import { ADDR, MAINNET_INFO_URL, MAINNET_RPC_URL, MANDATE, setStorage, slots } from './common.mjs';

const mainnet = createPublicClient({ transport: http(MAINNET_RPC_URL, { batch: true, timeout: 5_000, retryCount: 0 }) });

async function info(body) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 5_000);
  try {
    const res = await fetch(MAINNET_INFO_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`info ${body.type}: HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

/** Human decimal string -> integer scaled by 10^decimals (exact, no float). */
export function scaleDecimal(s, decimals) {
  const [i, f = ''] = String(s).split('.');
  return BigInt(i + f.padEnd(decimals, '0').slice(0, decimals));
}

/**
 * One read of the real market. Returns raw precompile units:
 * bid / ask / spotPx scaled 10^(8 - szDecimals), oraclePx scaled 10^(6 - szDecimals).
 */
export async function readMainnetMarket() {
  try {
    const s = await readMarketSnapshot(mainnet, MANDATE_HYPE_USDC);
    if (s.ok) {
      return { source: 'precompile', bid: s.raw.bid, ask: s.raw.ask, oraclePx: s.raw.oraclePx, spotPx: s.raw.spotPx, mainnetBlock: s.blockNumber };
    }
    throw new Error(s.failures.map((f) => f.message).join('; '));
  } catch (e) {
    // Fallback: the same HyperCore state through the info API.
    const [book, ctx] = await Promise.all([info({ type: 'l2Book', coin: MANDATE.coin }), info({ type: 'metaAndAssetCtxs' })]);
    const bidPx = book?.levels?.[0]?.[0]?.px;
    const askPx = book?.levels?.[1]?.[0]?.px;
    const oracle = ctx?.[1]?.[MANDATE.perpIndex]?.oraclePx;
    if (!bidPx || !askPx || !oracle) throw new Error(`mainnet market read failed (${e instanceof Error ? e.message : e})`);
    const spotDec = 8 - MANDATE.szDecimals;
    return {
      source: 'info-api',
      bid: scaleDecimal(bidPx, spotDec),
      ask: scaleDecimal(askPx, spotDec),
      oraclePx: scaleDecimal(oracle, 6 - MANDATE.szDecimals),
      spotPx: null,
      mainnetBlock: null,
      error: e instanceof Error ? e.message.split('\n')[0] : String(e),
    };
  }
}

/** Writes a market read into the mocks' storage (anvil_setStorageAt; takes effect immediately). */
export async function writeMarket(m) {
  await Promise.all([
    setStorage(ADDR.bbo, slots.bid(MANDATE.spotAsset), m.bid),
    setStorage(ADDR.bbo, slots.ask(MANDATE.spotAsset), m.ask),
    setStorage(ADDR.oraclePx, slots.px(MANDATE.perpIndex), m.oraclePx),
    ...(m.spotPx != null ? [setStorage(ADDR.spotPx, slots.px(MANDATE.spotIndex), m.spotPx)] : []),
  ]);
}

export async function mainnetL2Book(coin = MANDATE.coin) {
  return info({ type: 'l2Book', coin });
}

export { info as mainnetInfo };
