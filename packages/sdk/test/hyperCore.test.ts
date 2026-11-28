import { afterEach, describe, expect, it, vi } from 'vitest';
import { cloidFromHex, cloidToHex, createHyperCoreClient, HyperCoreApiError, subscribe, type WebSocketLike } from '../src';

const USER = '0x2ad22b8c322e3322461aa339f60193576aa34698' as const;

function fakeFetch(respond: (body: Record<string, unknown>) => { status?: number; json?: unknown; text?: string }) {
  const bodies: Record<string, unknown>[] = [];
  const fn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    const r = respond(body);
    return new Response(r.text ?? JSON.stringify(r.json ?? null), { status: r.status ?? 200 });
  });
  return { fn: fn as unknown as typeof fetch, bodies };
}

describe('info client request bodies (docs: info endpoint)', () => {
  it('sends the documented request shapes', async () => {
    const f = fakeFetch(() => ({ json: [] }));
    const c = createHyperCoreClient({ url: 'https://api.hyperliquid.xyz/info', fetch: f.fn });
    await c.l2Book('@107');
    await c.l2Book('@107', { nSigFigs: 5, mantissa: 2 });
    await c.spotMeta();
    await c.openOrders(USER);
    await c.frontendOpenOrders(USER);
    await c.userFills(USER);
    await c.orderStatus(USER, 618846321288);
    await c.orderStatus(USER, cloidToHex(0x1993b783ba91bc25n));
    await c.spotClearinghouseState(USER);
    await c.candleSnapshot({ coin: '@107', interval: '1m', startTime: 1, endTime: 2 });
    expect(f.bodies).toEqual([
      { type: 'l2Book', coin: '@107' },
      { type: 'l2Book', coin: '@107', nSigFigs: 5, mantissa: 2 },
      { type: 'spotMeta' },
      { type: 'openOrders', user: USER },
      { type: 'frontendOpenOrders', user: USER },
      { type: 'userFills', user: USER },
      { type: 'orderStatus', user: USER, oid: 618846321288 },
      { type: 'orderStatus', user: USER, oid: '0x00000000000000001993b783ba91bc25' },
      { type: 'spotClearinghouseState', user: USER },
      { type: 'candleSnapshot', req: { coin: '@107', interval: '1m', startTime: 1, endTime: 2 } },
    ]);
  });

  it('surfaces HTTP 422 and bad input as HyperCoreApiError', async () => {
    const f = fakeFetch(() => ({ status: 422, text: 'Failed to deserialize the JSON body into the target type' }));
    const c = createHyperCoreClient({ fetch: f.fn });
    await expect(c.spotMeta()).rejects.toMatchObject({ name: 'HyperCoreApiError', status: 422 });
    expect(() => c.openOrders('0xnope' as `0x${string}`)).toThrow(HyperCoreApiError);
  });

  it('cloid helpers', () => {
    expect(cloidToHex(1n)).toBe('0x00000000000000000000000000000001');
    expect(cloidFromHex('0x00000000000000001993b783ba91bc25')).toBe(0x1993b783ba91bc25n);
    expect(() => cloidToHex(1n << 128n)).toThrow();
  });
});

class FakeSocket implements WebSocketLike {
  static instances: FakeSocket[] = [];
  readyState = 0;
  sent: unknown[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
    this.onclose?.({});
  }
  // test helpers
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  push(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  drop() {
    this.readyState = 3;
    this.onclose?.({});
  }
}

describe('subscribe (WebSocket helper)', () => {
  afterEach(() => {
    vi.useRealTimers();
    FakeSocket.instances = [];
  });

  it('subscribes, routes by coin, pings, reconnects and unsubscribes', () => {
    vi.useFakeTimers();
    const url = 'wss://test.invalid/ws';
    const bbo: unknown[] = [];
    const book: unknown[] = [];
    const statuses: string[] = [];
    const offBbo = subscribe('bbo', { coin: '@107' }, (d) => bbo.push(d), { url, WebSocket: FakeSocket, onStatus: (s) => statuses.push(s) });
    const offBook = subscribe('l2Book', { coin: '@107' }, (d) => book.push(d), { url, WebSocket: FakeSocket });
    expect(FakeSocket.instances).toHaveLength(1); // shared socket per URL
    const ws = FakeSocket.instances[0]!;
    ws.open();
    expect(ws.sent).toEqual([
      { method: 'subscribe', subscription: { type: 'bbo', coin: '@107' } },
      { method: 'subscribe', subscription: { type: 'l2Book', coin: '@107' } },
    ]);
    ws.push({ channel: 'subscriptionResponse', data: {} });
    ws.push({ channel: 'bbo', data: { coin: '@107', time: 1, bbo: [{ px: '62.5', sz: '1', n: 1 }, null] } });
    ws.push({ channel: 'bbo', data: { coin: '@1', time: 1, bbo: [null, null] } }); // other coin ignored
    ws.push({ channel: 'l2Book', data: { coin: '@107', time: 1, levels: [[], []] } });
    expect(bbo).toHaveLength(1);
    expect(book).toHaveLength(1);

    vi.advanceTimersByTime(50_000);
    expect(ws.sent.at(-1)).toEqual({ method: 'ping' });
    ws.push({ channel: 'pong' });

    ws.drop();
    expect(statuses.at(-1)).toBe('reconnecting');
    vi.advanceTimersByTime(1_000);
    expect(FakeSocket.instances).toHaveLength(2);
    const ws2 = FakeSocket.instances[1]!;
    ws2.open();
    expect(ws2.sent).toHaveLength(2); // resubscribed both
    offBook();
    expect(ws2.sent.at(-1)).toEqual({ method: 'unsubscribe', subscription: { type: 'l2Book', coin: '@107' } });
    offBbo();
    expect(ws2.readyState).toBe(3);
  });

  it('routes userFills by user and isolates orderUpdates per user', () => {
    const url = 'wss://test2.invalid/ws';
    const fills: unknown[] = [];
    const orders: unknown[] = [];
    const errors: Error[] = [];
    const off1 = subscribe('userFills', { user: USER }, (d) => fills.push(d), { url, WebSocket: FakeSocket, onError: (e) => errors.push(e) });
    const off2 = subscribe('orderUpdates', { user: USER }, (d) => orders.push(d), { url, WebSocket: FakeSocket });
    expect(FakeSocket.instances).toHaveLength(2);
    const [wsFills, wsOrders] = FakeSocket.instances as [FakeSocket, FakeSocket];
    wsFills.open();
    wsOrders.open();
    wsFills.push({ channel: 'userFills', data: { isSnapshot: true, user: USER.toUpperCase().replace('0X', '0x'), fills: [] } });
    wsFills.push({ channel: 'userFills', data: { user: '0x0000000000000000000000000000000000000001', fills: [] } });
    wsOrders.push({ channel: 'orderUpdates', data: [] });
    wsFills.push({ channel: 'error', data: 'Invalid subscription' });
    expect(fills).toHaveLength(1);
    expect(orders).toHaveLength(1);
    expect(errors[0]?.message).toMatch(/Invalid subscription/);
    off1();
    off2();
  });
});
