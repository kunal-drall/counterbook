// pnpm devnet: the whole Counterbook stack on a local chain, from a fresh clone.
//
//   1. anvil on 127.0.0.1:8545, chain id 999, 1 s blocks
//   2. HyperCore mocks at the precompile addresses, CoreWriter at 0x3333..3333, the HYPE system
//      address, mock USDC and CoreDepositWallet at their mainnet addresses, Multicall3
//   3. the real contracts (contracts/src) deployed with an anvil dev account, plus a v4 PoolManager,
//      StateView and PoolSwapTest router; record in packages/sdk/src/deployments/local.json (gitignored)
//   4. hypercore.mjs: mirrors the real mainnet book into the mocks every second and simulates HyperCore
//      (orders, fills, bridging, info API on :8547)
//   5. the web app on http://localhost:3105 with the dev-only devnet overrides
//   6. scenario.mjs: the end-to-end walkthrough (deposit ... crystallize)
//
// Flags: --no-app, --no-scenario, --exit (stop after the scenario), --capture (Playwright screenshots
// after the scenario), --step (run the scenario one beat at a time, waiting for Enter), --fresh (for
// recording takes: stop whatever a previous devnet left on the ports, start clean, seed the vault, and
// stop at "Ready to record" with no demo swaps run; add --step to run the walkthrough right after).
// --bake (for the hosted devnet image, deploy/railway): build, deploy and seed exactly as --fresh does,
// with no app, then write the chain state (anvil_dumpState), the simulator state, the deployment record
// to .state/baked (or $DEVNET_BAKE_DIR) and exit. hosted.mjs starts from there.
// Ctrl-C stops every process this started.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  ADDR,
  ANVIL_ARGS,
  ANVIL_PORT,
  APP_PORT,
  APP_URL,
  CHAIN_ID,
  COMMITTED_DEPLOYMENT_FILES,
  CONTRACTS_DIR,
  DEVNET_DIR,
  INFO_PORT,
  INFO_URL,
  LOCAL_RECORD,
  MAINNET_RPC_URL,
  ROLE,
  ROOT,
  RPC_URL,
  STATE_DIR,
  WEB_DIR,
  ensureStateDir,
  makeLogger,
  rpc,
  rpcUp,
  sleep,
} from './lib/common.mjs';
import { multicall3CreationCode } from './lib/chain.mjs';
import { devnetCuratorKeys } from './lib/pq.mjs';
import { readMainnetMarket, writeMarket } from './lib/mirror.mjs';
import { describeHolders, portBusy, stopStaleDevnet } from './lib/procs.mjs';

const args = new Set(process.argv.slice(2));
const BAKE = args.has('--bake');
if (BAKE) for (const a of ['--no-app', '--no-scenario', '--exit']) args.add(a);
const BAKE_DIR = process.env.DEVNET_BAKE_DIR ?? join(STATE_DIR, 'baked');
const FRESH = args.has('--fresh');
const STEP = args.has('--step');
const log = makeLogger('devnet', 'devnet.log');
const NODE_FLAGS = ['--experimental-transform-types', '--no-warnings', '--import', join(DEVNET_DIR, 'lib', 'register.mjs')];
const children = [];
let stopping = false;

const FORGE_ENV = {
  FOUNDRY_OUT: join(STATE_DIR, 'out'),
  FOUNDRY_CACHE_PATH: join(STATE_DIR, 'cache'),
  FOUNDRY_BROADCAST: join(STATE_DIR, 'broadcast'),
  FOUNDRY_ALLOW_PATHS: JSON.stringify([join(DEVNET_DIR, 'contracts')]),
};
const SCRIPT = '../tools/local-devnet/contracts/Devnet.s.sol';
// Deploy-script output stays under .state (gitignored): never contracts/out, contracts/broadcast or contracts/deployments.

function die(msg) {
  log.warn(msg);
  stopAll(1);
}

// ------------------------------------------------------------------ preflight

function have(cmd, argv = ['--version']) {
  const r = spawnSync(cmd, argv, { encoding: 'utf8' });
  return r.status === 0 ? (r.stdout || '').split('\n')[0] : null;
}

async function preflight() {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 22) die(`Node ${process.versions.node}: Node 22 is required (type stripping and module.registerHooks).`);
  const forge = have('forge');
  const anvil = have('anvil');
  if (!forge || !anvil) {
    die(`${!forge && !anvil ? 'forge and anvil are' : !forge ? 'forge is' : 'anvil is'} not on PATH. Install Foundry (https://getfoundry.sh: curl -L https://foundry.paradigm.xyz | bash, then foundryup) and open a new terminal; ~/.foundry/bin must be on PATH.`);
    return;
  }
  log.info(`${forge.split(' (')[0]}, ${anvil.split(' (')[0]}, node ${process.versions.node}`);
  for (const f of [
    'contracts/lib/forge-std/src/Script.sol',
    'contracts/lib/uniswap-hooks/lib/v4-core/src/PoolManager.sol',
    'contracts/lib/uniswap-hooks/lib/v4-periphery/src/lens/StateView.sol',
    'contracts/lib/hyper-evm-lib/src/interfaces/ICoreWriter.sol',
  ]) {
    if (!existsSync(join(ROOT, f))) die(`${f} is missing: run git submodule update --init --recursive`);
  }
  if (!existsSync(join(ROOT, 'packages/sdk/node_modules/viem')) || !existsSync(join(WEB_DIR, 'node_modules/next'))) {
    die('Workspace dependencies are missing: run pnpm install');
  }
  const ports = [
    [ANVIL_PORT, 'anvil'],
    [INFO_PORT, 'HyperCore simulator'],
    ...(args.has('--no-app') ? [] : [[APP_PORT, 'web app']]),
  ];
  if (FRESH) {
    const { stopped, blocked } = await stopStaleDevnet(ports, (m) => log.info(`--fresh: ${m}`));
    if (blocked.length) {
      die(`--fresh cannot free the devnet ports:\n  ${blocked.join('\n  ')}\nStop that process yourself, or move the devnet with DEVNET_ANVIL_PORT / DEVNET_INFO_PORT / DEVNET_APP_PORT.`);
      return;
    }
    log.info(stopped.length ? `--fresh: stopped ${stopped.length} leftover process(es); ports ${ports.map((p) => p[0]).join(', ')} are free` : `--fresh: nothing left over; ports ${ports.map((p) => p[0]).join(', ')} are free`);
  }
  const busy = [];
  for (const [port, what] of ports) {
    if (await portBusy(port)) busy.push(`port ${port} (${what}) is in use by ${describeHolders(port)}`);
  }
  if (busy.length) {
    die(`${busy.join('\n  ')}\nA previous devnet is probably still running. Run pnpm devnet --fresh to stop it and start clean, or stop it yourself and retry.`);
  }
}

// ------------------------------------------------------------------ processes

function startChild(name, cmd, argv, { cwd = ROOT, env = {}, logFile, inherit = false } = {}) {
  const out = logFile ? openSync(join(ensureStateDir(), logFile), 'a') : 'ignore';
  const child = spawn(cmd, argv, {
    cwd,
    env: { ...process.env, ...env },
    stdio: inherit ? 'inherit' : ['ignore', out, out],
    detached: true, // own process group, so Ctrl-C cleanup can stop grandchildren (next dev)
  });
  if (typeof out === 'number') closeSync(out);
  child.on('exit', (code, signal) => {
    if (!stopping && !child.expectedExit) log.warn(`${name} exited (${signal ?? code})${logFile ? `; see ${join(STATE_DIR, logFile)}` : ''}`);
  });
  children.push({ name, child });
  return child;
}

function signalAll(sig) {
  for (const { child } of children) {
    try {
      process.kill(-child.pid, sig);
    } catch {
      /* already gone */
    }
  }
}

function stopAll(code = 0) {
  if (stopping) return;
  stopping = true;
  children.reverse();
  signalAll('SIGTERM');
  // next dev and anvil usually exit at once; anything still there after 2 s is killed.
  setTimeout(() => {
    signalAll('SIGKILL');
    process.exit(code);
  }, 2_000);
}

process.on('SIGINT', () => {
  log.info('stopping (Ctrl-C)');
  stopAll(0);
});
process.on('SIGTERM', () => stopAll(0));

function run(cmd, argv, opts = {}) {
  const r = spawnSync(cmd, argv, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts, env: { ...process.env, ...(opts.env ?? {}) } });
  if (r.status !== 0) {
    const tail = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim().split('\n').slice(-25).join('\n');
    throw new Error(`${cmd} ${argv.slice(0, 3).join(' ')} failed:\n${tail}`);
  }
  return r.stdout;
}

async function waitFor(what, fn, timeoutMs, everyMs = 500) {
  const t0 = Date.now();
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* not yet */
    }
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(everyMs);
  }
}

// ------------------------------------------------------------------ steps

/**
 * Always builds from the current sources: `forge build src` refreshes contracts/out (forge's content-hashed
 * cache only skips files that did not change) and the SDK ABIs are regenerated from it, so the app and the
 * scripts use the ABIs of the contracts being deployed. The deploy script compiles the devnet contracts.
 */
function build() {
  log.info('forge build src (contracts/out), then regenerating the SDK ABIs (pnpm --filter @counterbook/sdk gen:abis)');
  run('forge', ['build', 'src'], { cwd: CONTRACTS_DIR });
  run('pnpm', ['--filter', '@counterbook/sdk', 'gen:abis'], { cwd: ROOT });
  const changed = spawnSync('git', ['status', '--porcelain', '--', 'packages/sdk/src/abis'], { cwd: ROOT, encoding: 'utf8' }).stdout?.trim();
  if (changed) log.info(`SDK ABIs changed to match contracts/src:\n${changed}`);
}

async function startAnvil() {
  const argv = ANVIL_ARGS;
  log.info(`anvil ${argv.join(' ')}`);
  startChild('anvil', 'anvil', argv, { logFile: 'anvil.log' });
  await waitFor('anvil', () => rpcUp(), 20_000, 200);
  const id = Number(await rpc('eth_chainId'));
  if (id !== CHAIN_ID) throw new Error(`anvil reports chain ${id}`);
}

const MOCK_TARGETS = [
  ['BboMock', ADDR.bbo, '0x080e bbo'],
  ['PxMock', ADDR.oraclePx, '0x0807 oraclePx'],
  ['PxMock', ADDR.spotPx, '0x0808 spotPx'],
  ['SpotBalanceMock', ADDR.spotBalance, '0x0801 spotBalance'],
  ['UserExistsMock', ADDR.coreUserExists, '0x0810 coreUserExists'],
  ['DevnetCoreWriter', ADDR.coreWriter, 'CoreWriter 0x3333..3333'],
  ['HypeSystemMock', ADDR.hypeSystem, 'HYPE system address 0x2222..2222'],
  ['MockUSDC', ADDR.usdc, 'USDC (6 decimals)'],
  ['MockCoreDepositWallet', ADDR.coreDepositWallet, 'CoreDepositWallet'],
];

/** Copies each mock's runtime code from its throwaway address to the address the contracts call. */
async function installMocks(accounts, mockAt) {
  for (const [name, target, label] of MOCK_TARGETS) {
    const from = mockAt[name];
    if (!from) throw new Error(`the deploy script did not log MOCK ${name}`);
    const code = await rpc('eth_getCode', [from, 'latest']);
    if (!code || code === '0x') throw new Error(`${name} has no code`);
    await rpc('anvil_setCode', [target, code]);
    log.file(`setCode ${label} ${target} <- ${name} ${from}`);
  }
  // ERC20 name / symbol live in storage (slots 3 and 4, OpenZeppelin ERC20 layout).
  for (const slot of ['0x3', '0x4']) {
    const v = await rpc('eth_getStorageAt', [mockAt.MockUSDC, slot, 'latest']);
    await rpc('anvil_setStorageAt', [ADDR.usdc, `0x${slot.slice(2).padStart(64, '0')}`, v]);
  }
  // Multicall3 at its canonical address (viem / wagmi multicall target).
  const existing = await rpc('eth_getCode', [ADDR.multicall3, 'latest']);
  if (!existing || existing === '0x') {
    const hash = await rpc('eth_sendTransaction', [{ from: accounts[ROLE.deployer], data: multicall3CreationCode() }]);
    const rcpt = await waitFor('Multicall3 deploy', () => rpc('eth_getTransactionReceipt', [hash]), 20_000, 250);
    const code = await rpc('eth_getCode', [rcpt.contractAddress, 'latest']);
    if (!code.includes('82ad56cb')) throw new Error('Multicall3 runtime has no aggregate3');
    await rpc('anvil_setCode', [ADDR.multicall3, code]);
  }
  log.info(`mocks installed: ${MOCK_TARGETS.map((t) => t[2]).join(', ')}; Multicall3`);
}

async function deploy(accounts, market) {
  const pq = devnetCuratorKeys();
  log.info(`post-quantum curator key: height ${pq.height} (${2 ** pq.height} one-time keys), root ${pq.root}`);
  log.info(`forge script Devnet.s.sol (compiles contracts/src and the devnet contracts, about 40 s), reference bbo ${market.bid} / ${market.ask}`);
  const out = run(
    'forge',
    ['script', `${SCRIPT}:Devnet`, '--rpc-url', RPC_URL, '--broadcast', '--unlocked', '--sender', accounts[ROLE.deployer]],
    {
      cwd: CONTRACTS_DIR,
      env: {
        ...FORGE_ENV,
        REF_BID: market.bid.toString(),
        REF_ASK: market.ask.toString(),
        CURATOR: accounts[ROLE.curator],
        PQ_ROOT: pq.root,
        PQ_SEED: pq.seed,
        PQ_HEIGHT: String(pq.height),
        PROTOCOL_FEE_RECIPIENT: accounts[ROLE.protocol],
        DEVNET_PARAM_DELAY_BLOCKS: process.env.DEVNET_PARAM_DELAY_BLOCKS ?? '30',
        DEVNET_CRYSTALLIZE_EVERY_BLOCKS: process.env.DEVNET_CRYSTALLIZE_EVERY_BLOCKS ?? '60',
      },
    },
  );
  writeFileSync(join(STATE_DIR, 'deploy.out.log'), out);
  const mockAt = Object.fromEntries([...out.matchAll(/MOCK (\w+) (0x[0-9a-fA-F]{40})/g)].map((m) => [m[1], m[2]]));
  await installMocks(accounts, mockAt);

  const runData = JSON.parse(readFileSync(join(STATE_DIR, 'broadcast', 'Devnet.s.sol', String(CHAIN_ID), 'run-latest.json'), 'utf8'));
  const receipts = new Map(runData.receipts.map((r) => [r.transactionHash.toLowerCase(), r]));
  const record = JSON.parse(readFileSync(LOCAL_RECORD, 'utf8'));
  const byAddress = new Map(
    [
      [record.uniswap.poolManager, 'deployPoolManager'],
      [record.uniswap.stateView, 'deployStateView'],
      [record.hook, 'deployHook'],
      [record.vault, 'deployVault'],
      [record.devnet.swapRouter, 'deploySwapRouter'],
      [record.devnet.postQuantumCurator, 'deployPostQuantumCurator'],
    ]
      .filter(([a]) => a && !/^0x0{40}$/i.test(a))
      .map(([a, n]) => [a.toLowerCase(), n]),
  );
  const mockAddrs = new Set(Object.values(mockAt).map((a) => a.toLowerCase()));
  const txs = {};
  const blocks = [];
  for (const t of runData.transactions) {
    const r = receipts.get((t.hash ?? '').toLowerCase());
    if (!r) throw new Error(`no receipt for ${t.contractName ?? t.function ?? t.hash}`);
    if (Number(r.status) !== 1) throw new Error(`deploy transaction ${t.hash} failed`);
    const addr = (t.contractAddress ?? '').toLowerCase();
    const isCall = t.transactionType === 'CALL';
    if (!isCall && mockAddrs.has(addr)) continue;
    blocks.push(Number(r.blockNumber));
    const fn = t.function ?? '';
    const n = isCall
      ? fn.startsWith('wire(') ? 'wireHook' : fn.startsWith('initialize(') ? 'initializePool' : null
      : (byAddress.get(addr) ?? (t.transactionType === 'CREATE2' ? 'deployVaultLib' : null)); // the linked library is the other CREATE2
    if (n) txs[n] = t.hash;
  }
  record.txs = { ...record.txs, ...txs };
  record.deployBlock = Math.min(...blocks);
  record.devnet = {
    ...record.devnet,
    rpcUrl: RPC_URL,
    infoUrl: INFO_URL,
    appUrl: APP_URL,
    referenceBbo: { bid: market.bid.toString(), ask: market.ask.toString(), source: market.source },
    mocks: { ...ADDR },
  };
  writeFileSync(LOCAL_RECORD, `${JSON.stringify(record, null, 2)}\n`);
  log.info(`vault ${record.vault}, hook ${record.hook}, CoreAgent ${record.coreAgent}, deploy block ${record.deployBlock}`);
  return record;
}

/**
 * The committed deployment files must never change because of the devnet. The deploy writes only
 * local.json, so this is a tripwire: it compares `git status` of those paths with the state at startup,
 * restores the tracked SDK files if the run changed them, and reports anything else without deleting it
 * (another tool may own it).
 */
function committedStatus() {
  const r = spawnSync('git', ['status', '--porcelain', '--', ...COMMITTED_DEPLOYMENT_FILES], { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}
let committedAtStart = null;
function guardCommittedFiles() {
  const now = committedStatus();
  if (now == null || now === committedAtStart) return;
  log.warn(`committed deployment files changed during this run:\n${now}`);
  const tracked = ['packages/sdk/src/deployments/998.json', 'packages/sdk/src/deployments/999.json'];
  const wasClean = (f) => !(committedAtStart ?? '').includes(f);
  const restore = tracked.filter((f) => now.includes(f) && wasClean(f));
  if (restore.length) {
    spawnSync('git', ['checkout', '--', ...restore], { cwd: ROOT });
    log.warn(`restored ${restore.join(', ')}`);
  }
}

async function startHyperCore() {
  log.info(`starting the HyperCore simulator (mirror of mainnet ${MAINNET_RPC_URL}, info API ${INFO_URL})`);
  startChild('hypercore', process.execPath, [...NODE_FLAGS, join(DEVNET_DIR, 'hypercore.mjs')], { logFile: 'hypercore.out.log' });
  await waitFor('HyperCore simulator', async () => {
    const res = await fetch(INFO_URL.replace(/\/info$/, '/devnet/state'));
    const s = await res.json();
    return s.market?.bid ? s : null;
  }, 30_000);
}

function appEnv(record) {
  return {
    NEXT_DIST_DIR: '.next-devnet',
    NEXT_PUBLIC_LOCAL_DEVNET: '1',
    NEXT_PUBLIC_LOCAL_DEVNET_DEPLOYMENT: JSON.stringify(record),
    NEXT_PUBLIC_RPC_URL_999: RPC_URL,
    NEXT_PUBLIC_HL_INFO_URL_999: INFO_URL,
    NEXT_TELEMETRY_DISABLED: '1',
  };
}

async function startApp(record) {
  log.info(`starting the web app on ${APP_URL} (next dev, NEXT_DIST_DIR=.next-devnet)`);
  startChild('app', 'pnpm', ['exec', 'next', 'dev', '-p', String(APP_PORT)], { cwd: WEB_DIR, env: appEnv(record), logFile: 'app.log' });
  await waitFor('the web app', async () => (await fetch(`${APP_URL}/`)).ok, 240_000, 1_000);
  // Compile the snapshot route too, so the first viewer doesn't wait for it.
  await waitFor('/api/snapshot', async () => (await fetch(`${APP_URL}/api/snapshot?chain=999`)).ok, 120_000, 1_000);
}

function runNodeScript(name, file, extra = []) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...NODE_FLAGS, join(DEVNET_DIR, file), ...extra], { cwd: ROOT, stdio: 'inherit', env: process.env });
    children.push({ name, child });
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

/**
 * --bake: the seeded chain, the simulator state that matches it, and the record, for the hosted devnet
 * image. The simulator is stopped first (it saves its state on every block), so its
 * state never runs ahead of the dumped chain.
 */
async function bake(record) {
  await sleep(6_000); // let the simulator apply the seed's last CoreWriter actions (2-block delay)
  const sim = children.find((c) => c.name === 'hypercore');
  if (sim) {
    sim.child.expectedExit = true;
    const gone = new Promise((r) => sim.child.once('exit', r));
    try {
      process.kill(-sim.child.pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
    await gone;
  }
  mkdirSync(BAKE_DIR, { recursive: true });
  const hex = await rpc('anvil_dumpState');
  const raw = Buffer.from(hex.slice(2), 'hex');
  let json;
  try {
    json = gunzipSync(raw).toString('utf8');
  } catch {
    json = raw.toString('utf8');
  }
  const head = JSON.parse(json).best_block_number;
  writeFileSync(join(BAKE_DIR, 'anvil-state.json'), json);
  copyFileSync(join(STATE_DIR, 'hypercore-state.json'), join(BAKE_DIR, 'hypercore-state.json'));
  writeFileSync(join(BAKE_DIR, 'local.json'), `${JSON.stringify(record, null, 2)}\n`);
  log.info(`baked: chain state at block ${head}, simulator state and record in ${BAKE_DIR}`);
}

function readyToRecord() {
  const line = '='.repeat(78);
  console.log(`\n${line}`);
  console.log('  Ready to record.');
  console.log(`  app        ${APP_URL}   (reload the browser tab now; the chart starts when the page loads)`);
  console.log('  state      CoreAgent active, vault seeded (NAV about 6,000 USDC), no demo swaps, no live order');
  console.log(STEP ? '  next       the walkthrough starts below; press Enter at each beat' : '  next       in a second terminal: pnpm devnet:scenario --step');
  console.log('  next take  Ctrl-C here, then pnpm devnet --fresh again');
  console.log(`  logs       tools/local-devnet/.state/*.log`);
  console.log(`${line}\n`);
  log.file(`ready to record: ${APP_URL}`);
}

// ------------------------------------------------------------------ main

async function main() {
  ensureStateDir();
  writeFileSync(join(STATE_DIR, 'devnet.log'), '');
  writeFileSync(join(STATE_DIR, 'hypercore.log'), '');
  rmSync(join(STATE_DIR, 'hypercore-state.json'), { force: true });
  await preflight();
  if (stopping) return; // preflight failed and said why
  committedAtStart = committedStatus();
  const market = await readMainnetMarket().catch((e) => die(`cannot read the mainnet HyperCore market: ${e.message}`));
  if (stopping) return;
  log.info(`mainnet HYPE/USDC bbo ${market.bid} / ${market.ask}, oracle ${market.oraclePx} (source: ${market.source})`);
  build();
  await startAnvil();
  const accounts = await rpc('eth_accounts');
  const record = await deploy(accounts, market);
  await writeMarket(market);
  writeFileSync(join(STATE_DIR, 'app.env.json'), JSON.stringify(appEnv(record), null, 2));
  guardCommittedFiles();
  await startHyperCore();
  if (!args.has('--no-app')) await startApp(record);

  if (FRESH || BAKE) {
    // A take starts from here: CoreAgent active, vault seeded and recentered, no demo swaps, no order.
    const code = await runNodeScript('seed', 'scenario.mjs', ['--seed-only']);
    if (code !== 0) die(`seeding the vault failed (exit ${code}); see the output above and tools/local-devnet/.state/*.log`);
    if (stopping) return;
    if (BAKE) {
      await bake(record);
      stopAll(0);
      return;
    }
    readyToRecord();
  }
  if (!args.has('--no-scenario') && (!FRESH || STEP)) {
    const code = await runNodeScript('scenario', 'scenario.mjs', STEP ? ['--step'] : []);
    if (code !== 0) log.warn(`scenario exited with ${code}`);
  }
  if (args.has('--capture') && !args.has('--no-app')) {
    const code = await runNodeScript('capture', 'capture.mjs');
    if (code !== 0) log.warn(`capture exited with ${code}`);
  }
  guardCommittedFiles();
  if (args.has('--exit')) {
    log.info('done; stopping');
    stopAll(0);
    return;
  }
  if (FRESH && !STEP) return; // readyToRecord() said everything
  log.info('');
  log.info('Local devnet is running. Nothing here touches a public network except the read-only price mirror.');
  log.info(`  chain     ${RPC_URL} (anvil, chain id ${CHAIN_ID}, 1 s blocks)`);
  log.info(`  HyperCore ${INFO_URL} (simulated; prices mirrored from mainnet)`);
  if (!args.has('--no-app')) log.info(`  app       ${APP_URL}  (shows a "Local devnet" badge)`);
  log.info(`  record    ${LOCAL_RECORD}`);
  log.info('  logs      tools/local-devnet/.state/*.log');
  log.info('Re-run the walkthrough: pnpm devnet:scenario   Screenshots: pnpm devnet:capture   Stop: Ctrl-C');
}

main().catch((e) => die(e instanceof Error ? e.message : String(e)));
