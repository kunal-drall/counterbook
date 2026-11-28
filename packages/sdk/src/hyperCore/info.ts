import { isAddress, type Address, type Hex } from 'viem';
import { INFO_API_URL } from '../network';
import type {
  Candle,
  CandleInterval,
  FrontendOpenOrder,
  L2Book,
  OpenOrder,
  OrderStatusResponse,
  SpotClearinghouseState,
  SpotMeta,
  UserFill,
} from './types';

export class HyperCoreApiError extends Error {
  readonly status: number | null;
  readonly body: string | null;
  readonly request: Record<string, unknown>;
  override readonly cause?: unknown;
  constructor(message: string, args: { status: number | null; body: string | null; request: Record<string, unknown>; cause?: unknown }) {
    super(message);
    this.name = 'HyperCoreApiError';
    this.status = args.status;
    this.body = args.body;
    this.request = args.request;
    this.cause = args.cause;
  }
}

export interface HyperCoreClientOptions {
  /** Info endpoint. Default mainnet https://api.hyperliquid.xyz/info. */
  url?: string;
  /** Per-request timeout in ms. Default 10_000. */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

function assertUser(user: string): void {
  if (!isAddress(user, { strict: false })) throw new HyperCoreApiError(`invalid user address "${user}"`, { status: null, body: null, request: { user } });
}

/**
 * Typed client for the HyperCore info endpoint (POST JSON). Methods throw `HyperCoreApiError`
 * on HTTP errors (the API answers 422 for malformed bodies), timeouts and non-JSON bodies.
 */
export function createHyperCoreClient(options: HyperCoreClientOptions = {}) {
  const url = options.url ?? INFO_API_URL[999];
  const timeoutMs = options.timeoutMs ?? 10_000;
  const doFetch = options.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));

  async function post<T>(body: Record<string, unknown>): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (cause) {
      const aborted = controller.signal.aborted;
      throw new HyperCoreApiError(aborted ? `info ${String(body.type)}: timed out after ${timeoutMs} ms` : `info ${String(body.type)}: network error`, {
        status: null,
        body: null,
        request: body,
        cause,
      });
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    if (!res.ok) {
      throw new HyperCoreApiError(`info ${String(body.type)}: HTTP ${res.status}: ${text.slice(0, 200)}`, { status: res.status, body: text, request: body });
    }
    try {
      return JSON.parse(text) as T;
    } catch (cause) {
      throw new HyperCoreApiError(`info ${String(body.type)}: response is not JSON`, { status: res.status, body: text, request: body, cause });
    }
  }

  return {
    url,
    /** Raw request for info types not wrapped here. */
    request: post,
    /** L2 book snapshot, at most 20 levels per side. Spot coins are '@<spotIndex>' (HYPE = '@107'). */
    l2Book(coin: string, opts: { nSigFigs?: 2 | 3 | 4 | 5 | null; mantissa?: 1 | 2 | 5 } = {}): Promise<L2Book> {
      return post({ type: 'l2Book', coin, ...opts });
    },
    spotMeta(): Promise<SpotMeta> {
      return post({ type: 'spotMeta' });
    },
    openOrders(user: Address, dex?: string): Promise<OpenOrder[]> {
      assertUser(user);
      return post({ type: 'openOrders', user, ...(dex !== undefined ? { dex } : {}) });
    },
    frontendOpenOrders(user: Address, dex?: string): Promise<FrontendOpenOrder[]> {
      assertUser(user);
      return post({ type: 'frontendOpenOrders', user, ...(dex !== undefined ? { dex } : {}) });
    },
    /** At most 2000 most recent fills. */
    userFills(user: Address, opts: { aggregateByTime?: boolean } = {}): Promise<UserFill[]> {
      assertUser(user);
      return post({ type: 'userFills', user, ...opts });
    },
    /**
     * Order status by oid (number / bigint) or cloid (16-byte hex string, e.g. from
     * `MakerOrderPlaced.cloid` via `cloidToHex`).
     */
    orderStatus(user: Address, oidOrCloid: number | bigint | Hex): Promise<OrderStatusResponse> {
      assertUser(user);
      const oid = typeof oidOrCloid === 'string' ? oidOrCloid : Number(oidOrCloid);
      if (typeof oid === 'number' && !Number.isSafeInteger(oid)) {
        throw new HyperCoreApiError(`oid ${String(oidOrCloid)} exceeds Number.MAX_SAFE_INTEGER`, { status: null, body: null, request: { oid: String(oidOrCloid) } });
      }
      return post({ type: 'orderStatus', user, oid });
    },
    spotClearinghouseState(user: Address): Promise<SpotClearinghouseState> {
      assertUser(user);
      return post({ type: 'spotClearinghouseState', user });
    },
    /** Only the most recent 5000 candles are available. Times are epoch ms. */
    candleSnapshot(req: { coin: string; interval: CandleInterval; startTime: number; endTime?: number }): Promise<Candle[]> {
      return post({ type: 'candleSnapshot', req });
    },
  };
}

export type HyperCoreClient = ReturnType<typeof createHyperCoreClient>;

/** Mainnet info client (https://api.hyperliquid.xyz/info). */
export const hyperCore: HyperCoreClient = createHyperCoreClient({ url: INFO_API_URL[999] });

/** Testnet info client (https://api.hyperliquid-testnet.xyz/info). */
export const hyperCoreTestnet: HyperCoreClient = createHyperCoreClient({ url: INFO_API_URL[998] });

/** uint128 cloid (e.g. from the MakerOrderPlaced event) to the 16-byte hex string the API uses. */
export function cloidToHex(cloid: bigint): Hex {
  if (cloid < 0n || cloid >= 1n << 128n) throw new RangeError('cloid must be a uint128');
  return `0x${cloid.toString(16).padStart(32, '0')}`;
}

/** 16-byte hex cloid from the API back to uint128. */
export function cloidFromHex(cloid: string): bigint {
  if (!/^0x[0-9a-fA-F]{1,32}$/.test(cloid)) throw new SyntaxError(`not a 16-byte hex cloid: ${cloid}`);
  return BigInt(cloid);
}
