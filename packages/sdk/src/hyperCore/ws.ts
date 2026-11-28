/**
 * HyperCore WebSocket helper (docs: Websocket, Subscriptions, Timeouts and heartbeats).
 *
 * - One shared socket per URL; identical subscriptions share one server subscription.
 * - Heartbeat: the server closes a connection it hasn't sent anything on for 60 s, so we send
 *   `{ "method": "ping" }` every 50 s (server answers `{ "channel": "pong" }`).
 * - Reconnect: the docs say servers may disconnect without notice and clients must reconnect.
 *   We reconnect with exponential backoff (0.5 s .. 30 s, with jitter) and resubscribe; the
 *   subscription ack re-sends a snapshot (`isSnapshot: true` for user feeds), so missed data
 *   arrives on reconnect.
 * - `orderUpdates` payloads carry no user field, so each `orderUpdates` user gets its own socket.
 */
import type { Address } from 'viem';
import { WS_URL } from '../network';
import type { L2Book, WsBbo, WsOrder, WsTrade, WsUserFills } from './types';

export interface WsChannelMap {
  l2Book: { params: { coin: string; nSigFigs?: 2 | 3 | 4 | 5 | null; mantissa?: 1 | 2 | 5 }; data: L2Book };
  trades: { params: { coin: string }; data: WsTrade[] };
  bbo: { params: { coin: string }; data: WsBbo };
  orderUpdates: { params: { user: Address }; data: WsOrder[] };
  userFills: { params: { user: Address; aggregateByTime?: boolean }; data: WsUserFills };
}
export type WsChannel = keyof WsChannelMap;

export type WsStatus = 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
}
export type WebSocketCtor = new (url: string) => WebSocketLike;

export interface SubscribeOptions {
  /** Default mainnet wss://api.hyperliquid.xyz/ws (testnet: WS_URL[998]). */
  url?: string;
  /** WebSocket implementation. Default: global `WebSocket` (browsers, Node >= 22). */
  WebSocket?: WebSocketCtor;
  onStatus?: (status: WsStatus) => void;
  /** Server `error` channel messages and socket errors. */
  onError?: (error: Error) => void;
  /** Heartbeat interval. Default 50_000 ms. */
  pingIntervalMs?: number;
}

const OPEN = 1;

interface Listener {
  id: number;
  onMessage: (data: unknown) => void;
  onStatus?: (s: WsStatus) => void;
  onError?: (e: Error) => void;
}

interface ServerSub {
  key: string;
  channel: WsChannel;
  subscription: Record<string, unknown>;
  listeners: Map<number, Listener>;
}

function stableKey(subscription: Record<string, unknown>): string {
  const keys = Object.keys(subscription).sort();
  return JSON.stringify(keys.map((k) => [k, subscription[k]]));
}

function matches(sub: ServerSub, channel: string, data: unknown): boolean {
  if (sub.channel !== channel) return false;
  const p = sub.subscription;
  switch (sub.channel) {
    case 'l2Book':
    case 'bbo':
      return (data as { coin?: string })?.coin === p.coin;
    case 'trades':
      return Array.isArray(data) && (data.length === 0 || (data[0] as WsTrade)?.coin === p.coin);
    case 'userFills':
      return String((data as { user?: string })?.user ?? '').toLowerCase() === String(p.user).toLowerCase();
    case 'orderUpdates':
      return true; // one socket per user, see connectionKey
    default:
      return false;
  }
}

class Connection {
  private ws: WebSocketLike | null = null;
  private readonly subs = new Map<string, ServerSub>();
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private lastMessageAt = 0;
  private status: WsStatus = 'closed';
  private disposed = false;

  constructor(
    readonly key: string,
    private readonly url: string,
    private readonly Ctor: WebSocketCtor,
    private readonly pingIntervalMs: number,
    private readonly onEmpty: () => void,
  ) {}

  add(channel: WsChannel, subscription: Record<string, unknown>, listener: Listener): void {
    const key = stableKey(subscription);
    let sub = this.subs.get(key);
    const isNew = !sub;
    if (!sub) {
      sub = { key, channel, subscription, listeners: new Map() };
      this.subs.set(key, sub);
    }
    sub.listeners.set(listener.id, listener);
    listener.onStatus?.(this.status);
    if (!this.ws) {
      if (!this.reconnectTimer) this.connect(); // else: the pending reconnect will subscribe it
    } else if (isNew && this.ws.readyState === OPEN) this.send({ method: 'subscribe', subscription });
  }

  remove(listenerId: number): void {
    for (const [key, sub] of this.subs) {
      if (!sub.listeners.delete(listenerId)) continue;
      if (sub.listeners.size === 0) {
        this.subs.delete(key);
        if (this.ws?.readyState === OPEN) this.send({ method: 'unsubscribe', subscription: sub.subscription });
      }
    }
    if (this.subs.size === 0) this.dispose();
  }

  private send(msg: unknown): void {
    try {
      this.ws?.send(JSON.stringify(msg));
    } catch (e) {
      this.emitError(e instanceof Error ? e : new Error(String(e)));
    }
  }

  private setStatus(s: WsStatus): void {
    this.status = s;
    for (const sub of this.subs.values()) for (const l of sub.listeners.values()) l.onStatus?.(s);
  }

  private emitError(e: Error): void {
    for (const sub of this.subs.values()) for (const l of sub.listeners.values()) l.onError?.(e);
  }

  private connect(): void {
    if (this.disposed) return;
    this.setStatus(this.attempt === 0 ? 'connecting' : 'reconnecting');
    let ws: WebSocketLike;
    try {
      ws = new this.Ctor(this.url);
    } catch (e) {
      this.emitError(e instanceof Error ? e : new Error(String(e)));
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.lastMessageAt = Date.now();
      this.setStatus('open');
      for (const sub of this.subs.values()) this.send({ method: 'subscribe', subscription: sub.subscription });
      this.startPing();
    };
    ws.onmessage = (ev) => {
      this.lastMessageAt = Date.now();
      this.attempt = 0;
      let msg: { channel?: string; data?: unknown };
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
      } catch {
        return;
      }
      const channel = msg.channel;
      if (!channel || channel === 'pong' || channel === 'subscriptionResponse') return;
      if (channel === 'error') {
        this.emitError(new Error(`HyperCore ws error: ${typeof msg.data === 'string' ? msg.data : JSON.stringify(msg.data)}`));
        return;
      }
      for (const sub of this.subs.values()) {
        if (!matches(sub, channel, msg.data)) continue;
        for (const l of sub.listeners.values()) {
          try {
            l.onMessage(msg.data);
          } catch (e) {
            l.onError?.(e instanceof Error ? e : new Error(String(e)));
          }
        }
      }
    };
    ws.onerror = () => {
      this.emitError(new Error(`HyperCore ws: socket error on ${this.url}`));
    };
    ws.onclose = () => {
      this.stopPing();
      if (this.ws === ws) this.ws = null;
      if (this.disposed || this.subs.size === 0) {
        this.setStatus('closed');
        return;
      }
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer) return;
    this.setStatus('reconnecting');
    const base = Math.min(30_000, 500 * 2 ** this.attempt);
    const delay = base / 2 + Math.random() * (base / 2);
    this.attempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (!this.ws || this.ws.readyState !== OPEN) return;
      // Nothing (not even a pong) for 1.5 intervals: treat the socket as dead and reconnect.
      if (Date.now() - this.lastMessageAt > this.pingIntervalMs * 1.5 + 5_000) {
        this.ws.close(4000, 'heartbeat timeout');
        return;
      }
      this.send({ method: 'ping' });
    }, this.pingIntervalMs);
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  private dispose(): void {
    this.disposed = true;
    this.stopPing();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const ws = this.ws;
    this.ws = null;
    try {
      ws?.close(1000, 'no subscriptions');
    } catch {
      /* already closed */
    }
    this.setStatus('closed');
    this.onEmpty();
  }
}

const connections = new Map<string, Connection>();
let nextListenerId = 1;

/**
 * Subscribe to a HyperCore WebSocket channel. Returns an unsubscribe function.
 *
 * ```ts
 * const off = subscribe('bbo', { coin: '@107' }, (d) => console.log(d.bbo));
 * // later
 * off();
 * ```
 * Throws if no WebSocket implementation is available (pass `opts.WebSocket` on old Node).
 */
export function subscribe<C extends WsChannel>(
  channel: C,
  params: WsChannelMap[C]['params'],
  onMessage: (data: WsChannelMap[C]['data']) => void,
  opts: SubscribeOptions = {},
): () => void {
  const Ctor = opts.WebSocket ?? (globalThis as { WebSocket?: WebSocketCtor }).WebSocket;
  if (!Ctor) throw new Error('No WebSocket implementation: pass opts.WebSocket (browsers and Node >= 22 have a global one)');
  const url = opts.url ?? WS_URL[999];
  const subscription: Record<string, unknown> = { type: channel };
  for (const [k, v] of Object.entries(params)) if (v !== undefined) subscription[k] = v;
  const connKey = channel === 'orderUpdates' ? `${url}#orderUpdates:${String((params as { user: string }).user).toLowerCase()}` : url;
  let conn = connections.get(connKey);
  if (!conn) {
    conn = new Connection(connKey, url, Ctor, opts.pingIntervalMs ?? 50_000, () => connections.delete(connKey));
    connections.set(connKey, conn);
  }
  const id = nextListenerId++;
  conn.add(channel, subscription, {
    id,
    onMessage: onMessage as (d: unknown) => void,
    onStatus: opts.onStatus,
    onError: opts.onError,
  });
  let active = true;
  const c = conn;
  return () => {
    if (!active) return;
    active = false;
    c.remove(id);
  };
}
