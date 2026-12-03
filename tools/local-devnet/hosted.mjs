// Hosted, read-only devnet (deploy/railway): the image bakes a seeded chain with `devnet.mjs --bake`; this
// starts it and keeps the walkthrough replaying for visitors.
//
//   anvil       127.0.0.1:8545, --load-state of the baked chain (same flags as pnpm devnet)
//   hypercore   hypercore.mjs: price mirror + simulated HyperCore, info API on 127.0.0.1:8547, resumed from
//               the baked simulator state
//   app         next start on 127.0.0.1:$APP_PORT (built with NEXT_PUBLIC_DEVNET_HOSTED=1, RPC /rpc, info /hl/info)
//   gateway     0.0.0.0:$PORT, the only public port: read-only /rpc, /hl/info, the app (lib/gateway.mjs)
//   loop        scenario.mjs --step with no input (runs straight through, skips the seed), against anvil
//               directly; then a pause; then the chain is reverted to the baked post-seed snapshot, the
//               simulator restarted from its baked state, and it runs again. A failed run resets at once.
//
// Any core process exiting ends this process with an error, so the platform restarts the container clean.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ANVIL_ARGS, DEVNET_DIR, INFO_URL, LOCAL_RECORD, ROOT, RPC_URL, STATE_DIR, WEB_DIR, ensureStateDir, makeLogger, rpc, rpcUp, sleep } from './lib/common.mjs';
import { startGateway } from './lib/gateway.mjs';

const BAKE_DIR = process.env.DEVNET_BAKE_DIR ?? join(STATE_DIR, 'baked');
const PORT = Number(process.env.PORT ?? 8080);
const APP_PORT = Number(process.env.APP_PORT ?? 3000);
const FIRST_RUN_DELAY_MS = Number(process.env.LOOP_FIRST_DELAY_MS ?? 45_000);
const HOLD_MS = Number(process.env.LOOP_HOLD_MS ?? 150_000);
const RUN_TIMEOUT_MS = Number(process.env.LOOP_RUN_TIMEOUT_MS ?? 15 * 60_000);
const NODE_FLAGS = ['--experimental-transform-types', '--no-warnings', '--import', join(DEVNET_DIR, 'lib', 'register.mjs')];

ensureStateDir();
const log = makeLogger('hosted', 'hosted.log');
let stopping = false;
const core = new Map();

function start(name, cmd, argv, { cwd = ROOT, env = {}, critical = true, stdio = 'inherit' } = {}) {
  const child = spawn(cmd, argv, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', stdio, stdio], detached: true });
  child.on('exit', (code, signal) => {
    if (stopping || child.expectedExit) return;
    if (critical) {
      log.warn(`${name} exited (${signal ?? code}); stopping so the container restarts clean`);
      shutdown(1);
    }
  });
  if (critical) core.set(name, child);
  return child;
}

function kill(child, sig = 'SIGTERM') {
  try {
    process.kill(-child.pid, sig);
  } catch {
    /* gone */
  }
}

let sim = null;
let scenario = null;

function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  const all = () => [...core.values(), sim, scenario].filter(Boolean);
  for (const c of all()) kill(c);
  setTimeout(() => {
    for (const c of all()) kill(c, 'SIGKILL');
    process.exit(code);
  }, 2_000).unref();
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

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

// ------------------------------------------------------------------ simulator

async function startSim() {
  copyFileSync(join(BAKE_DIR, 'hypercore-state.json'), join(STATE_DIR, 'hypercore-state.json'));
  writeFileSync(join(STATE_DIR, 'hypercore.log'), ''); // one log per run, so the disk doesn't fill
  sim = start('hypercore', process.execPath, [...NODE_FLAGS, join(DEVNET_DIR, 'hypercore.mjs')], { critical: false });
  sim.on('exit', (code, signal) => {
    if (!stopping && !sim?.expectedExit) log.warn(`hypercore exited (${signal ?? code}); the loop restarts it on the next reset`);
  });
  await waitFor('the HyperCore simulator', async () => {
    const s = await (await fetch(INFO_URL.replace(/\/info$/, '/devnet/state'))).json();
    return s.market?.bid ? s : null;
  }, 60_000);
}

async function stopSim() {
  if (!sim || sim.exitCode != null) return;
  sim.expectedExit = true;
  const gone = new Promise((r) => sim.once('exit', r));
  kill(sim);
  await Promise.race([gone, sleep(4_000)]);
  kill(sim, 'SIGKILL');
}

// ------------------------------------------------------------------ chain reset

let snapshotId = null;

/** Wall-clock block times after a load or revert (a revert would otherwise rewind the chain's clock). */
async function syncClock() {
  await rpc('anvil_setTime', [Math.floor(Date.now() / 1000)]);
}

async function reset() {
  log.info('reset: reverting the chain to the baked post-seed snapshot and restarting the simulator');
  await stopSim();
  await rpc('evm_revert', [snapshotId]);
  snapshotId = await rpc('evm_snapshot');
  await syncClock();
  await startSim();
}

// ------------------------------------------------------------------ loop

function runScenario() {
  return new Promise((resolve) => {
    const child = (scenario = spawn(process.execPath, [...NODE_FLAGS, join(DEVNET_DIR, 'scenario.mjs'), '--step'], {
      cwd: ROOT,
      env: { ...process.env, SCENARIO_PAUSE_MS: process.env.SCENARIO_PAUSE_MS ?? '8000' },
      stdio: ['ignore', 'inherit', 'inherit'], // no input: --step announces each beat and runs straight through
      detached: true,
    }));
    const timer = setTimeout(() => {
      log.warn(`scenario still running after ${RUN_TIMEOUT_MS / 60_000} min; stopping it`);
      kill(child, 'SIGKILL');
    }, RUN_TIMEOUT_MS);
    child.on('exit', (code) => {
      clearTimeout(timer);
      scenario = null;
      resolve(code ?? 1);
    });
  });
}

async function loop() {
  await sleep(FIRST_RUN_DELAY_MS);
  for (let n = 1; !stopping; n++) {
    log.info(`walkthrough run ${n}: starting`);
    const code = await runScenario();
    if (stopping) return;
    if (code === 0) {
      log.info(`walkthrough run ${n}: done; holding the final state for ${Math.round(HOLD_MS / 1000)} s`);
      await sleep(HOLD_MS);
    } else {
      log.warn(`walkthrough run ${n} failed (exit ${code}); resetting`);
      await sleep(5_000);
    }
    for (let attempt = 1; !stopping; attempt++) {
      try {
        await reset();
        break;
      } catch (e) {
        log.warn(`reset failed (${e instanceof Error ? e.message : e}); attempt ${attempt}`);
        if (attempt >= 3) {
          shutdown(1);
          return;
        }
        await sleep(3_000);
      }
    }
    await sleep(20_000); // visitors see the seeded state for a moment before the next run
  }
}

// ------------------------------------------------------------------ main

async function main() {
  for (const f of ['anvil-state.json', 'hypercore-state.json', 'local.json']) {
    if (!existsSync(join(BAKE_DIR, f))) throw new Error(`${join(BAKE_DIR, f)} is missing: build the image (pnpm devnet --bake) first`);
  }
  copyFileSync(join(BAKE_DIR, 'local.json'), LOCAL_RECORD);
  const record = JSON.parse(readFileSync(LOCAL_RECORD, 'utf8'));

  log.info(`anvil --load-state (vault ${record.vault})`);
  start('anvil', 'anvil', [...ANVIL_ARGS, '--load-state', join(BAKE_DIR, 'anvil-state.json'), '--silent']);
  await waitFor('anvil', () => rpcUp(), 60_000, 250);
  await syncClock();
  snapshotId = await rpc('evm_snapshot');
  log.info(`chain loaded at block ${Number(await rpc('eth_blockNumber'))}; post-seed snapshot ${snapshotId}`);

  await startSim();
  log.info('simulator up (prices mirrored from HyperEVM mainnet)');

  start('app', 'pnpm', ['exec', 'next', 'start', '-p', String(APP_PORT), '-H', '127.0.0.1'], {
    cwd: WEB_DIR,
    env: { DEVNET_SERVER_RPC_URL: RPC_URL, NEXT_TELEMETRY_DISABLED: '1', PORT: String(APP_PORT) },
  });
  startGateway({ port: PORT, appPort: APP_PORT, rpcUrl: RPC_URL, infoUrl: INFO_URL, log: (m) => log.info(m) });
  await waitFor('the app', async () => (await fetch(`http://127.0.0.1:${APP_PORT}/`)).status < 500, 120_000, 1_000);
  log.info(`hosted devnet ready on :${PORT}; first walkthrough run in ${Math.round(FIRST_RUN_DELAY_MS / 1000)} s`);
  await loop();
}

main().catch((e) => {
  log.warn(e instanceof Error ? e.message : String(e));
  shutdown(1);
});
