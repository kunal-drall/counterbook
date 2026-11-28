/**
 * Live HyperCore HYPE/USDC spot book for the landing page, through @counterbook/sdk:
 * the `l2Book` WebSocket subscription (the SDK reconnects and resubscribes), with
 * HTTP polling of the info API while the socket is not open. One subscription serves
 * every subscriber; this store adds the page's states (connecting, live, stale, failed),
 * a calm render rate, and pausing while the tab is hidden.
 */
import { hyperCore, MANDATE_HYPE_USDC, subscribe, type L2Book, type WsStatus } from "@counterbook/sdk";

export const BOOK_COIN = MANDATE_HYPE_USDC.coin; // "@107", HYPE/USDC spot

const RENDER_MIN_MS = 450; // calm the visual update rate
const POLL_MS = 2500;
const STALE_MS = 15_000;
const FAIL_AFTER_MS = 9_000;

export type Level = { px: number; sz: number };

export type BookStatus = "connecting" | "live" | "stale" | "failed";

export type BookSnapshot = {
  status: BookStatus;
  bids: Level[];
  asks: Level[];
  /** HyperCore timestamp of the last book, in ms. */
  time: number | null;
};

const INITIAL: BookSnapshot = { status: "connecting", bids: [], asks: [], time: null };

type RawLevel = L2Book["levels"][0][number];
type RawBook = L2Book;

function parseLevels(raw: RawLevel[] | undefined, depth: number): Level[] {
  if (!Array.isArray(raw)) return [];
  const out: Level[] = [];
  for (const l of raw.slice(0, depth)) {
    const px = Number(l.px);
    const sz = Number(l.sz);
    if (Number.isFinite(px) && Number.isFinite(sz) && px > 0) out.push({ px, sz });
  }
  return out;
}

function isRawBook(v: unknown): v is RawBook {
  if (!v || typeof v !== "object") return false;
  const b = v as Partial<RawBook>;
  return typeof b.time === "number" && Array.isArray(b.levels) && b.levels.length === 2;
}

let snapshot: BookSnapshot = INITIAL;
const listeners = new Set<() => void>();

let unsubscribe: (() => void) | null = null;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let staleTimer: ReturnType<typeof setInterval> | null = null;
let failTimer: ReturnType<typeof setTimeout> | null = null;
let pending: RawBook | null = null;
let lastRender = 0;
let renderTimer: ReturnType<typeof setTimeout> | null = null;
let lastReceived = 0;
let running = false;

function emit(next: BookSnapshot) {
  snapshot = next;
  for (const l of listeners) l();
}

function commit(raw: RawBook) {
  const bids = parseLevels(raw.levels[0], 8);
  const asks = parseLevels(raw.levels[1], 8);
  if (!bids.length || !asks.length) return;
  lastRender = performance.now();
  emit({ status: "live", bids, asks, time: raw.time });
}

function receive(raw: RawBook) {
  lastReceived = Date.now();
  if (failTimer) {
    clearTimeout(failTimer);
    failTimer = null;
  }
  pending = raw;
  const since = performance.now() - lastRender;
  if (since >= RENDER_MIN_MS) {
    commit(raw);
    pending = null;
  } else if (!renderTimer) {
    renderTimer = setTimeout(() => {
      renderTimer = null;
      if (pending) commit(pending);
      pending = null;
    }, RENDER_MIN_MS - since);
  }
}

async function pollOnce(): Promise<boolean> {
  try {
    const data: unknown = await hyperCore.l2Book(BOOK_COIN);
    if (!isRawBook(data)) return false;
    receive(data);
    return true;
  } catch {
    return false;
  }
}

function startPolling() {
  if (pollTimer || !running) return;
  const loop = async () => {
    await pollOnce();
    if (!running || !pollTimer) return;
    pollTimer = setTimeout(loop, POLL_MS);
  };
  pollTimer = setTimeout(loop, POLL_MS);
}

function stopPolling() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
}

function openSocket() {
  try {
    unsubscribe = subscribe("l2Book", { coin: BOOK_COIN }, (data) => receive(data), {
      // Keep data flowing over HTTP whenever the socket is not open.
      onStatus: (status: WsStatus) => (status === "open" ? stopPolling() : startPolling()),
    });
  } catch {
    startPolling(); // no WebSocket available
  }
}

function armFailure() {
  if (failTimer) clearTimeout(failTimer);
  failTimer = setTimeout(() => {
    failTimer = null;
    if (snapshot.status === "connecting" || snapshot.status === "stale") {
      emit({ ...snapshot, status: "failed" });
    }
  }, FAIL_AFTER_MS);
}

function start() {
  if (running) return;
  running = true;
  armFailure();
  void pollOnce(); // first paint of real data without waiting for the socket handshake
  openSocket();
  staleTimer = setInterval(() => {
    if (snapshot.status === "live" && Date.now() - lastReceived > STALE_MS) {
      emit({ ...snapshot, status: "stale" });
      armFailure();
    }
  }, 2000);
}

function stop() {
  running = false;
  stopPolling();
  for (const t of [failTimer, renderTimer]) if (t) clearTimeout(t);
  failTimer = renderTimer = null;
  if (staleTimer) clearInterval(staleTimer);
  staleTimer = null;
  unsubscribe?.();
  unsubscribe = null;
}

function onVisibility() {
  if (document.visibilityState === "hidden") stop();
  else if (listeners.size) start();
}

export function subscribeBook(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    document.addEventListener("visibilitychange", onVisibility);
    if (document.visibilityState !== "hidden") start();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      document.removeEventListener("visibilitychange", onVisibility);
      stop();
    }
  };
}

export function getBookSnapshot(): BookSnapshot {
  return snapshot;
}

export function getServerBookSnapshot(): BookSnapshot {
  return INITIAL;
}

/** Restart after a failure (the retry button). */
export function retryBook() {
  stop();
  emit({ ...snapshot, status: snapshot.bids.length ? "stale" : "connecting" });
  if (listeners.size) start();
}

/** HyperCore spot prices use at most 5 significant figures. */
export function priceDecimals(px: number): number {
  if (!(px > 0)) return 2;
  const intDigits = Math.max(1, Math.floor(Math.log10(px)) + 1);
  return Math.min(6, Math.max(0, 5 - intDigits));
}
