// Public gateway for the hosted devnet (hosted.mjs, deploy/railway). The only port that is reachable from
// outside the container. It serves three things:
//
//   POST /rpc       read-only JSON-RPC to anvil: an allowlist of read methods, checked per item in a batch.
//                   Everything else (eth_sendTransaction, eth_sendRawTransaction, anvil_*, evm_*,
//                   hardhat_*, debug_*, personal_*, txpool_*, ...) gets a JSON-RPC error and never reaches
//                   anvil, whose dev accounts are unlocked and whose keys are public. eth_accounts answers [].
//   POST /hl/info   the simulated HyperCore info API (POST /info on the simulator), for the info types the app
//                   uses. No other simulator endpoint is reachable.
//   everything else the Next.js app (next start on an internal port).
//
// Bodies are size-limited and every client IP has a token bucket for /rpc and /hl/info. anvil and the
// simulator listen on 127.0.0.1 only; the scenario loop writes to them directly, never through here.
import http from 'node:http';

export const RPC_ALLOW = new Set([
  'eth_chainId',
  'net_version',
  'web3_clientVersion',
  'eth_blockNumber',
  'eth_getBlockByNumber',
  'eth_getBlockByHash',
  'eth_call',
  'eth_estimateGas',
  'eth_getLogs',
  'eth_getBalance',
  'eth_getCode',
  'eth_getStorageAt',
  'eth_getTransactionByHash',
  'eth_getTransactionReceipt',
  'eth_gasPrice',
  'eth_feeHistory',
  'eth_maxPriorityFeePerGas',
  'eth_getTransactionCount',
]);

/** Info types the app and SDK send (packages/sdk/src/hyperCore/info.ts, apps/web useHyperCore). */
export const INFO_ALLOW = new Set([
  'l2Book',
  'spotMeta',
  'openOrders',
  'frontendOpenOrders',
  'userFills',
  'orderStatus',
  'historicalOrders',
  'spotClearinghouseState',
  'candleSnapshot',
]);

const MAX_BODY = 256 * 1024;
const MAX_BATCH = 100;
/** eth_call / eth_estimateGas gas cap (the block gas limit is 100M; no view the app reads needs more). */
const MAX_CALL_GAS = 30_000_000n;

const READ_ONLY_MSG = 'This hosted devnet is read-only: only read methods are served.';

/** Token bucket per key: `capacity` tokens, refilled at `perSec`. */
function buckets(capacity, perSec) {
  const m = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, b] of m) if (now - b.t > 120_000) m.delete(k);
  }, 60_000).unref();
  return (key, cost = 1) => {
    const now = Date.now();
    let b = m.get(key);
    if (!b) {
      b = { tokens: capacity, t: now };
      m.set(key, b);
    }
    b.tokens = Math.min(capacity, b.tokens + ((now - b.t) / 1000) * perSec);
    b.t = now;
    if (b.tokens < cost) return false;
    b.tokens -= cost;
    return true;
  };
}

function clientIp(req) {
  const real = req.headers['x-real-ip'];
  if (typeof real === 'string' && real) return real.trim();
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff) return xff.split(',')[0].trim();
  return req.socket.remoteAddress ?? 'unknown';
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > limit) {
      reject(Object.assign(new Error('request body too large'), { status: 413 }));
      req.resume();
      return;
    }
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res, status, body, extra = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra });
  res.end(text);
}

const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

/** Returns a response object for a disallowed or malformed item, or null when the item may go to anvil. */
function screen(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.method !== 'string') {
    return rpcError(item?.id, -32600, 'Invalid request');
  }
  if (item.method === 'eth_accounts') return { jsonrpc: '2.0', id: item.id ?? null, result: [] };
  if (!RPC_ALLOW.has(item.method)) return rpcError(item.id, -32601, `${item.method} is not available. ${READ_ONLY_MSG}`);
  if (item.params !== undefined && !Array.isArray(item.params)) return rpcError(item.id, -32602, 'params must be an array');
  if ((item.method === 'eth_call' || item.method === 'eth_estimateGas') && item.params?.[0] && typeof item.params[0] === 'object') {
    try {
      if (item.params[0].gas != null && BigInt(item.params[0].gas) > MAX_CALL_GAS) item.params[0].gas = `0x${MAX_CALL_GAS.toString(16)}`;
    } catch {
      return rpcError(item.id, -32602, 'invalid gas');
    }
  }
  return null;
}

/**
 * POSTs `payload` to an internal service. Connection failures are retried for `retryMs`: the replay loop
 * restarts the simulator between runs (a second or two), and visitors' requests wait it out instead of failing.
 */
async function forwardJson(url, payload, timeoutMs = 15_000, retryMs = 8_000) {
  const until = Date.now() + retryMs;
  for (;;) {
    try {
      return await forwardOnce(url, payload, timeoutMs);
    } catch (e) {
      if (e?.name === 'AbortError' || Date.now() >= until) throw e;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

async function forwardOnce(url, payload, timeoutMs) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    return { status: res.status, text: await res.text() };
  } finally {
    clearTimeout(t);
  }
}

async function handleRpc(req, res, { rpcUrl, allow }) {
  let text;
  try {
    text = await readBody(req, MAX_BODY);
  } catch (e) {
    return send(res, e.status ?? 400, rpcError(null, -32600, e.message));
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return send(res, 200, rpcError(null, -32700, 'Parse error'));
  }
  const batch = Array.isArray(body);
  const items = batch ? body : [body];
  if (batch && items.length === 0) return send(res, 200, rpcError(null, -32600, 'Empty batch'));
  if (items.length > MAX_BATCH) return send(res, 200, rpcError(null, -32600, `Batch too large (max ${MAX_BATCH})`));
  if (!allow(clientIp(req), items.length)) {
    return send(res, 429, batch ? items.map((i) => rpcError(i?.id, -32005, 'Rate limited')) : rpcError(body?.id, -32005, 'Rate limited'), { 'retry-after': '2' });
  }

  const out = new Array(items.length);
  const pass = [];
  items.forEach((item, i) => {
    const r = screen(item);
    if (r) out[i] = r;
    else pass.push(i);
  });
  if (pass.length) {
    try {
      const fwd = pass.map((i, n) => ({ jsonrpc: '2.0', id: n, method: items[i].method, params: items[i].params ?? [] }));
      const { text: up } = await forwardJson(rpcUrl, fwd);
      const answers = JSON.parse(up);
      const byId = new Map((Array.isArray(answers) ? answers : [answers]).map((a) => [a.id, a]));
      pass.forEach((i, n) => {
        const a = byId.get(n);
        out[i] = a
          ? { jsonrpc: '2.0', id: items[i].id ?? null, ...(a.error ? { error: a.error } : { result: a.result }) }
          : rpcError(items[i].id, -32603, 'No response from the devnet chain');
      });
    } catch {
      for (const i of pass) out[i] = rpcError(items[i].id, -32603, 'The devnet chain is restarting; retry in a moment');
    }
  }
  return send(res, 200, batch ? out : out[0]);
}

/** Info types the simulator answers by asking the mainnet info API (cached briefly); capped for the whole gateway. */
const MAINNET_PROXIED = new Set(['candleSnapshot', 'spotMeta']);

async function handleInfo(req, res, { infoUrl, allow, allowGlobal, allowMainnet }) {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' }, { allow: 'POST' });
  if (!allow(clientIp(req)) || !allowGlobal('all')) return send(res, 429, { error: 'Rate limited' }, { 'retry-after': '2' });
  let body;
  try {
    body = JSON.parse(await readBody(req, 16 * 1024));
  } catch (e) {
    return send(res, e.status ?? 400, { error: e.status ? e.message : 'invalid JSON' });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) || !INFO_ALLOW.has(body.type)) {
    return send(res, 400, { error: `info type ${JSON.stringify(body?.type ?? null)} is not served by the hosted devnet` });
  }
  if (MAINNET_PROXIED.has(body.type) && !allowMainnet('all')) return send(res, 429, { error: 'Rate limited' }, { 'retry-after': '5' });
  try {
    // Right after a restart the simulator may answer 5xx until its first mirror tick; wait that out too.
    const until = Date.now() + 12_000;
    let r = await forwardJson(infoUrl, body, 10_000, 12_000);
    while (r.status >= 500 && Date.now() < until) {
      await new Promise((ok) => setTimeout(ok, 500));
      r = await forwardJson(infoUrl, body, 10_000, Math.max(0, until - Date.now()));
    }
    return send(res, r.status, r.text);
  } catch {
    return send(res, 503, { error: 'The simulated HyperCore is restarting; retry in a moment' });
  }
}

/** Streams any other request to the Next.js app. */
function proxyApp(req, res, appPort) {
  const headers = { ...req.headers, 'x-forwarded-for': clientIp(req), 'x-forwarded-proto': req.headers['x-forwarded-proto'] ?? 'https' };
  const up = http.request({ host: '127.0.0.1', port: appPort, method: req.method, path: req.url, headers }, (r) => {
    res.writeHead(r.statusCode ?? 502, r.headers);
    r.pipe(res);
  });
  up.on('error', () => {
    if (!res.headersSent) send(res, 503, { error: 'The app is starting; retry in a moment' }, { 'retry-after': '5' });
    else res.destroy();
  });
  req.pipe(up);
}

/**
 * Starts the gateway on 0.0.0.0:`port`. `rpcUrl` and `infoUrl` are the internal anvil and simulator URLs;
 * `appPort` is next start's internal port.
 */
export function startGateway({ port, appPort, rpcUrl, infoUrl, log = console.log }) {
  const rpcAllow = buckets(Number(process.env.GATEWAY_RPC_BURST ?? 600), Number(process.env.GATEWAY_RPC_PER_SEC ?? 40));
  const infoAllow = buckets(Number(process.env.GATEWAY_INFO_BURST ?? 60), Number(process.env.GATEWAY_INFO_PER_SEC ?? 6));
  const infoGlobal = buckets(Number(process.env.GATEWAY_INFO_GLOBAL_BURST ?? 400), Number(process.env.GATEWAY_INFO_GLOBAL_PER_SEC ?? 100));
  // Keeps visitors from spending the container's mainnet info API allowance (the mirror's fallback source).
  const infoMainnet = buckets(Number(process.env.GATEWAY_INFO_MAINNET_BURST ?? 30), Number(process.env.GATEWAY_INFO_MAINNET_PER_SEC ?? 2));
  const server = http.createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (path === '/rpc') {
      if (req.method === 'OPTIONS') return send(res, 204, '');
      if (req.method !== 'POST') return send(res, 405, rpcError(null, -32600, 'POST JSON-RPC only'), { allow: 'POST' });
      return void handleRpc(req, res, { rpcUrl, allow: rpcAllow });
    }
    if (path === '/hl/info') return void handleInfo(req, res, { infoUrl, allow: infoAllow, allowGlobal: infoGlobal, allowMainnet: infoMainnet });
    if (path === '/healthz') return send(res, 200, { ok: true });
    return proxyApp(req, res, appPort);
  });
  server.on('upgrade', (_req, socket) => socket.destroy()); // no WebSockets: nothing here streams
  server.headersTimeout = 20_000;
  server.requestTimeout = 30_000;
  server.listen(port, '0.0.0.0', () => log(`gateway on :${port} (/rpc read-only to anvil, /hl/info to the simulator, the rest to the app on :${appPort})`));
  return server;
}
