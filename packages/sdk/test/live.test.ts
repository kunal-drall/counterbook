/**
 * Live reads against HyperEVM and the HyperCore info API / WebSocket. Skipped unless LIVE=1:
 *   LIVE=1 pnpm --filter @counterbook/sdk exec vitest run test/live.test.ts
 */
import { createPublicClient, decodeEventLog, http } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  ADDRESSES,
  computeFee,
  coreWriterAbi,
  decodeCoreAction,
  DEFAULT_PARAMS_HYPE_USDC,
  formatX18,
  hyperCore,
  hyperCoreTestnet,
  hyperEvm,
  hyperEvmTestnet,
  MANDATE_HYPE_USDC,
  MANDATE_HYPE_USDC_TESTNET,
  readCoreUserExists,
  readMarketSnapshot,
  readSpotBalance,
  refSqrtPriceX96,
  subscribe,
  toCoreWriterUnits,
  tryReadPrecompile,
  type WsTrade,
} from '../src';

const LIVE = process.env.LIVE === '1';
const mainnet = createPublicClient({ chain: hyperEvm, transport: http(undefined, { batch: true }) });
const testnet = createPublicClient({ chain: hyperEvmTestnet, transport: http(undefined, { batch: true }) });
const log = (...a: unknown[]) => console.log('[live]', ...a);
const T = 30_000;

describe.skipIf(!LIVE)('live: HyperEVM precompiles', () => {
  it(
    'mainnet snapshot (bbo 10107, oracle 159, spotPx 107) and fee at pool = ref',
    async () => {
      const s = await readMarketSnapshot(mainnet, MANDATE_HYPE_USDC);
      log('mainnet block', s.blockNumber, 'ok', s.ok, 'failures', s.failures);
      log('raw', s.raw);
      log('decoded bid/ask/mid/oracle/spotPx', s.decoded.bid, s.decoded.ask, s.decoded.mid, s.decoded.oracle, s.decoded.spotPx, 'spreadPips', s.decoded.spreadPips, 'basisPips', s.decoded.basisPips);
      for (const c of s.calls) log(`call ${c.name} ${c.precompile} in=${c.input} out=${c.output} ${c.durationMs.toFixed(0)}ms`);
      expect(s.ok).toBe(true);
      expect(s.raw.bid! < s.raw.ask!).toBe(true);
      expect(s.decoded.basisPips! < 5_000n).toBe(true);
      const mid = (s.raw.bid! + s.raw.ask!) / 2n;
      const fee = computeFee(DEFAULT_PARAMS_HYPE_USDC, {
        bid: s.raw.bid!,
        ask: s.raw.ask!,
        oraclePx: s.raw.oraclePx!,
        sqrtPriceX96: refSqrtPriceX96(mid, 2, 18, 6),
        zeroForOne: true,
        skewPips: 0n,
        readFailed: s.readFailed,
      });
      log('fee (default params, pool at ref, sell HYPE):', fee.fee, 'pips', fee.regimeName, 'terms', fee.terms, 'ref', formatX18(fee.refPriceX18, 6));
      expect(fee.fee).toBeGreaterThanOrEqual(100);
    },
    T,
  );

  it(
    'testnet snapshot (bbo 11035, oracle 135, spotPx 1035)',
    async () => {
      const s = await readMarketSnapshot(testnet, MANDATE_HYPE_USDC_TESTNET);
      log('testnet block', s.blockNumber, 'ok', s.ok, 'raw', s.raw, 'spreadPips', s.decoded.spreadPips, 'basisPips', s.decoded.basisPips);
      expect(s.bbo.ok).toBe(true);
      expect(s.oracle.ok).toBe(true);
    },
    T,
  );

  it(
    'invalid asset surfaces a typed call-failed error',
    async () => {
      const r = await tryReadPrecompile(mainnet, 'bbo', [99_999_999]);
      log('bbo(99999999):', r.ok ? 'unexpected ok' : `${r.error.kind}: ${r.error.message.split('\n')[0]}`);
      expect(r.ok).toBe(false);
      expect(!r.ok && r.error.kind).toBe('call-failed');
    },
    T,
  );

  it(
    'coreUserExists + spotBalance for the CoreDepositWallet (an active Core account)',
    async () => {
      const exists = await readCoreUserExists(mainnet, ADDRESSES.coreDepositWallet);
      const bal = await readSpotBalance(mainnet, ADDRESSES.coreDepositWallet, 0);
      log('coreDepositWallet exists', exists, 'USDC spot balance (wei 8)', bal);
      expect(exists).toBe(true);
    },
    T,
  );

  it(
    'decodes recent CoreWriter RawAction logs',
    async () => {
      const latest = await mainnet.getBlockNumber();
      const logs = await mainnet.getLogs({ address: ADDRESSES.coreWriter, fromBlock: latest - 200n, toBlock: latest });
      log(`RawAction logs in last 200 blocks: ${logs.length}`);
      for (const l of logs.slice(0, 5)) {
        const ev = decodeEventLog({ abi: coreWriterAbi, data: l.data, topics: l.topics });
        const d = decodeCoreAction(ev.args.data);
        log(`  ${l.transactionHash} user=${ev.args.user} ${d.ok ? d.summary : `undecodable: ${d.error}`}`);
        expect(d.ok).toBe(true);
      }
    },
    T,
  );
});

describe.skipIf(!LIVE)('live: HyperCore info API', () => {
  it(
    'spotMeta matches the mandates',
    async () => {
      const [m, t] = await Promise.all([hyperCore.spotMeta(), hyperCoreTestnet.spotMeta()]);
      const pair = m.universe.find((u) => u.index === 107);
      const hype = m.tokens.find((x) => x.index === 150);
      const usdc = m.tokens.find((x) => x.index === 0);
      log('mainnet @107', pair, 'HYPE', hype?.szDecimals, hype?.weiDecimals, 'USDC wei', usdc?.weiDecimals, 'evmContract', usdc?.evmContract);
      expect(pair?.tokens).toEqual([150, 0]);
      expect([hype?.szDecimals, hype?.weiDecimals, usdc?.weiDecimals]).toEqual([2, 8, 8]);
      const tpair = t.universe.find((u) => u.index === 1035);
      const thype = t.tokens.find((x) => x.index === 1105);
      log('testnet @1035', tpair, 'HYPE', thype?.szDecimals, thype?.weiDecimals);
      expect(tpair?.tokens).toEqual([1105, 0]);
    },
    T,
  );

  it(
    'l2Book @107 agrees with the BBO precompile within 50 bp',
    async () => {
      const [book, s] = await Promise.all([hyperCore.l2Book(MANDATE_HYPE_USDC.coin), readMarketSnapshot(mainnet, MANDATE_HYPE_USDC)]);
      const bestBid = book.levels[0][0];
      const bestAsk = book.levels[1][0];
      log('l2Book best', bestBid, bestAsk, 'levels', book.levels[0].length, book.levels[1].length, 'precompile', s.decoded.bid, s.decoded.ask);
      // Info API px in human units; precompile in 10^6 units for HYPE (szDecimals 2).
      const apiMid = (toCoreWriterUnits(bestBid!.px) + toCoreWriterUnits(bestAsk!.px)) / 2n / 100n;
      const pcMid = (s.raw.bid! + s.raw.ask!) / 2n;
      const diff = apiMid > pcMid ? apiMid - pcMid : pcMid - apiMid;
      expect((diff * 10_000n) / pcMid < 50n).toBe(true);
    },
    T,
  );

  it(
    'candles, user endpoints and orderStatus for a live @107 trader (picked from the trades feed)',
    async () => {
      const now = Date.now();
      const candles = await hyperCore.candleSnapshot({ coin: '@107', interval: '1m', startTime: now - 10 * 60_000, endTime: now });
      log('candles', candles.length, candles.at(-1));
      expect(candles.length).toBeGreaterThan(0);

      const trade = await new Promise<WsTrade>((resolve, reject) => {
        const timer = setTimeout(() => {
          off();
          reject(new Error('no @107 trade within 20s'));
        }, 20_000);
        const off = subscribe('trades', { coin: '@107' }, (trades) => {
          const t = trades[0];
          if (!t) return;
          clearTimeout(timer);
          off();
          resolve(t);
        });
      });
      const users = trade.users.map((u) => u as `0x${string}`);
      log('trade', trade.px, trade.sz, trade.side, 'users', users);
      let found = false;
      for (const user of users) {
        const [open, fopen, fills, spot] = await Promise.all([
          hyperCore.openOrders(user),
          hyperCore.frontendOpenOrders(user),
          hyperCore.userFills(user),
          hyperCore.spotClearinghouseState(user),
        ]);
        log(`user ${user}: openOrders ${open.length}, frontendOpenOrders ${fopen.length}, fills ${fills.length}, spot balances ${spot.balances.length}`);
        expect(Array.isArray(spot.balances)).toBe(true);
        const o = fopen[0];
        if (o) {
          const byOid = await hyperCore.orderStatus(user, o.oid);
          log('orderStatus(oid)', byOid.status, byOid.status === 'order' ? byOid.order.status : '');
          if (o.cloid) {
            const byCloid = await hyperCore.orderStatus(user, o.cloid as `0x${string}`);
            log('orderStatus(cloid)', byCloid.status);
          }
          expect(['order', 'unknownOid']).toContain(byOid.status);
          found = true;
          break;
        }
      }
      log('orderStatus exercised:', found);
    },
    60_000,
  );

  it(
    'WebSocket bbo @107 pushes within 15 s',
    async () => {
      const msg = await new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          off();
          reject(new Error('no bbo message'));
        }, 15_000);
        const off = subscribe('bbo', { coin: '@107' }, (d) => {
          clearTimeout(timer);
          off();
          resolve(d);
        });
      });
      log('ws bbo', JSON.stringify(msg));
      expect(msg).toBeTruthy();
    },
    T,
  );
});
