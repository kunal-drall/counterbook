// pnpm devnet:scenario: the end-to-end walkthrough on a running local devnet (pnpm devnet starts it and
// runs this once). Every step is a real transaction against the deployed contracts; the output prints the
// transaction hashes and the decoded on-chain state after each step.
//
//   0. deployment and the mirrored market
//   1. activate the CoreAgent's HyperCore account (runbook step 6: 1 USDC spot send from a funded Core account)
//   2. seed: deposit about 5,000 USDC of value, sweep to fund the book leg, a second deposit in the vault's mix, recenter
//   3. swaps both ways through a PoolSwapTest router: the fee moves with gap, spread and skew
//   4. curator strategy migration: targetWeight 50% -> 35%, signed with the curator's hash-based (post-quantum)
//      one-time key and verified on-chain by PostQuantumCurator (execute -> proposeParams), delay, activateParams
//   5. poke(): the hook places an ALO behind the touch; HyperCore rests it, then fills it or the hook cancels on TTL
//   6. redemption with an async claim on the book leg, sweep, claim
//   7. crystallize the performance fee against HODL
//
// Flags:
//   --step       for recording: before each beat, print one plain line about what is about to happen on
//                screen and wait for Enter. Steps 1-2 (activation and seed) are skipped if the vault is
//                already seeded (pnpm devnet --fresh seeds it). Ctrl-D (end of input) runs the rest
//                without pausing, so `yes '' | pnpm devnet:scenario --step` runs straight through.
//   --seed-only  steps 0-2 only, then exit (pnpm devnet --fresh uses it to prepare a take).
// Without flags the walkthrough runs straight through, as before.
import { createInterface } from 'node:readline';
import {
  REGIME_NAMES,
  cloidToHex,
  computeFee,
  coreAgentAbi,
  counterbookHookAbi,
  counterbookVaultAbi,
  decodeCoreAction,
  encodeSpotSend,
  feeParamsFromChain,
  getNetworkConfig,
  hashSigSign,
  postQuantumCuratorAbi,
  postQuantumExecuteDigest,
  refSqrtPriceX96,
  sqrtPriceX96ToPriceX18,
  stateViewAbi,
  verifySwapPriced,
} from '@counterbook/sdk';
import { decodeEventLog, decodeFunctionResult, encodeAbiParameters, encodeFunctionData, erc20Abi, formatUnits, maxUint256, parseAbi, parseUnits } from 'viem';
import { ADDR, INFO_URL, MANDATE, ROLE, applySdkDevnetEnv, rpc, sleep } from './lib/common.mjs';
import { DEVNET_PQ_MASTER, devnetCuratorKeys } from './lib/pq.mjs';
import { cdwAbi, coreWriterAbi, devnetChain, mockUsdcAbi, poolManagerEventsAbi, poolSwapTestAbi, publicClient, walletFor } from './lib/chain.mjs';

// ------------------------------------------------------------------ setup

const record = applySdkDevnetEnv();
const net = getNetworkConfig(999);
if (!net.localDevnet || net.deployment?.vault !== record.vault) throw new Error('SDK devnet overrides are not active');
const dep = net.deployment;
const accounts = await rpc('eth_accounts');
const who = {
  deployer: accounts[ROLE.deployer],
  curator: accounts[ROLE.curator],
  alice: accounts[ROLE.alice],
  trader: accounts[ROLE.trader],
};
const NAMES = new Map([
  [dep.vault.toLowerCase(), 'vault'],
  [dep.hook.toLowerCase(), 'hook'],
  [dep.coreAgent.toLowerCase(), 'CoreAgent'],
  [who.alice.toLowerCase(), 'alice'],
  [who.trader.toLowerCase(), 'trader'],
  [who.curator.toLowerCase(), 'curator'],
  [who.deployer.toLowerCase(), 'deployer'],
]);
const pqAddr = record.devnet?.postQuantumCurator && !/^0x0{40}$/i.test(record.devnet.postQuantumCurator) ? record.devnet.postQuantumCurator : null;
if (pqAddr) NAMES.set(pqAddr.toLowerCase(), 'PostQuantumCurator');
const nm = (a) => NAMES.get(String(a).toLowerCase()) ?? String(a);
const vault = { address: dep.vault, abi: counterbookVaultAbi };
const hook = { address: dep.hook, abi: counterbookHookAbi };
const router = record.devnet.swapRouter;
const stateView = net.v4.stateView;
const txLog = [];

const STEP_PAUSE_MS = Number(process.env.SCENARIO_PAUSE_MS ?? 0);
const flags = new Set(process.argv.slice(2));
const STEP = flags.has('--step') || process.env.SCENARIO_STEP === '1';
const SEED_ONLY = flags.has('--seed-only');

/** Line reader for --step: buffers lines that arrive early (piped input) and reports end of input. */
const input = STEP
  ? (() => {
      const queue = [];
      const waiting = [];
      let ended = false;
      const rl = createInterface({ input: process.stdin, terminal: false }); // terminal: false keeps Ctrl-C a plain SIGINT
      rl.on('line', (l) => (waiting.length ? waiting.shift()(l) : queue.push(l)));
      rl.on('close', () => {
        ended = true;
        while (waiting.length) waiting.shift()(null);
      });
      return {
        next: () => (queue.length ? Promise.resolve(queue.shift()) : ended ? Promise.resolve(null) : new Promise((r) => waiting.push(r))),
        close: () => rl.close(),
        get ended() {
          return ended && queue.length === 0;
        },
      };
    })()
  : null;

let beatNo = 0;
let beatTotal = 12;
/** --step: announce the next beat in one plain line and wait for Enter. A no-op without --step. */
async function beat(title, onScreen) {
  if (!STEP) return;
  beatNo++;
  console.log(`\n>> Beat ${beatNo}/${beatTotal}: ${title}`);
  console.log(`   On screen: ${onScreen}`);
  if (input.ended) return;
  process.stdout.write('   Press Enter to run it. ');
  const line = await input.next();
  if (!process.stdin.isTTY) process.stdout.write('\n'); // piped input is not echoed
  if (line === null) console.log('   (end of input: running the rest without pausing)');
}

const h = (title) => console.log(`\n== ${title} ==`);
const p = (s = '') => console.log(`   ${s}`);
const f = (v, dec, dp = 4) => Number(formatUnits(v, dec)).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const hype = (v, dp = 4) => `${f(v, 18, dp)} HYPE`;
const usdc = (v, dp = 2) => `${f(v, 6, dp)} USDC`;
const bp = (pips) => `${(Number(pips) / 100).toFixed(2)} bp`;
const pct = (pips) => `${(Number(pips) / 10_000).toFixed(2)}%`;
const px8 = (v) => Number(formatUnits(v, 8)).toString();

async function blockNumber() {
  return Number(await rpc('eth_blockNumber'));
}

async function waitBlocks(n, why) {
  const target = (await blockNumber()) + n;
  if (why) p(`waiting ${n} blocks (${why})`);
  while ((await blockNumber()) < target) await sleep(250);
}

async function waitUntil(fn, what, maxBlocks = 30) {
  const start = await blockNumber();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if ((await blockNumber()) - start > maxBlocks) throw new Error(`timed out after ${maxBlocks} blocks waiting for ${what}`);
    await sleep(400);
  }
}

// ------------------------------------------------------------------ reads

const multicallAbi = parseAbi(['function aggregate3((address target, bool allowFailure, bytes callData)[] calls) view returns ((bool success, bytes returnData)[])']);
const u32 = (v) => encodeAbiParameters([{ type: 'uint32' }], [v]);

/**
 * One atomic read (one eth_call through Multicall3) of everything the walkthrough prints: vault NAV,
 * hook quotes and order, pool slot0, and the raw BBO / oracle precompile words the hook itself read.
 */
async function snapshot() {
  const fns = [
    [dep.vault, counterbookVaultAbi, 'nav', []],
    [dep.hook, counterbookHookAbi, 'quoteFee', [true]],
    [dep.hook, counterbookHookAbi, 'quoteFee', [false]],
    [dep.hook, counterbookHookAbi, 'liveOrder', []],
    [dep.hook, counterbookHookAbi, 'hookParams', []],
    [dep.hook, counterbookHookAbi, 'fallbackFee', []],
    [dep.hook, counterbookHookAbi, 'lastDispatchBlock', []],
    [stateView, stateViewAbi, 'getSlot0', [dep.poolId]],
    [dep.vault, counterbookVaultAbi, 'position', []],
    [dep.vault, counterbookVaultAbi, 'pricePerShare', []],
    [dep.vault, erc20Abi, 'totalSupply', []],
    [dep.vault, counterbookVaultAbi, 'hodlBasket', []],
    [dep.vault, counterbookVaultAbi, 'inTransit', []],
    [dep.coreAgent, coreAgentAbi, 'coreAccountActive', []],
  ];
  const calls = [
    ...fns.map(([target, abi, functionName, args]) => ({ target, allowFailure: true, callData: encodeFunctionData({ abi, functionName, args }) })),
    { target: ADDR.bbo, allowFailure: true, callData: u32(MANDATE.spotAsset) },
    { target: ADDR.oraclePx, allowFailure: true, callData: u32(MANDATE.perpIndex) },
  ];
  const [res, block] = await Promise.all([
    publicClient.readContract({ address: ADDR.multicall3, abi: multicallAbi, functionName: 'aggregate3', args: [calls] }),
    blockNumber(),
  ]);
  const out = {};
  fns.forEach(([, abi, functionName], i) => {
    const key = functionName === 'quoteFee' ? (fns[i][3][0] ? 'quoteSell' : 'quoteBuy') : functionName;
    out[key] = res[i].success ? decodeFunctionResult({ abi, functionName, data: res[i].returnData }) : null;
  });
  const bboWords = res[fns.length];
  const orcWords = res[fns.length + 1];
  out.bid = BigInt(`0x${bboWords.returnData.slice(2, 66)}`);
  out.ask = BigInt(`0x${bboWords.returnData.slice(66, 130)}`);
  out.oraclePx = BigInt(orcWords.returnData);
  out.block = block;
  return out;
}

function feeLine(s, zeroForOne) {
  const q = zeroForOne ? s.quoteSell : s.quoteBuy;
  const params = feeParamsFromChain(s.hookParams, s.fallbackFee);
  const c = computeFee(params, {
    bid: s.bid,
    ask: s.ask,
    oraclePx: s.oraclePx,
    sqrtPriceX96: s.getSlot0[0],
    zeroForOne,
    skewPips: q[4],
    liveOrder: s.liveOrder.cloid !== 0n,
  });
  const t = c.terms;
  const match = c.fee === Number(q[0]) && c.regime === Number(q[1]) ? 'matches computeFee' : `computeFee says ${bp(c.fee)}`;
  return `${zeroForOne ? 'sell HYPE' : 'buy HYPE '} ${bp(q[0]).padStart(9)}  = base ${bp(t.base)} + gap ${bp(t.gap)} + spread ${bp(t.spread)} + skew ${bp(t.inventory)}  [${REGIME_NAMES[Number(q[1])]}; ${match}]`;
}

function printState(s, opts = {}) {
  const n = s.nav;
  const ref = Number(formatUnits(n.priceX18, 18));
  const pool = Number(formatUnits(sqrtPriceX96ToPriceX18(s.getSlot0[0], 18, 6), 18));
  const gap = ((pool - ref) / ref) * 10_000;
  p(`block ${s.block}: book ${px8(s.bid * 100n)} / ${px8(s.ask * 100n)} (mid ${ref.toFixed(4)}), pool ${pool.toFixed(4)} (gap ${gap.toFixed(2)} bp)`);
  p(`NAV ${usdc(n.navQuote)}  ok=${n.ok}  skew ${pct(n.skew)} vs target ${pct(s.hookParams.targetWeight)} HYPE`);
  p(`  pool leg   ${hype(n.pool0).padStart(18)}  ${usdc(n.pool1).padStart(16)}`);
  p(`  EVM idle   ${hype(n.evm0).padStart(18)}  ${usdc(n.evm1).padStart(16)}`);
  p(`  book leg   ${hype(n.core0).padStart(18)}  ${usdc(n.core1).padStart(16)}   (in orders: ${hype(n.coreHold0)}, ${usdc(n.coreHold1)})`);
  if (n.transit0 || n.transit1) p(`  in transit ${hype(n.transit0).padStart(18)}  ${usdc(n.transit1).padStart(16)}`);
  if (n.claims0 || n.claims1) p(`  claims     ${hype(n.claims0).padStart(18)}  ${usdc(n.claims1).padStart(16)}   (reserved, excluded from NAV)`);
  const lo = s.liveOrder;
  p(`liveOrder: ${lo.cloid === 0n ? 'none' : `${lo.isBuy ? 'buy' : 'sell'} ${px8(lo.sz)} @ ${px8(lo.limitPx)} ${lo.tif === 1 ? 'ALO' : 'IOC'} cloid ${cloidToHex(lo.cloid)} placed block ${lo.placedBlock}`}`);
  if (!opts.noFees) {
    p(`quoteFee  ${feeLine(s, true)}`);
    p(`quoteFee  ${feeLine(s, false)}`);
  }
  if (opts.pps && s.totalSupply) {
    const [b, q] = s.hodlBasket;
    const bench = (Number(formatUnits(b, 18)) * ref + Number(formatUnits(q, 6))).toFixed(6);
    p(`price per share ${f(s.pricePerShare, 6, 6)} USDC, HODL benchmark ${bench} USDC, supply ${f(s.totalSupply, 18, 4)}`);
  }
}

// ------------------------------------------------------------------ transactions

const eventAbis = [
  [dep.vault, counterbookVaultAbi],
  [dep.hook, counterbookHookAbi],
  [dep.coreAgent, coreAgentAbi],
  [ADDR.coreWriter, coreWriterAbi],
  [dep.uniswap.poolManager, poolManagerEventsAbi],
  ...(pqAddr ? [[pqAddr, postQuantumCuratorAbi]] : []),
];

function describeEvent(addr, ev) {
  const a = ev.args;
  switch (ev.eventName) {
    case 'Deposited':
      return `Deposited ${hype(a.amount0)} + ${usdc(a.amount1)} -> ${f(a.shares, 18, 4)} shares to ${nm(a.to)}`;
    case 'Redeemed':
      return `Redeemed ${f(a.shares, 18, 4)} shares: paid now ${hype(a.out0)} + ${usdc(a.out1)}; claim ${hype(a.claim0)} + ${usdc(a.claim1)}`;
    case 'Claimed':
      return `Claimed ${hype(a.amount0)} + ${usdc(a.amount1)} to ${nm(a.to)}`;
    case 'Swept':
      return `Swept ${a.token === '0x0000000000000000000000000000000000000000' ? hype(a.amount) : usdc(a.amount)} ${a.toCore ? 'HyperEVM -> HyperCore' : 'HyperCore -> HyperEVM'}`;
    case 'Recentered':
      return `Recentered ticks [${a.tickLower}, ${a.tickUpper}] liquidity ${a.liquidity}`;
    case 'Crystallized':
      return `Crystallized feeShares ${f(a.feeShares, 18, 6)}, PPS ${f(a.ppsX18, 18, 6)}, benchmark ${f(a.benchmarkX18, 18, 6)}`;
    case 'ParamsProposed':
      return `ParamsProposed ${a.paramsHash.slice(0, 10)}… activatesAt block ${a.activatesAt}`;
    case 'ParamsActivated':
      return `ParamsActivated ${a.paramsHash.slice(0, 10)}…`;
    case 'SwapPriced':
      return `SwapPriced ${a.zeroForOne ? 'sell' : 'buy'} fee ${bp(a.fee)} gap ${bp(a.gapPips)} spread ${bp(a.spreadPips)} skew ${pct(a.skewPips)} ${REGIME_NAMES[a.regime]} (bbo ${a.bid}/${a.ask})`;
    case 'MakerOrderPlaced':
      return `MakerOrderPlaced ${a.isBuy ? 'buy' : 'sell'} ${px8(a.sz)} HYPE @ ${px8(a.limitPx)} ${a.tif === 1 ? 'ALO' : 'IOC'} cloid ${cloidToHex(a.cloid)} (ref ${px8(a.refPx)})`;
    case 'MakerOrderCancelled':
      return `MakerOrderCancelled cloid ${cloidToHex(a.cloid)} reason ${a.reason} (${['', 'TTL: cancel sent', 'reprice: cancel sent', 'hold == 0: filled or rejected, inferred'][a.reason] ?? '?'})`;
    case 'RawAction': {
      const d = decodeCoreAction(a.data);
      return `CoreWriter RawAction from ${nm(a.user)}: ${d.ok ? d.summary : d.error}`;
    }
    case 'Swap':
      return `PoolManager Swap amount0 ${hype(a.amount0)} amount1 ${usdc(a.amount1)} fee ${bp(a.fee)}`;
    case 'BridgedToCore':
      return `CoreAgent BridgedToCore ${a.base ? hype(a.evmAmount) : usdc(a.evmAmount)}`;
    case 'CoreActionSent':
      return null; // the RawAction line says the same
    case 'Executed':
      return `PostQuantumCurator Executed: hash-based signature verified, one-time key #${a.leaf} (epoch ${a.epoch}) -> ${nm(a.target)} ${a.selector}`;
    default:
      return ev.eventName;
  }
}

function decodeLogs(logs) {
  const out = [];
  for (const l of logs) {
    const entry = eventAbis.find(([a]) => a.toLowerCase() === l.address.toLowerCase());
    if (!entry) continue;
    try {
      const ev = decodeEventLog({ abi: entry[1], data: l.data, topics: l.topics });
      out.push({ address: l.address, ev });
    } catch {
      /* not an event we print */
    }
  }
  return out;
}

async function send(label, from, req, { quiet = false } = {}) {
  let hash;
  try {
    // Gas estimates move with the mirrored market (the next block may read a different book), so leave headroom
    // the way wallets do; an exact estimate can run out of gas one block later.
    const gas = req.gas ?? ((await publicClient.estimateContractGas({ account: from, ...req })) * 13n) / 10n;
    hash = await walletFor(from).writeContract({ chain: devnetChain, ...req, gas });
  } catch (e) {
    throw new Error(`${label} reverted: ${e.shortMessage ?? e.message}`);
  }
  const r = await publicClient.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`${label} failed in block ${r.blockNumber} (${hash})`);
  txLog.push([label, hash, Number(r.blockNumber)]);
  p(`tx ${label}: ${hash} (block ${r.blockNumber}, gas ${r.gasUsed})`);
  const events = decodeLogs(r.logs);
  if (!quiet) for (const { address, ev } of events) {
    const d = describeEvent(address, ev);
    if (d) p(`   ${d}`);
  }
  return { receipt: r, events };
}

/** sweep(), waiting out the sweep cooldown (4 x transitBlocks since the last sweep) if it is still running. */
async function sweepWhenAllowed(label) {
  for (let i = 0; ; i++) {
    try {
      await publicClient.simulateContract({ account: who.trader, ...vault, functionName: 'sweep' });
      return send(label, who.trader, { ...vault, functionName: 'sweep' });
    } catch (e) {
      const msg = String(e.message ?? e);
      if (!/SweepCooldown|InTransit/.test(msg) || i > 30) throw new Error(`sweep: ${e.shortMessage ?? msg}`);
      if (i === 0) p(`sweep() reverts with ${/SweepCooldown/.test(msg) ? 'SweepCooldown' : 'InTransit'} for now (a sweep may run once every 4 x transitBlocks); waiting`);
      await waitBlocks(1);
    }
  }
}

/** Custom error name of a viem contract revert, else its short message. */
function revertName(e) {
  const r = typeof e?.walk === 'function' ? e.walk((x) => x?.data?.errorName) : null;
  return r?.data?.errorName ?? e?.shortMessage?.split('\n')[0] ?? String(e);
}

async function sim() {
  return (await fetch(INFO_URL.replace(/\/info$/, '/devnet/state'))).json();
}

async function info(body) {
  return (await fetch(INFO_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
}

/** Arbitrage stand-in: swaps the pool to the HyperCore reference price (gas below the hook's loop floor). */
async function arb(label = 'arbitrage to the book') {
  const s = await snapshot();
  const target = refSqrtPriceX96((s.bid + s.ask) / 2n, MANDATE.szDecimals, 18, 6);
  const cur = s.getSlot0[0];
  const gap = Number(((cur * cur - target * target) * 1_000_000n) / (target * target)) / 100;
  if (Math.abs(gap) < 0.05) return null;
  const zeroForOne = cur > target;
  const amount = zeroForOne ? parseUnits('1000', 18) : parseUnits('100000', 6);
  return send(`${label} (pool ${gap.toFixed(2)} bp ${gap > 0 ? 'above' : 'below'} the book)`, who.trader, {
    address: router,
    abi: poolSwapTestAbi,
    functionName: 'swap',
    args: [dep.poolKey, { zeroForOne, amountSpecified: -amount, sqrtPriceLimitX96: target }, { takeClaims: false, settleUsingBurn: false }, '0x'],
    value: zeroForOne ? amount : 0n,
    gas: 600_000n,
  });
}

async function swap(label, zeroForOne, amountIn) {
  const s = await snapshot();
  const { events } = await send(label, who.trader, {
    address: router,
    abi: poolSwapTestAbi,
    functionName: 'swap',
    args: [
      dep.poolKey,
      { zeroForOne, amountSpecified: -amountIn, sqrtPriceLimitX96: zeroForOne ? 4295128740n : 1461446703485210103287273052203988822378723970341n },
      { takeClaims: false, settleUsingBurn: false },
      '0x',
    ],
    value: zeroForOne ? amountIn : 0n,
    gas: 600_000n,
  });
  const priced = events.find((e) => e.ev.eventName === 'SwapPriced')?.ev.args;
  const swapEv = events.find((e) => e.ev.eventName === 'Swap')?.ev.args;
  if (priced && swapEv) {
    const v = verifySwapPriced(feeParamsFromChain(s.hookParams, s.fallbackFee), priced);
    p(`   check: SwapPriced.fee ${bp(priced.fee)} == PoolManager Swap.fee ${bp(swapEv.fee)}: ${Number(priced.fee) === Number(swapEv.fee)}; verifySwapPriced recomputes ${bp(v.expectedFee)}: ${v.matches}`);
  }
}

// ------------------------------------------------------------------ the walkthrough

async function main() {
  h('0. Local devnet deployment (chain 999 on anvil; mainnet mandate; HyperCore simulated, prices mirrored from mainnet)');
  p(`vault ${dep.vault}   hook ${dep.hook}   CoreAgent ${dep.coreAgent}`);
  p(`PoolManager ${dep.uniswap.poolManager}   StateView ${stateView}   router ${router}   poolId ${dep.poolId}`);
  p(`deploy block ${dep.deployBlock}; deploy txs: ${Object.entries(dep.txs).map(([k, v]) => `${k} ${v.slice(0, 10)}…`).join(', ')}`);
  const st0 = await sim();
  p(`mirrored mainnet market (source: ${st0.market.source}, mainnet block ${st0.market.mainnetBlock ?? 'n/a'}): bbo ${st0.market.bid} / ${st0.market.ask}, oraclePx ${st0.market.oraclePx}`);
  const bounds = await publicClient.readContract({ ...vault, functionName: 'bounds' });
  p(`bounds: paramDelayBlocks ${bounds.paramDelayBlocks}, crystallizeEveryBlocks ${bounds.crystallizeEveryBlocks} (local-only), fallback ${bp(bounds.fallbackFee)}`);

  // Faucet: anvil dev accounts get mock USDC (the mock token at the mainnet USDC address mints freely).
  for (const [k, amt] of [
    ['deployer', '10'],
    ['alice', '10000'],
    ['trader', '1000000'],
  ]) {
    await send(`faucet: mint ${amt} USDC to ${k}`, who.deployer, { address: ADDR.usdc, abi: mockUsdcAbi, functionName: 'mint', args: [who[k], parseUnits(amt, 6)] }, { quiet: true });
  }
  await send('trader approves the router', who.trader, { address: ADDR.usdc, abi: mockUsdcAbi, functionName: 'approve', args: [router, maxUint256] }, { quiet: true });

  // --step skips the seed when the vault already has depositors (pnpm devnet --fresh seeded it).
  const seeded = (await publicClient.readContract({ address: dep.vault, abi: erc20Abi, functionName: 'totalSupply' })) > 0n;
  const skipSeed = STEP && seeded;
  if (STEP) {
    beatTotal = skipSeed ? 12 : 13;
    const cur0 = await publicClient.readContract({ ...vault, functionName: 'params' });
    const lo0 = await publicClient.readContract({ ...hook, functionName: 'liveOrder' });
    if (cur0.targetWeight !== 500_000 || lo0.cloid !== 0n) {
      p('');
      p('NOTE: this devnet already ran the walkthrough (target weight is not 50%, or an order is live), so this take');
      p('will not match the shot list. For a clean take: stop the devnet, run pnpm devnet --fresh, then run this again.');
    }
    if (skipSeed) {
      p('');
      p('The vault is already seeded (pnpm devnet --fresh did it):');
      printState(await snapshot(), { pps: true });
    }
  }
  if (!skipSeed) await beat('Seed the vault', 'Inventory fills: about 6,000 USDC of value deposited in two deposits, 20% swept to the HyperCore book leg, the rest put in the v4 pool.');
  if (!skipSeed) await seed();
  if (SEED_ONLY) {
    const s = await snapshot();
    printState(s, { pps: true });
    p('');
    p(`seeded: NAV ${usdc(s.nav.navQuote)}, CoreAgent active, no demo swaps yet, no live order.`);
    return;
  }
  await walkthrough(bounds, skipSeed);
}

async function seed() {
  // ---------------------------------------------------------------- 1
  h('1. Activate the CoreAgent on HyperCore (runbook step 6)');
  const active0 = await publicClient.readContract({ address: dep.coreAgent, abi: coreAgentAbi, functionName: 'coreAccountActive' });
  p(`coreAccountActive() = ${active0}: unactivated accounts cannot send CoreWriter actions`);
  if (!active0) {
    await send('deployer approves the CoreDepositWallet', who.deployer, { address: ADDR.usdc, abi: mockUsdcAbi, functionName: 'approve', args: [ADDR.coreDepositWallet, parseUnits('2', 6)] }, { quiet: true });
    await send('deployer bridges 2 USDC to its own HyperCore account (CoreDepositWallet.deposit, spot dex)', who.deployer, {
      address: ADDR.coreDepositWallet,
      abi: cdwAbi,
      functionName: 'deposit',
      args: [parseUnits('2', 6), 0xffffffff],
    });
    await waitUntil(async () => (await sim()).exists.includes(who.deployer.toLowerCase()), 'the bridge credit');
    p('HyperCore credited the deployer (2 USDC)');
    await send('deployer spot-sends 1 USDC on HyperCore to the CoreAgent (CoreWriter action 6)', who.deployer, {
      address: ADDR.coreWriter,
      abi: coreWriterAbi,
      functionName: 'sendRawAction',
      args: [encodeSpotSend({ destination: dep.coreAgent, token: 0, wei: 100_000_000n })],
    });
    await waitUntil(() => publicClient.readContract({ address: dep.coreAgent, abi: coreAgentAbi, functionName: 'coreAccountActive' }), 'coreUserExists(CoreAgent)');
    p('coreAccountActive() = true (precompile 0x0810)');
  }

  // ---------------------------------------------------------------- 2
  h('2. Seed: deposit about 5,000 USDC of value at the book mid, sweep the book leg to HyperCore, recenter');
  await arb('arbitrage the empty pool to the book (no liquidity yet, so it is free)');
  let s = await snapshot();
  const mid = (s.bid + s.ask) / 2n; // 10^6 units
  const params0 = s.hookParams;
  // Target-weight split of the seed (the vault holds nothing yet, so the target mix is its composition).
  const valueUsdc = 5_000n * 10n ** 6n;
  const quoteIn = (valueUsdc * (1_000_000n - BigInt(params0.targetWeight))) / 1_000_000n;
  const baseIn = ((valueUsdc - quoteIn) * 10n ** 18n) / mid; // mid is USDC per HYPE in 10^6 units
  await send('alice approves the vault', who.alice, { address: ADDR.usdc, abi: mockUsdcAbi, functionName: 'approve', args: [dep.vault, maxUint256] }, { quiet: true });
  const [preview, used0, used1] = await publicClient.readContract({ ...vault, functionName: 'quoteDeposit', args: [baseIn, quoteIn] });
  p(`quoteDeposit(${hype(baseIn)}, ${usdc(quoteIn)}) = ${f(preview, 18, 4)} shares for ${hype(used0)} + ${usdc(used1)} (the first deposit sets the composition)`);
  await send('alice deposits', who.alice, { ...vault, functionName: 'deposit', args: [baseIn, quoteIn, (preview * 99n) / 100n, who.alice], value: baseIn });
  printState(await snapshot(), { noFees: true });

  await send('sweep (anyone): move the book-leg target (20% of NAV) to HyperCore', who.trader, { ...vault, functionName: 'sweep' });
  printState(await snapshot(), { noFees: true });
  await waitUntil(async () => {
    const x = await snapshot();
    return !x.inTransit && x.nav.core0 > 0n && x.nav.core1 > 0n;
  }, 'the HyperCore credits and the end of the transit window');
  p('HyperCore credited the CoreAgent; transit window over');

  p('Later deposits are proportional to the vault\'s net composition. quoteDeposit pairs an amount with the other token:');
  const offer1 = parseUnits('500', 6);
  const [, pair0] = await publicClient.readContract({ ...vault, functionName: 'quoteDeposit', args: [parseUnits('1000', 18), offer1] });
  const [qs, q0, q1] = await publicClient.readContract({ ...vault, functionName: 'quoteDeposit', args: [pair0, offer1] });
  p(`quoteDeposit pairs ${usdc(offer1)} with ${hype(pair0)}: takes ${hype(q0)} + ${usdc(q1)} for ${f(qs, 18, 4)} shares`);
  await send('alice deposits in the vault\'s mix (msg.value = the HYPE taken; only the USDC taken is pulled)', who.alice, {
    ...vault,
    functionName: 'deposit',
    args: [q0, q1, (qs * 995n) / 1000n, who.alice],
    value: q0,
  });
  await arb();
  await send('recenter (anyone): put EVM idle into the v4 position around the book mid', who.trader, { ...vault, functionName: 'recenter' });
  printState(await snapshot(), { pps: true });
}

async function walkthrough(bounds, skippedSeed) {
  let s;
  await sleep(STEP_PAUSE_MS);

  // ---------------------------------------------------------------- 3
  await beat('Swap: the trader sells 4 HYPE into the pool', 'Pool swap fee pane: the pool drops below the book, so the buy side now pays the gap term; footer says "matches the hook".');
  h('3. Swaps through the v4 pool (PoolSwapTest router): the fee follows gap, spread and skew');
  p('Each swap is priced in beforeSwap from the HyperCore book read in the same block. Swaps carry 600k gas, below the');
  p('hook\'s 650k floor for running the rebalancing loop inside a swap, so dispatch is left to poke() below.');
  if (skippedSeed) await arb('arbitrage: the book moved since seeding, realign the pool first');
  await swap('trader sells 4 HYPE to the pool', true, parseUnits('4', 18));
  s = await snapshot();
  printState(s);
  p('-> the pool now trades below the book: a buy (the arbitrage direction) pays the gap term, a sell does not.');
  await beat('Swap: the trader buys HYPE with 600 USDC', 'Pool swap fee pane: the pool moves above the book, so now the sell side is toxic and pays the gap.');
  await swap('trader buys HYPE with 600 USDC', false, parseUnits('600', 6));
  s = await snapshot();
  printState(s);
  p('-> now the pool is above the book: selling into it is the toxic side and pays the gap.');
  await beat('Arbitrage back to the book', 'Book vs pool chart: the pool line rejoins the book mid; the arbitrageur paid the gap fee to the LPs.');
  await arb('arbitrage back to the book (pays the gap fee to LPs)');
  printState(await snapshot());
  await sleep(STEP_PAUSE_MS);

  // ---------------------------------------------------------------- 4
  await beat('Curator proposes target weight 50% -> 35% (hash-signed)', `Details > Curator: the hash-based key spends one of its one-time keys; "Parameter change pending" counts down ${bounds.paramDelayBlocks} blocks; activating early reverts.`);
  h('4. Curator strategy migration: target HYPE weight 50% -> 35% (and hard band 15% -> 20%, so the rebalance stays passive)');
  const cur = await publicClient.readContract({ ...vault, functionName: 'params' });
  const next = { ...cur, targetWeight: 350_000, hardBand: 200_000 };
  let pe;
  if (pqAddr) {
    // The vault's curator is a PostQuantumCurator: it calls proposeParams only on a hash-based one-time
    // signature over (chain, curator, epoch, key index, target, calldata), verified on-chain. Hybrid mode: the
    // transaction must also come from its operator (the curator account).
    const pq = { address: pqAddr, abi: postQuantumCuratorAbi };
    const data = encodeFunctionData({ abi: counterbookVaultAbi, functionName: 'proposeParams', args: [next] });
    const [used, epoch, capacity] = await Promise.all(
      ['usedCount', 'epoch', 'capacity'].map((fn) => publicClient.readContract({ ...pq, functionName: fn })),
    );
    const leaf = Number(used);
    const digest = postQuantumExecuteDigest({ chainId: devnetChain.id, curator: pqAddr, epoch: BigInt(epoch), leaf, target: dep.vault, data });
    const { sig, proof } = hashSigSign(devnetCuratorKeys(), DEVNET_PQ_MASTER, leaf, digest);
    p(`curator signs with hash-based one-time key #${leaf} of ${capacity} (WOTS+ over keccak-256: ${sig.length * 32} bytes + a ${proof.length}-hash Merkle proof)`);
    ({ events: pe } = await send('curator execute(proposeParams), hash-signed', who.curator, {
      ...pq,
      functionName: 'execute',
      args: [dep.vault, data, leaf, sig, proof],
    }));
    try {
      await publicClient.simulateContract({ account: who.curator, ...pq, functionName: 'execute', args: [dep.vault, data, leaf, sig, proof] });
      p('   (unexpected: replaying the signature would succeed)');
    } catch (e) {
      p(`   replaying the same signature reverts (eth_call): ${revertName(e)}`);
    }
    try {
      await publicClient.simulateContract({ account: who.curator, ...vault, functionName: 'proposeParams', args: [next] });
      p('   (unexpected: the ECDSA account could call proposeParams directly)');
    } catch (e) {
      p(`   proposeParams straight from the curator's ECDSA account reverts (eth_call): ${revertName(e)}`);
    }
  } else {
    ({ events: pe } = await send('curator proposeParams', who.curator, { ...vault, functionName: 'proposeParams', args: [next] }));
  }
  const activatesAt = Number(pe.find((e) => e.ev.eventName === 'ParamsProposed')?.ev.args.activatesAt ?? 0);
  const [pending, at, exists] = await publicClient.readContract({ ...vault, functionName: 'pendingParams' });
  p(`pendingParams(): exists=${exists}, activatesAt=${at}, targetWeight ${pct(cur.targetWeight)} -> ${pct(pending.targetWeight)}, hardBand ${pct(cur.hardBand)} -> ${pct(pending.hardBand)}`);
  p('depositors who disagree can redeem during the delay; the curator cannot skip it:');
  try {
    await publicClient.simulateContract({ account: who.trader, ...vault, functionName: 'activateParams' });
    p('   (unexpected: activateParams() would succeed before the delay)');
  } catch (e) {
    p(`   activateParams() before the delay reverts (eth_call): ${revertName(e)}`);
  }
  for (;;) {
    const b = await blockNumber();
    if (b >= activatesAt) break;
    if ((activatesAt - b) % 10 === 0 || activatesAt - b <= 3) p(`block ${b}: ${activatesAt - b} blocks to go`);
    await sleep(1_000);
  }
  p(`block ${await blockNumber()}: the delay has passed`);
  await beat('Activate the new target', 'Inventory pane: the vault is now about 15% long HYPE against 35%; fee pane: sells pay the skew term, buys get a discount.');
  await send('activateParams (anyone, after the delay)', who.trader, { ...vault, functionName: 'activateParams' });
  s = await snapshot();
  printState(s);
  p(`-> the vault is now ${pct(s.nav.skew)} long HYPE against the new 35% target: sells pay the skew term, buys get a discount.`);
  await sleep(STEP_PAUSE_MS);

  // ---------------------------------------------------------------- 5
  await beat('poke() places a maker order on HyperCore', 'Book @107 ladder: a brass "Vault" ask behind the touch (or "deeper than shown"); Details > Book leg orders: the same order, joined by cloid.');
  h('5. poke(): the hook rebalances with a maker (ALO) order on HyperCore through CoreWriter');
  let { events: ke } = await send('poke (anyone)', who.trader, { ...hook, functionName: 'poke', gas: 1_500_000n });
  let placed = ke.find((e) => e.ev.eventName === 'MakerOrderPlaced')?.ev.args;
  let cloid = null;
  let placedBlock = 0;
  let rested = null;
  // HyperCore runs the order a couple of blocks after the EVM block. If the book moved through the price in
  // between, a post-only order would cross, and HyperCore rejects it without telling anyone. The hook finds
  // out the way it finds out about fills: after the cooldown, the next poke sees hold == 0, clears the record
  // (reason 3) and posts a fresh order at the new touch.
  for (let attempt = 1; placed; attempt++) {
    cloid = cloidToHex(placed.cloid);
    placedBlock = Number((await snapshot()).liveOrder.placedBlock);
    if (attempt === 1) p(`HyperCore runs CoreWriter actions after the EVM block; the simulator applies them ${(await sim()).delayBlocks} blocks later.`);
    rested = await waitUntil(async () => {
      return (await sim()).orders.find((x) => x.cloid === cloid) ?? null;
    }, 'HyperCore to process the order');
    if (rested.status === 'open' || rested.status === 'filled') break;
    p(`HyperCore rejected it silently (${rested.status}): the book moved through ${rested.limitPx} before HyperCore ran the action.`);
    if (attempt >= 5) break;
    p('the hook is not told; after the cooldown the next poke sees hold == 0, clears its record and posts a fresh order:');
    const last = Number((await snapshot()).lastDispatchBlock);
    while ((await blockNumber()) < last + Number(s.hookParams.cooldownBlocks)) await sleep(500);
    ({ events: ke } = await send('poke (after the cooldown): replace the rejected order', who.trader, { ...hook, functionName: 'poke', gas: 1_500_000n }));
    placed = ke.find((e) => e.ev.eventName === 'MakerOrderPlaced')?.ev.args;
  }
  if (!placed) {
    p('no order placed (see the state below)');
    printState(await snapshot());
    beatNo += 2; // no fill to wait for
  } else {
    if (rested.status !== 'open' && rested.status !== 'filled') {
      p(`HyperCore rejected every attempt: ${rested.status}`);
      beatNo += 2;
    } else {
      const ob = await info({ type: 'frontendOpenOrders', user: dep.coreAgent });
      const row = ob.find((o) => o.cloid === cloid);
      p(`HyperCore openOrders for the CoreAgent: ${row ? `${row.side === 'A' ? 'sell' : 'buy'} ${row.sz} @ ${row.limitPx} ${row.tif} oid ${row.oid} cloid ${row.cloid}` : `(already ${rested.status})`}`);
      printState(await snapshot(), { noFees: true });
      const ttl = Number(s.hookParams.ttlBlocks);
      const cooldown = Number(s.hookParams.cooldownBlocks);
      await beat(
        `Wait for the fill (or the ${ttl}-block TTL cancel)`,
        'Book leg orders: the order fills when the mirrored mainnet book trades through its price; if it does not, a poke cancels it.',
      );
      p(`it rests until the mirrored mainnet book crosses ${rested.limitPx} (fill), or until it is ${ttl} blocks old and a poke cancels it (TTL)`);
      let filled = null;
      let lastNote = 0;
      for (;;) {
        const st = await sim();
        const o = st.orders.find((x) => x.cloid === cloid);
        if (o?.status === 'filled') {
          filled = st.fills.find((x) => x.cloid === cloid);
          break;
        }
        const b = await blockNumber();
        if (b > placedBlock + ttl) break;
        if (b - lastNote >= 5) {
          lastNote = b;
          p(`block ${b}: book ${px8(BigInt(st.market.bid) * 100n)} / ${px8(BigInt(st.market.ask) * 100n)}, order ${o?.side === 'A' ? 'sells' : 'buys'} at ${o?.limitPx}; age ${b - placedBlock}/${ttl}`);
        }
        await sleep(500);
      }
      if (filled) {
        p(`FILLED on HyperCore: ${filled.side === 'A' ? 'sold' : 'bought'} ${filled.sz} HYPE @ ${filled.px}, ${filled.crossed ? 'taker' : 'maker'} fee ${filled.fee} ${filled.feeToken} (${filled.crossed ? '0.070%' : '0.040%'}), oid ${filled.oid}`);
        printState(await snapshot(), { noFees: true });
        const last = Number((await snapshot()).lastDispatchBlock);
        while ((await blockNumber()) < last + cooldown) await sleep(500);
        await beat('Next poke: inventory back toward target', 'Inventory pane: skew is closer to 35%; Activity: the hook infers the fill from balances and may post the next order.');
        p('the hook never hears about fills; on the next poke it sees hold == 0 and clears its record (reason 3):');
        await send('poke (after the cooldown)', who.trader, { ...hook, functionName: 'poke', gas: 1_500_000n });
      } else {
        p(`not filled within ${ttl} blocks; the next poke cancels it (reason 1, TTL) with CoreWriter action 11:`);
        await send('poke (order past its TTL)', who.trader, { ...hook, functionName: 'poke', gas: 1_500_000n });
        await waitUntil(async () => (await sim()).orders.find((x) => x.cloid === cloid)?.status === 'canceled', 'HyperCore to cancel');
        p('HyperCore cancelled it; the hold is released. The hook keeps its record until a later loop sees hold == 0,');
        p('so a cancel that did not land would be sent again:');
        const last = Number((await snapshot()).lastDispatchBlock);
        while ((await blockNumber()) < last + cooldown) await sleep(500);
        await beat('Next poke: clear the cancelled order and post a fresh one', 'Book leg orders: the cancelled order is gone and a new vault order is placed at the current touch.');
        await send('poke (after the cooldown)', who.trader, { ...hook, functionName: 'poke', gas: 1_500_000n });
      }
      const fills = await info({ type: 'userFills', user: dep.coreAgent });
      p(`HyperCore userFills for the CoreAgent: ${fills.length ? fills.map((x) => `${x.side === 'A' ? 'sell' : 'buy'} ${x.sz} @ ${x.px} fee ${x.fee} ${x.feeToken} cloid ${x.cloid}`).join('; ') : 'none'}`);
      await waitBlocks(Number((await sim()).delayBlocks) + 1);
      printState(await snapshot());
    }
  }
  await sleep(STEP_PAUSE_MS);

  // ---------------------------------------------------------------- 6
  await beat('Alice redeems 40% of her shares', 'Activity: Redeemed; the pool leg and idle are paid now, the book-leg share becomes a claim waiting on HyperCore.');
  h('6. Redemption: the pool leg and idle are paid at once; the book-leg share becomes an async claim');
  await arb();
  const aliceShares = await publicClient.readContract({ address: dep.vault, abi: erc20Abi, functionName: 'balanceOf', args: [who.alice] });
  const redeemShares = (aliceShares * 40n) / 100n;
  const hypeBefore = await publicClient.getBalance({ address: who.alice });
  {
    // What a nav()-based preview predicts vs what the contract pays (the app used to derive redeem minimums from nav()).
    const pre = await snapshot();
    const supply = pre.totalSupply;
    const naive0 = ((pre.nav.pool0 + pre.nav.evm0) * redeemShares) / supply;
    const naive1 = ((pre.nav.pool1 + pre.nav.evm1) * redeemShares) / supply;
    const { result } = await publicClient.simulateContract({ account: who.alice, ...vault, functionName: 'redeem', args: [redeemShares, 0n, 0n, who.alice] });
    const d = (a, b) => (b === 0n ? 'n/a' : `${((Number(a - b) / Number(b)) * 100).toFixed(2)}%`);
    p(`preview check: nav()-based estimate ${hype(naive0)} + ${usdc(naive1)}; simulated redeem pays ${hype(result[0])} + ${usdc(result[1])} (${d(result[0], naive0)}, ${d(result[1], naive1)})`);
  }
  await send(`alice redeems 40% of her shares (${f(redeemShares, 18, 4)})`, who.alice, { ...vault, functionName: 'redeem', args: [redeemShares, 0n, 0n, who.alice] });
  let claim = await publicClient.readContract({ ...vault, functionName: 'claimOf', args: [who.alice] });
  p(`claimOf(alice) = ${hype(claim[0])} + ${usdc(claim[1])}, ready=${claim[2]}`);
  printState(await snapshot(), { noFees: true });
  await beat('Sweep the claim back from HyperCore', 'Activity: Swept HyperCore -> HyperEVM (CoreWriter action 13); the claim turns ready a couple of blocks later.');
  if (!claim[2]) {
    while ((await publicClient.readContract({ ...vault, functionName: 'inTransit' }))) await sleep(500);
    await sweepWhenAllowed('sweep (anyone): bring the claimed book-leg funds back from HyperCore (CoreWriter action 13)');
    claim = await waitUntil(async () => {
      const c = await publicClient.readContract({ ...vault, functionName: 'claimOf', args: [who.alice] });
      return c[2] ? c : null;
    }, 'the HyperCore -> HyperEVM credits');
    p(`HyperCore sent the funds to the CoreAgent's EVM address; claimOf(alice) ready=${claim[2]}`);
  }
  await beat('Alice claims', 'Activity: Claimed; the claims line disappears from Inventory.');
  const usdcBefore = await publicClient.readContract({ address: ADDR.usdc, abi: mockUsdcAbi, functionName: 'balanceOf', args: [who.alice] });
  await send('alice claims', who.alice, { ...vault, functionName: 'claim', args: [who.alice] });
  const usdcAfter = await publicClient.readContract({ address: ADDR.usdc, abi: mockUsdcAbi, functionName: 'balanceOf', args: [who.alice] });
  p(`alice USDC +${usdc(usdcAfter - usdcBefore)} from the claim; HYPE balance change since the redemption ${hype((await publicClient.getBalance({ address: who.alice })) - hypeBefore)} (net of gas)`);
  while ((await publicClient.readContract({ ...vault, functionName: 'inTransit' }))) await sleep(500);
  printState(await snapshot(), { pps: true });
  await sleep(STEP_PAUSE_MS);

  // ---------------------------------------------------------------- 7
  await beat('Crystallize the performance fee', 'Activity: Crystallized; a fee is minted only if price per share beat the HODL benchmark (high-water mark).');
  h('7. Crystallize: the performance fee is paid only on outperformance against HODL (high-water mark)');
  const [, lastRecenter] = await publicClient.readContract({ ...vault, functionName: 'lastActionBlocks' });
  const [crystallizedAt] = await publicClient.readContract({ ...vault, functionName: 'lastActionBlocks' });
  const due = Number(crystallizedAt) + Number(bounds.crystallizeEveryBlocks);
  if ((await blockNumber()) < due) await waitBlocks(due - (await blockNumber()), 'crystallizeEveryBlocks');
  void lastRecenter;
  await arb();
  printState(await snapshot(), { pps: true, noFees: true });
  await send('crystallize (anyone)', who.trader, { ...vault, functionName: 'crystallize' });
  printState(await snapshot(), { pps: true, noFees: true });

  h('Transactions');
  for (const [label, hash, block] of txLog) p(`${String(block).padStart(5)}  ${hash}  ${label}`);
  const st = await sim();
  p(`HyperCore simulator: ${JSON.stringify(st.stats)}`);
  if (STEP) {
    console.log('\n>> Walkthrough complete. For another take: stop the devnet (Ctrl-C) and run pnpm devnet --fresh.');
  }
}

main().then(
  () => input?.close(), // the line reader would otherwise keep the process alive
  (e) => {
    console.error(`\nscenario failed: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  },
);
