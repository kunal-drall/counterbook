// Simulated HyperCore for the local devnet.
//
// Mirror: every MIRROR_INTERVAL_MS (default 1000) reads the REAL HyperEVM mainnet precompiles
// bbo(10107), oraclePx(159) and spotPx(107) and writes them into the local mocks, so every price on
// the devnet is the live mainnet price.
//
// Exchange: watches the local CoreWriter's RawAction logs, decodes them with @counterbook/sdk's
// decodeCoreAction and applies them HYPERCORE_DELAY_BLOCKS (default 2) blocks later with Hyperliquid
// semantics:
//  - limit orders (action 1) on @107 rest and fill when the live mirrored book crosses them; an ALO
//    that would cross on arrival is rejected silently; IOC takes liquidity from the mirrored book;
//    maker fills pay 0.040% and taker fills 0.070% (Hyperliquid base tier), charged in the token received
//  - cancel by cloid (11) and by oid (10)
//  - send asset (13) to a token's system address is a HyperCore -> HyperEVM transfer: it debits the
//    Core balance, credits the sender's EVM address (native HYPE via anvil_setBalance, USDC by minting
//    the mock token) and, for non-HYPE tokens, charges 200k gas at the current base fee in HYPE on Core
//  - spot send (6) between Core accounts (used once, to activate the CoreAgent)
//  - an account that has never received a Core asset doesn't exist (0x0810 false) and its actions are ignored
// EVM -> HyperCore bridging (native HYPE to 0x2222..2222, USDC through the CoreDepositWallet mock) credits
// the sender's Core balance after the same delay. Core balances live in the 0x0801 mock's storage.
//
// Info API on http://127.0.0.1:8547/info for the simulated accounts (openOrders, frontendOpenOrders,
// userFills, orderStatus, historicalOrders, spotClearinghouseState) and l2Book for @107 (the mainnet
// book with the simulated resting orders merged in). Every other request is proxied to the mainnet
// info API. GET /devnet/state dumps the simulator state.
import http from 'node:http';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeEventLog, getAddress } from 'viem';
import { cloidToHex, coreSystemAddress, decodeCoreAction, pxRules } from '@counterbook/sdk';
import {
  ADDR,
  INFO_PORT,
  MANDATE,
  ROLE,
  STATE_DIR,
  ensureStateDir,
  makeLogger,
  packBalance,
  readRecord,
  rpc,
  setStorage,
  sleep,
  slots,
} from './lib/common.mjs';
import { cdwAbi, coreWriterAbi, hypeSystemAbi, mockUsdcAbi, publicClient, walletFor } from './lib/chain.mjs';
import { mainnetInfo, readMainnetMarket, scaleDecimal, writeMarket } from './lib/mirror.mjs';

const DELAY = BigInt(process.env.HYPERCORE_DELAY_BLOCKS ?? 2);
const MIRROR_MS = Number(process.env.MIRROR_INTERVAL_MS ?? 1000);
const MAKER_FEE_PIPS = 400n; // 0.040%
const TAKER_FEE_PIPS = 700n; // 0.070%
const TRANSFER_GAS = 200_000n;
const SZ_DEC = MANDATE.szDecimals;
const PX_SCALE = 10n ** BigInt(SZ_DEC); // precompile spot units (10^(8 - szDec)) -> CoreWriter units (1e8)
const SPOT_DEX = 0xffffffff;
const BASE = MANDATE.tokenBase;
const QUOTE = MANDATE.tokenQuote;
const TOKEN_NAME = { [BASE]: 'HYPE', [QUOTE]: 'USDC' };
const STATE_FILE = join(ensureStateDir(), 'hypercore-state.json');

const log = makeLogger('hypercore', 'hypercore.log');
const record = readRecord();
const LABELS = new Map([
  [record.coreAgent.toLowerCase(), 'CoreAgent'],
  [record.vault.toLowerCase(), 'vault'],
]);
const name = (a) => LABELS.get(a.toLowerCase()) ?? `${a.slice(0, 8)}…${a.slice(-4)}`;

// ------------------------------------------------------------------ state

// Keyed to this chain (anvil's genesis hash changes on every start), so a restarted simulator only resumes
// its own chain's state.
const genesis = (await rpc('eth_getBlockByNumber', ['0x0', false])).hash;
const S = {
  key: `${genesis}:${record.vault}`,
  block: 0n,
  cursors: { hype: 0, cdw: 0 },
  balances: {}, // user -> token -> { total, hold } (Core wei, bigint)
  exists: [],
  orders: [],
  fills: [],
  queue: [],
  events: [],
  nextOid: 1,
  nextTid: 1,
  market: null,
  marketAt: 0,
  marketError: null,
  stats: { actions: 0, rested: 0, aloRejected: 0, makerFills: 0, takerFills: 0, cancels: 0, coreToEvm: 0, failedTransfers: 0, bridgeCredits: 0 },
};

let chain = Promise.resolve();
/** All state changes run one after another (mirror ticks and block processing interleave). */
function serial(fn) {
  const p = chain.then(fn, fn);
  chain = p.catch(() => {});
  return p;
}

function event(kind, msg, data = {}) {
  const e = { t: Date.now(), block: Number(S.block), kind, msg, ...jsonable(data) };
  S.events.push(e);
  if (S.events.length > 500) S.events.splice(0, S.events.length - 500);
  log.info(msg);
}

function jsonable(v) {
  if (typeof v === 'bigint') return v.toString();
  if (Array.isArray(v)) return v.map(jsonable);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, jsonable(x)]));
  return v;
}

function save() {
  writeFileSync(STATE_FILE, JSON.stringify(jsonable({ ...S, events: S.events.slice(-100) })));
}

function load() {
  if (!existsSync(STATE_FILE)) return false;
  try {
    const raw = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    if (raw.key !== S.key) return false;
    const big = (x) => BigInt(x);
    S.block = big(raw.block);
    S.cursors = raw.cursors;
    S.exists = raw.exists;
    S.nextOid = raw.nextOid;
    S.nextTid = raw.nextTid;
    S.fills = raw.fills;
    S.events = raw.events ?? [];
    S.stats = raw.stats;
    for (const [u, toks] of Object.entries(raw.balances)) {
      S.balances[u] = {};
      for (const [t, b] of Object.entries(toks)) S.balances[u][t] = { total: big(b.total), hold: big(b.hold) };
    }
    S.orders = raw.orders.map((o) => ({ ...o, px: big(o.px), sz: big(o.sz), origSz: big(o.origSz), lockWei: big(o.lockWei ?? 0) }));
    S.queue = raw.queue.map((q) => ({ ...q, executeAt: big(q.executeAt), wei: q.wei != null ? big(q.wei) : undefined }));
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ balances

const lc = (a) => a.toLowerCase();

function bal(user, token) {
  const b = S.balances[lc(user)]?.[token];
  return b ? { total: b.total, hold: b.hold } : { total: 0n, hold: 0n };
}

async function setBal(user, token, total, hold) {
  if (total < 0n || hold < 0n || hold > total) throw new Error(`balance invariant for ${user} token ${token}: ${total}/${hold}`);
  S.balances[lc(user)] ??= {};
  S.balances[lc(user)][token] = { total, hold };
  await setStorage(ADDR.spotBalance, slots.balance(user, token), packBalance(total, hold));
}

async function credit(user, token, wei) {
  const b = bal(user, token);
  await setBal(user, token, b.total + wei, b.hold);
  if (!S.exists.includes(lc(user))) {
    S.exists.push(lc(user));
    await setStorage(ADDR.coreUserExists, slots.exists(user), 1n);
    event('account', `${name(user)} now exists on HyperCore (first Core asset received); coreUserExists = true`, { user });
  }
}

const free = (user, token) => {
  const b = bal(user, token);
  return b.total - b.hold;
};

// ------------------------------------------------------------------ number formatting

function human(v, decimals) {
  const neg = v < 0n;
  const s = (neg ? -v : v).toString().padStart(decimals + 1, '0');
  const i = s.slice(0, s.length - decimals);
  const f = s.slice(s.length - decimals).replace(/0+$/, '');
  return `${neg ? '-' : ''}${i}${f ? `.${f}` : ''}`;
}
const pxH = (px) => human(px, 8);
const weiH = (wei, token) => `${human(wei, MANDATE.weiDecimals)} ${TOKEN_NAME[token] ?? `token ${token}`}`;
const ceilDiv = (a, b) => (a === 0n ? 0n : (a - 1n) / b + 1n);

function touch() {
  const m = S.market;
  return m ? { bid8: BigInt(m.bid) * PX_SCALE, ask8: BigInt(m.ask) * PX_SCALE } : null;
}

// ------------------------------------------------------------------ orders and fills

function toFrontend(o) {
  return {
    coin: MANDATE.coin,
    side: o.isBuy ? 'B' : 'A',
    limitPx: pxH(o.px),
    sz: human(o.sz, 8),
    oid: o.oid,
    timestamp: o.timestamp,
    origSz: human(o.origSz, 8),
    orderType: 'Limit',
    reduceOnly: false,
    isTrigger: false,
    isPositionTpsl: false,
    triggerCondition: 'N/A',
    triggerPx: '0.0',
    children: [],
    tif: o.tif === 1 ? 'Alo' : o.tif === 3 ? 'Ioc' : 'Gtc',
    cloid: o.cloid,
  };
}

function toOpen(o) {
  const f = toFrontend(o);
  return { coin: f.coin, side: f.side, limitPx: f.limitPx, sz: f.sz, oid: f.oid, timestamp: f.timestamp, origSz: f.origSz, cloid: f.cloid };
}

async function recordFill(o, px, sz, crossed) {
  const user = o.user;
  const feePips = crossed ? TAKER_FEE_PIPS : MAKER_FEE_PIPS;
  const quoteWei = (sz * px) / 10n ** 8n; // USDC weiDecimals 8; sz and px are 1e8 units
  const startBase = bal(user, BASE).total;
  let fee;
  if (o.isBuy) {
    // Buy: pay quote, receive base; fee in the base received.
    fee = ceilDiv(sz * feePips, 1_000_000n);
    const q = bal(user, QUOTE);
    const releasedLock = crossed ? 0n : o.lockWei === undefined ? 0n : sz === o.sz ? o.lockWei : ceilDiv(sz * px, 10n ** 8n);
    await setBal(user, QUOTE, q.total - (crossed ? quoteWei : releasedLock), q.hold - releasedLock);
    if (!crossed) o.lockWei -= releasedLock;
    const b = bal(user, BASE);
    await setBal(user, BASE, b.total + sz - fee, b.hold);
  } else {
    // Sell: pay base, receive quote; fee in the quote received.
    fee = ceilDiv(quoteWei * feePips, 1_000_000n);
    const b = bal(user, BASE);
    await setBal(user, BASE, b.total - sz, crossed ? b.hold : b.hold - sz);
    if (!crossed) o.lockWei -= sz;
    const q = bal(user, QUOTE);
    await setBal(user, QUOTE, q.total + quoteWei - fee, q.hold);
  }
  const tid = S.nextTid++;
  const fill = {
    user: lc(user),
    coin: MANDATE.coin,
    px: pxH(px),
    sz: human(sz, 8),
    side: o.isBuy ? 'B' : 'A',
    time: Date.now(),
    startPosition: human(startBase, MANDATE.weiDecimals),
    dir: o.isBuy ? 'Buy' : 'Sell',
    closedPnl: '0.0',
    // Simulated HyperCore: there is no L1 transaction. The id says so instead of looking like a hash.
    hash: `devnet-sim-fill-${tid}`,
    oid: o.oid,
    crossed,
    fee: human(fee, MANDATE.weiDecimals),
    tid,
    feeToken: o.isBuy ? 'HYPE' : 'USDC',
    cloid: o.cloid,
    twapId: null,
  };
  S.fills.unshift(fill);
  o.sz -= sz;
  o.fills.push(tid);
  if (o.sz === 0n) {
    o.status = 'filled';
    o.statusTimestamp = Date.now();
  }
  return fill;
}

async function makerFill(o) {
  const sz = o.sz;
  const f = await recordFill(o, o.px, sz, false);
  S.stats.makerFills++;
  event(
    'fill',
    `FILL ${o.isBuy ? 'buy' : 'sell'} ${f.sz} HYPE @ ${f.px} (maker, oid ${o.oid}, cloid ${o.cloid ?? 'none'}) for ${name(o.user)}: the mirrored book crossed it; fee ${f.fee} ${f.feeToken} (0.040%)`,
    { oid: o.oid, cloid: o.cloid, tid: f.tid },
  );
}

/** Takes liquidity from the mirrored mainnet book up to `o.px`, at most `o.sz`. */
async function takerFill(o) {
  const t = touch();
  let levels = null;
  try {
    const book = await cachedMainnet({ type: 'l2Book', coin: MANDATE.coin }, 1_000);
    levels = (o.isBuy ? book.levels[1] : book.levels[0]).map((l) => ({ px: scaleDecimal(l.px, 8), sz: scaleDecimal(l.sz, 8) }));
  } catch {
    levels = [{ px: o.isBuy ? t.ask8 : t.bid8, sz: o.sz }];
  }
  for (const l of levels) {
    if (o.sz === 0n) break;
    if (o.isBuy ? l.px > o.px : l.px < o.px) break;
    const take = l.sz < o.sz ? l.sz : o.sz;
    if (take === 0n) continue;
    const affordable = o.isBuy ? (free(o.user, QUOTE) * 10n ** 8n) / l.px : free(o.user, BASE);
    const sz = pxRules.roundSzDown(take < affordable ? take : affordable, SZ_DEC);
    if (sz === 0n) break;
    const f = await recordFill(o, l.px, sz, true);
    S.stats.takerFills++;
    event('fill', `FILL ${o.isBuy ? 'buy' : 'sell'} ${f.sz} HYPE @ ${f.px} (taker, oid ${o.oid}) for ${name(o.user)}; fee ${f.fee} ${f.feeToken} (0.070%)`, {
      oid: o.oid,
      tid: f.tid,
    });
  }
}

async function limitOrder(user, a, item) {
  const isBuy = a.isBuy;
  const px = a.limitPx;
  const sz = a.sz;
  const tif = Number(a.encodedTif);
  const o = {
    oid: S.nextOid++,
    user: lc(user),
    isBuy,
    px,
    sz,
    origSz: sz,
    tif,
    cloid: a.cloid && a.cloid !== 0n ? cloidToHex(a.cloid) : null,
    timestamp: Date.now(),
    status: 'open',
    statusTimestamp: Date.now(),
    evmTx: item.tx,
    evmBlock: Number(item.evmBlock),
    appliedBlock: Number(S.block),
    lockWei: 0n,
    fills: [],
  };
  S.orders.push(o);
  const desc = `${isBuy ? 'buy' : 'sell'} ${human(sz, 8)} HYPE @ ${pxH(px)} ${tif === 1 ? 'ALO' : tif === 3 ? 'IOC' : 'GTC'} (oid ${o.oid}, cloid ${o.cloid ?? 'none'}) from ${name(user)}`;
  const reject = (status, why) => {
    o.status = status;
    o.statusTimestamp = Date.now();
    o.sz = 0n;
    event('reject', `REJECTED ${desc}: ${why} (${status})`, { oid: o.oid, status });
  };
  if (Number(a.asset) !== MANDATE.spotAsset) return reject('rejected', `asset ${a.asset} is not simulated (only @${MANDATE.spotIndex})`);
  if (a.reduceOnly) return reject('reduceOnlyRejected', 'reduce-only is not valid on spot');
  if (!pxRules.isValidPx(px, SZ_DEC)) return reject('tickRejected', 'price is not on a valid tick');
  if (!pxRules.isValidSz(sz, SZ_DEC)) return reject('rejected', 'size is not a whole lot');
  if (!pxRules.meetsMinNotional(px, sz)) return reject('minTradeNtlRejected', 'notional below 10 USDC');
  if (o.cloid && S.orders.some((x) => x !== o && x.user === o.user && x.cloid === o.cloid && x.status === 'open')) {
    return reject('rejected', 'duplicate cloid');
  }
  const t = touch();
  if (!t) return reject('rejected', 'no market yet');
  const crosses = isBuy ? px >= t.ask8 : px <= t.bid8;
  const lockWei = isBuy ? ceilDiv(sz * px, 10n ** 8n) : sz;
  const token = isBuy ? QUOTE : BASE;
  if (free(user, token) < lockWei) {
    return reject('insufficientSpotBalanceRejected', `needs ${weiH(lockWei, token)} free, has ${weiH(free(user, token), token)}`);
  }
  if (tif === 1) {
    if (crosses) {
      S.stats.aloRejected++;
      return reject('badAloPxRejected', `ALO would cross the book on arrival (bid ${pxH(t.bid8)} / ask ${pxH(t.ask8)}), rejected silently`);
    }
    const b = bal(user, token);
    await setBal(user, token, b.total, b.hold + lockWei);
    o.lockWei = lockWei;
    S.stats.rested++;
    event('rest', `RESTING ${desc}; book ${pxH(t.bid8)} / ${pxH(t.ask8)}; hold ${weiH(lockWei, token)}`, { oid: o.oid, cloid: o.cloid });
    return;
  }
  if (!crosses) {
    if (tif === 3) return reject('iocCancelRejected', 'IOC not marketable');
  } else {
    await takerFill(o);
  }
  if (o.sz === 0n) return;
  if (tif === 3) {
    o.status = o.fills.length ? 'canceled' : 'iocCancelRejected';
    o.statusTimestamp = Date.now();
    o.sz = 0n;
    event('cancel', `IOC remainder of oid ${o.oid} cancelled`, { oid: o.oid });
    return;
  }
  // GTC remainder rests.
  const rest = isBuy ? ceilDiv(o.sz * px, 10n ** 8n) : o.sz;
  const b = bal(user, token);
  await setBal(user, token, b.total, b.hold + rest);
  o.lockWei = rest;
  S.stats.rested++;
  event('rest', `RESTING remainder ${human(o.sz, 8)} of oid ${o.oid}`, { oid: o.oid });
}

async function cancel(user, match, label) {
  const o = S.orders.find((x) => x.user === lc(user) && x.status === 'open' && match(x));
  if (!o) {
    event('cancel', `cancel ${label} from ${name(user)}: no open order (already filled or never rested)`);
    return;
  }
  const token = o.isBuy ? QUOTE : BASE;
  const b = bal(user, token);
  await setBal(user, token, b.total, b.hold - o.lockWei);
  o.lockWei = 0n;
  o.status = 'canceled';
  o.statusTimestamp = Date.now();
  S.stats.cancels++;
  event('cancel', `CANCELLED oid ${o.oid} (${label}) for ${name(user)}; hold released`, { oid: o.oid, cloid: o.cloid });
}

async function matchResting() {
  const t = touch();
  if (!t) return;
  for (const o of S.orders) {
    if (o.status !== 'open') continue;
    if (o.isBuy ? t.ask8 <= o.px : t.bid8 >= o.px) await makerFill(o);
  }
}

// ------------------------------------------------------------------ transfers

function systemAddressOf(token) {
  return lc(coreSystemAddress(token, BASE));
}

async function coreToEvm(user, token, wei, via) {
  if (free(user, token) < wei) {
    S.stats.failedTransfers++;
    return event('transfer', `FAILED ${via} ${weiH(wei, token)} to HyperEVM for ${name(user)}: only ${weiH(free(user, token), token)} free`);
  }
  if (token !== BASE) {
    // Non-HYPE HyperCore -> HyperEVM transfers pay 200k gas at the EVM base fee, in HYPE on Core.
    const blk = await rpc('eth_getBlockByNumber', ['latest', false]);
    const gasWei = ceilDiv(TRANSFER_GAS * BigInt(blk.baseFeePerGas ?? '0x0'), 10n ** 10n);
    if (free(user, BASE) < gasWei) {
      S.stats.failedTransfers++;
      return event('transfer', `FAILED ${via} ${weiH(wei, token)} for ${name(user)}: no HYPE on HyperCore for the transfer gas (${weiH(gasWei, BASE)})`);
    }
    if (gasWei > 0n) {
      const hb = bal(user, BASE);
      await setBal(user, BASE, hb.total - gasWei, hb.hold);
    }
    const b = bal(user, token);
    await setBal(user, token, b.total - wei, b.hold);
    const amount = wei / 100n; // USDC: Core weiDecimals 8 -> EVM decimals 6
    const accounts = await rpc('eth_accounts');
    await walletFor(accounts[ROLE.coreSystem]).writeContract({ address: ADDR.usdc, abi: mockUsdcAbi, functionName: 'mint', args: [getAddress(user), amount] });
    S.stats.coreToEvm++;
    return event('transfer', `HyperCore -> HyperEVM ${weiH(wei, token)} to ${name(user)} (${via}); transfer gas ${weiH(gasWei, BASE)} paid in HYPE on Core`);
  }
  const b = bal(user, token);
  await setBal(user, token, b.total - wei, b.hold);
  const evm = BigInt(await rpc('eth_getBalance', [user, 'latest']));
  await rpc('anvil_setBalance', [user, `0x${(evm + wei * 10n ** 10n).toString(16)}`]);
  S.stats.coreToEvm++;
  event('transfer', `HyperCore -> HyperEVM ${weiH(wei, token)} to ${name(user)} (${via}); credited to its EVM balance`);
}

async function coreToCore(user, destination, token, wei, via) {
  if (free(user, token) < wei) {
    S.stats.failedTransfers++;
    return event('transfer', `FAILED ${via} ${weiH(wei, token)} from ${name(user)}: only ${weiH(free(user, token), token)} free`);
  }
  const b = bal(user, token);
  await setBal(user, token, b.total - wei, b.hold);
  await credit(destination, token, wei);
  event('transfer', `${via}: ${weiH(wei, token)} from ${name(user)} to ${name(destination)} on HyperCore`);
}

// ------------------------------------------------------------------ actions

async function applyAction(item) {
  S.stats.actions++;
  const user = item.user;
  const a = decodeCoreAction(item.data);
  if (!a.ok) return event('action', `undecodable action from ${name(user)}: ${a.error}`);
  if (!S.exists.includes(lc(user))) {
    return event('action', `IGNORED ${a.label} from ${name(user)}: no HyperCore account (unactivated accounts cannot send CoreWriter actions)`);
  }
  const x = a.args;
  switch (a.actionId) {
    case 1:
      return limitOrder(user, x, item);
    case 10:
      return cancel(user, (o) => BigInt(o.oid) === x.oid, `by oid ${x.oid}`);
    case 11: {
      const hex = cloidToHex(x.cloid);
      return cancel(user, (o) => o.cloid === hex, `by cloid ${hex}`);
    }
    case 6: {
      const dest = lc(x.destination);
      if (dest === systemAddressOf(Number(x.token))) return coreToEvm(user, Number(x.token), x.wei, 'spot send to system address');
      return coreToCore(user, dest, Number(x.token), x.wei, 'spot send');
    }
    case 13: {
      const dest = lc(x.destination);
      const spot = Number(x.sourceDex) === SPOT_DEX && Number(x.destinationDex) === SPOT_DEX;
      if (!spot || lc(x.subAccount) !== '0x0000000000000000000000000000000000000000') {
        return event('action', `send asset from ${name(user)} between dexes / sub-accounts is not simulated`);
      }
      if (dest === systemAddressOf(Number(x.token))) return coreToEvm(user, Number(x.token), x.wei, 'send asset (action 13)');
      return coreToCore(user, dest, Number(x.token), x.wei, 'send asset (action 13)');
    }
    default:
      return event('action', `${a.label} from ${name(user)} is not simulated on the devnet`);
  }
}

async function applyBridge(item) {
  S.stats.bridgeCredits++;
  await credit(item.user, item.token, item.wei);
  event('bridge', `HyperEVM -> HyperCore ${weiH(item.wei, item.token)} credited to ${name(item.user)} (${item.via}, EVM block ${item.evmBlock})`);
}

// ------------------------------------------------------------------ block processing

const hex = (n) => `0x${n.toString(16)}`;

async function scanBlock(b) {
  const logs = await rpc('eth_getLogs', [{ address: ADDR.coreWriter, fromBlock: hex(b), toBlock: hex(b) }]);
  for (const l of logs) {
    let ev;
    try {
      ev = decodeEventLog({ abi: coreWriterAbi, data: l.data, topics: l.topics });
    } catch {
      continue;
    }
    if (ev.eventName !== 'RawAction') continue;
    const a = decodeCoreAction(ev.args.data);
    S.queue.push({ kind: 'action', user: lc(ev.args.user), data: ev.args.data, executeAt: b + DELAY, tx: l.transactionHash, evmBlock: Number(b) });
    log.info(`CoreWriter RawAction from ${name(ev.args.user)} in block ${b}: ${a.ok ? a.summary : a.error}; HyperCore applies it at block ${b + DELAY}`);
  }
  const tag = hex(b);
  const hypeCount = Number(await publicClient.readContract({ address: ADDR.hypeSystem, abi: hypeSystemAbi, functionName: 'count', blockNumber: b }));
  for (; S.cursors.hype < hypeCount; S.cursors.hype++) {
    const [from, amount, blk] = await publicClient.readContract({ address: ADDR.hypeSystem, abi: hypeSystemAbi, functionName: 'creditAt', args: [BigInt(S.cursors.hype)], blockNumber: b });
    const wei = amount / 10n ** 10n;
    S.queue.push({ kind: 'bridge', user: lc(from), token: BASE, wei, via: 'native HYPE to 0x2222..2222', executeAt: blk + DELAY, evmBlock: Number(blk) });
    log.file(`bridge in: ${wei} HYPE wei from ${from} at ${tag}`);
  }
  const cdwCount = Number(await publicClient.readContract({ address: ADDR.coreDepositWallet, abi: cdwAbi, functionName: 'count', blockNumber: b }));
  for (; S.cursors.cdw < cdwCount; S.cursors.cdw++) {
    const [from, amount, dex, blk] = await publicClient.readContract({ address: ADDR.coreDepositWallet, abi: cdwAbi, functionName: 'depositAt', args: [BigInt(S.cursors.cdw)], blockNumber: b });
    if (Number(dex) !== SPOT_DEX) log.warn(`CoreDepositWallet deposit to dex ${dex} (perps) is credited to spot on the devnet`);
    S.queue.push({ kind: 'bridge', user: lc(from), token: QUOTE, wei: amount * 100n, via: 'USDC through CoreDepositWallet.deposit', executeAt: blk + DELAY, evmBlock: Number(blk) });
  }
}

async function onBlock(b) {
  S.block = b;
  await scanBlock(b);
  const due = S.queue.filter((q) => q.executeAt <= b);
  S.queue = S.queue.filter((q) => q.executeAt > b);
  for (const item of due) {
    try {
      if (item.kind === 'action') await applyAction(item);
      else await applyBridge(item);
    } catch (e) {
      log.warn(`applying ${item.kind} failed: ${e instanceof Error ? e.message : e}`);
    }
  }
  await matchResting();
  save();
}

async function blockLoop() {
  if (S.block === 0n) S.block = BigInt(await rpc('eth_blockNumber'));
  for (;;) {
    try {
      const head = BigInt(await rpc('eth_blockNumber'));
      while (S.block < head) {
        const next = S.block + 1n;
        await serial(() => onBlock(next));
      }
    } catch (e) {
      log.warn(`block loop: ${e instanceof Error ? e.message.split('\n')[0] : e}`);
      await sleep(1_000);
    }
    await sleep(150);
  }
}

// ------------------------------------------------------------------ mirror

async function mirrorLoop() {
  let backoff = 0;
  let lastStatus = 0;
  for (;;) {
    const t0 = Date.now();
    try {
      const m = await readMainnetMarket();
      if (!(m.bid > 0n && m.ask >= m.bid && m.oraclePx > 0n)) throw new Error(`invalid market ${m.bid}/${m.ask}/${m.oraclePx}`);
      await serial(async () => {
        await writeMarket(m);
        if (S.market?.source !== m.source) log.info(`mirror source: ${m.source}${m.error ? ` (precompile read failed: ${m.error})` : ''}`);
        S.market = { bid: m.bid, ask: m.ask, oraclePx: m.oraclePx, spotPx: m.spotPx ?? S.market?.spotPx ?? null, source: m.source, mainnetBlock: m.mainnetBlock };
        S.marketAt = Date.now();
        S.marketError = null;
        await matchResting();
      });
      backoff = 0;
      if (Date.now() - lastStatus > 30_000) {
        lastStatus = Date.now();
        const open = S.orders.filter((o) => o.status === 'open').length;
        log.info(`mirror: bbo ${pxH(BigInt(m.bid) * PX_SCALE)} / ${pxH(BigInt(m.ask) * PX_SCALE)}, oracle ${human(m.oraclePx, 6 - SZ_DEC)} (mainnet ${m.source}); local block ${S.block}; resting orders ${open}`);
      }
    } catch (e) {
      S.marketError = e instanceof Error ? e.message.split('\n')[0] : String(e);
      backoff = Math.min(30_000, backoff ? backoff * 2 : 2_000);
      log.warn(`mirror read failed, keeping the last price (${S.marketError}); retry in ${backoff} ms`);
    }
    await sleep(Math.max(0, MIRROR_MS - (Date.now() - t0)) + backoff);
  }
}

// ------------------------------------------------------------------ info API

const cache = new Map();
async function cachedMainnet(body, ttlMs) {
  const key = JSON.stringify(body);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < ttlMs) return hit.v;
  const v = await mainnetInfo(body);
  cache.set(key, { t: Date.now(), v });
  return v;
}

function addDec(a, b) {
  return human(scaleDecimal(a, 8) + b, 8);
}

async function mergedBook(coin) {
  const real = await cachedMainnet({ type: 'l2Book', coin }, 900);
  if (coin !== MANDATE.coin) return real;
  const sides = [real.levels[0].map((l) => ({ ...l })), real.levels[1].map((l) => ({ ...l }))];
  for (const o of S.orders) {
    if (o.status !== 'open') continue;
    const side = sides[o.isBuy ? 0 : 1];
    const at = side.findIndex((l) => scaleDecimal(l.px, 8) === o.px);
    if (at >= 0) {
      side[at] = { px: side[at].px, sz: addDec(side[at].sz, o.sz), n: side[at].n + 1 };
    } else {
      const better = (l) => (o.isBuy ? scaleDecimal(l.px, 8) > o.px : scaleDecimal(l.px, 8) < o.px);
      let i = 0;
      while (i < side.length && better(side[i])) i++;
      side.splice(i, 0, { px: pxH(o.px), sz: human(o.sz, 8), n: 1 });
    }
  }
  return { coin, time: real.time, levels: [sides[0].slice(0, 20), sides[1].slice(0, 20)] };
}

function spotState(user) {
  const toks = S.balances[lc(user)] ?? {};
  return {
    balances: Object.entries(toks)
      .filter(([, b]) => b.total > 0n || b.hold > 0n)
      .map(([t, b]) => ({ coin: TOKEN_NAME[t] ?? `token ${t}`, token: Number(t), hold: human(b.hold, MANDATE.weiDecimals), total: human(b.total, MANDATE.weiDecimals), entryNtl: '0.0' })),
  };
}

function findOrder(user, oid) {
  const mine = S.orders.filter((o) => o.user === lc(user));
  return typeof oid === 'string' && oid.startsWith('0x')
    ? [...mine].reverse().find((o) => o.cloid === cloidToHex(BigInt(oid)))
    : mine.find((o) => o.oid === Number(oid));
}

async function handleInfo(body) {
  const user = typeof body.user === 'string' ? body.user : null;
  switch (body.type) {
    case 'openOrders':
      return S.orders.filter((o) => o.user === lc(user) && o.status === 'open').map(toOpen);
    case 'frontendOpenOrders':
      return S.orders.filter((o) => o.user === lc(user) && o.status === 'open').map(toFrontend);
    case 'userFills':
    case 'userFillsByTime':
      return S.fills
        .filter((f) => f.user === lc(user) && (body.startTime == null || f.time >= body.startTime))
        .slice(0, 2000)
        .map(({ user: _u, ...f }) => f);
    case 'historicalOrders':
      return [...S.orders]
        .filter((o) => o.user === lc(user))
        .reverse()
        .map((o) => ({ order: toFrontend(o), status: o.status, statusTimestamp: o.statusTimestamp }));
    case 'orderStatus': {
      const o = findOrder(user, body.oid);
      return o ? { status: 'order', order: { order: toFrontend(o), status: o.status, statusTimestamp: o.statusTimestamp } } : { status: 'unknownOid' };
    }
    case 'spotClearinghouseState':
      return spotState(user);
    case 'l2Book':
      return mergedBook(body.coin);
    default:
      if (user) {
        const err = new Error(`info type "${body.type}" for a user is not simulated on the local devnet`);
        err.status = 422;
        throw err;
      }
      return cachedMainnet(body, body.type === 'candleSnapshot' ? 5_000 : 2_000);
  }
}

function stateDump() {
  const users = Object.keys(S.balances);
  return jsonable({
    block: S.block,
    delayBlocks: DELAY,
    market: S.market,
    marketAt: S.marketAt,
    marketError: S.marketError,
    exists: S.exists,
    balances: Object.fromEntries(users.map((u) => [u, spotState(u).balances])),
    orders: S.orders.map((o) => ({ ...toFrontend(o), user: o.user, status: o.status, evmTx: o.evmTx, evmBlock: o.evmBlock, appliedBlock: o.appliedBlock })),
    fills: S.fills.slice(0, 100),
    queue: S.queue.map((q) => ({ kind: q.kind, user: q.user, executeAt: q.executeAt })),
    stats: S.stats,
    events: S.events.slice(-100),
  });
}

function startServer() {
  const server = http.createServer(async (req, res) => {
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'content-type': 'application/json',
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers);
      return res.end();
    }
    try {
      if (req.method === 'GET' && req.url?.startsWith('/devnet/state')) {
        res.writeHead(200, headers);
        return res.end(JSON.stringify(stateDump()));
      }
      if (req.method === 'POST' && req.url === '/info') {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const out = await handleInfo(body);
        res.writeHead(200, headers);
        return res.end(JSON.stringify(out));
      }
      res.writeHead(404, headers);
      res.end(JSON.stringify({ error: 'not found' }));
    } catch (e) {
      res.writeHead(e.status ?? 502, headers);
      res.end(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }));
    }
  });
  server.listen(INFO_PORT, '127.0.0.1');
  return server;
}

// ------------------------------------------------------------------ main

const resumed = load();
startServer();
log.info(
  `HyperCore simulator up: info API http://127.0.0.1:${INFO_PORT}/info, actions applied ${DELAY} blocks after the EVM block, mirror every ${MIRROR_MS} ms${resumed ? ` (resumed at block ${S.block})` : ''}; state in ${STATE_DIR}`,
);
void mirrorLoop();
void blockLoop();
