// node tools/video/capture.mjs [--only S08[,S09...]|slides|devnet] [--recut] [--reuse-forge]
//
// Captures the silent visual track of the Counterbook demo video, one MP4 per segment
// (tools/video/out/segments/SNN.mp4, 1920x1080, 30 fps, H.264 yuv420p, no audio), plus out/manifest.json and
// out/preview-silent.mp4 (all segments joined). Nothing on screen is staged:
//   - S01-S06, S12 (second half), S13: the real /pitch deck served by the devnet's app;
//   - S07-S11: the real app at http://localhost:3105 on a fresh `pnpm devnet --fresh`, while this script runs
//     the real walkthrough (`scenario.mjs --step`) and presses Enter for each beat;
//   - S12 (first half): the captured stdout of a real `forge test` run in contracts/, replayed in a
//     terminal-styled page with a "recorded output" caption.
// Waits (curator countdown, order fill, sweep, crystallize interval) are sped up with setpts, and the factor is
// burned into the corner while it plays ("6x speed"), so the compression is visible.
//
// Requires a running devnet. The app segments need it fresh: no demo swaps, no curator proposal, no order.
//   --only    capture some segments. The app segments S07-S11 are one continuous run of the walkthrough, so
//             asking for any of them runs the whole devnet session (on a fresh devnet) and rewrites only the
//             ones asked for.
//   --recut   re-cut the segments from the raw recordings in out/raw (no recording; for adjusting cuts).
//   --reuse-forge  reuse out/raw/forge-test.ansi instead of running forge test again.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = fileURLToPath(import.meta.url);
const REPO = join(HERE, '..', '..', '..');
const REGISTER = join(REPO, 'tools', 'local-devnet', 'lib', 'register.mjs');

// The devnet libraries load @counterbook/sdk from its TypeScript source through Node module hooks; run this
// file again with them (the same flags `pnpm devnet:capture` uses).
if (!process.env.CB_VIDEO_CHILD) {
  const r = spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', '--import', pathToFileURL(REGISTER).href, HERE, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, CB_VIDEO_CHILD: '1' },
  });
  process.exit(r.status ?? 1);
}

const C = await import('./lib/common.mjs');
const { Recorder } = await import('./lib/recorder.mjs');
const { cutSegment, joinClips, concatCopy } = await import('./lib/cut.mjs');
const { forgeTermHtml } = await import('./lib/forgeterm.mjs');
const { createRequire } = await import('node:module');
const { chromium } = createRequire(join(C.WEB_DIR, 'package.json'))('@playwright/test');

const DEV = await import('../local-devnet/lib/common.mjs');
const APP_URL = DEV.APP_URL;
const log = (m) => console.log(`[video] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ segments

const SEGMENTS = [
  { id: 'S01', title: 'Title', target: 12, kind: 'slide', slide: 1, onScreen: '/pitch slide 1: the Counterbook title slide.' },
  { id: 'S02', title: 'Problem: LPs lose twice', target: 22, kind: 'slide', slide: 2, onScreen: '/pitch slide 2: "LPs lose twice."' },
  { id: 'S03', title: 'Insight: the order book is chain state', target: 22, kind: 'slide', slide: 3, onScreen: '/pitch slide 3: "On Hyperliquid, the order book is chain state."' },
  {
    id: 'S04',
    title: 'Mechanism: priced from the book, rebalanced on the book',
    target: 28,
    kind: 'slide',
    slide: 4,
    enterFrom: 3,
    onScreen: '/pitch slide 4, entered at the start so the counterweight animation plays (fee = base + gap + spread + skew; pool leg vs book leg), then held.',
  },
  { id: 'S05', title: 'Curation', target: 18, kind: 'slide', slide: 5, onScreen: '/pitch slide 5: the curator steers within fixed bounds and is paid only for beating HODL.' },
  { id: 'S06', title: 'Post-quantum curator', target: 30, kind: 'slide', slide: 6, onScreen: '/pitch slide 6: "One key steers the vault. It can be post-quantum." PostQuantumCurator, keccak-256 only, the verification gas, 0 lines changed in the hook and vault.' },
  { id: 'S07', title: 'Devnet app overview', target: 15, kind: 'devnet', onScreen: '' },
  { id: 'S08', title: 'Swaps priced from the book', target: 28, kind: 'devnet', onScreen: '' },
  { id: 'S09', title: 'Curator: hash-signed change, 50% to 35%', target: 26, kind: 'devnet', onScreen: '' },
  { id: 'S10', title: 'Maker order on the book', target: 32, kind: 'devnet', onScreen: '' },
  { id: 'S11', title: 'Redemption, claim, crystallize', target: 20, kind: 'devnet', onScreen: '' },
  { id: 'S12', title: 'Proof: forge test, then the proof slide', target: 22, kind: 'proof', slide: 7, onScreen: '' },
  { id: 'S13', title: "What's next", target: 16, kind: 'slide', slide: 8, onScreen: "/pitch slide 8: what's next." },
];

// ------------------------------------------------------------------ args

const argv = process.argv.slice(2);
const flag = (f) => argv.includes(f);
const RECUT = flag('--recut');
const REUSE_FORGE = flag('--reuse-forge');
const onlyArg = argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : null;
let wanted = SEGMENTS.map((s) => s.id);
if (onlyArg) {
  wanted = [];
  for (const tok of onlyArg.split(',').map((x) => x.trim()).filter(Boolean)) {
    const t = tok.toUpperCase();
    if (t === 'SLIDES') wanted.push(...SEGMENTS.filter((s) => s.kind === 'slide').map((s) => s.id));
    else if (t === 'DEVNET') wanted.push(...SEGMENTS.filter((s) => s.kind === 'devnet').map((s) => s.id));
    else if (/^S\d{2}-S\d{2}$/.test(t)) {
      const [a, b] = t.split('-').map((x) => Number(x.slice(1)));
      for (let i = a; i <= b; i++) wanted.push(`S${String(i).padStart(2, '0')}`);
    } else if (SEGMENTS.some((s) => s.id === t)) wanted.push(t);
    else {
      console.error(`unknown segment "${tok}" (use S01..S13, a range like S07-S11, slides or devnet)`);
      process.exit(2);
    }
  }
}
const want = new Set(wanted);
const seg = (id) => SEGMENTS.find((s) => s.id === id);

C.ensureDir(C.RAW_DIR);
C.ensureDir(C.SEG_DIR);
const MANIFEST = join(C.OUT_DIR, 'manifest.json');
const manifest = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, 'utf8')) : { segments: [] };
const results = new Map(manifest.segments.map((s) => [s.id, s]));

// ------------------------------------------------------------------ browser helpers

const HIDE_DEV_UI = `nextjs-portal { display: none !important; } html { scrollbar-width: none; } ::-webkit-scrollbar { display: none; }`;

async function newContext(browser, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: C.W, height: C.H }, deviceScaleFactor: 1, colorScheme: 'dark', reducedMotion: 'no-preference', ...opts });
  await ctx.addInitScript((css) => {
    const add = () => {
      const s = document.createElement('style');
      s.textContent = css;
      document.documentElement.appendChild(s);
    };
    if (document.documentElement) add();
    else document.addEventListener('DOMContentLoaded', add);
  }, HIDE_DEV_UI);
  return ctx;
}

async function appUp() {
  try {
    const r = await fetch(APP_URL, { signal: AbortSignal.timeout(20_000) });
    return r.ok;
  } catch {
    return false;
  }
}

/** Waits for the deck to hydrate, fonts to load and the slide controls to fade (they hide after 2.4 s idle). */
async function deckReady(page) {
  await page.waitForFunction(() => document.documentElement.hasAttribute('data-pk-slide'), null, { timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForSelector('main.pk-deck[data-idle]', { state: 'attached', timeout: 15_000 });
  await page.waitForTimeout(900); // the 320 ms fade, plus margin
}

// ------------------------------------------------------------------ slides

async function captureSlide(browser, s) {
  const ctx = await newContext(browser, { colorScheme: 'light' });
  const page = await ctx.newPage();
  const from = s.enterFrom ?? s.slide;
  await page.goto(`${APP_URL}/pitch#${from}`, { waitUntil: 'load' });
  await deckReady(page);
  const raw = join(C.RAW_DIR, `${s.id}.mp4`);
  const rec = await new Recorder(page, raw).start();
  await page.waitForTimeout(400);
  let start = rec.mark('start');
  if (s.enterFrom) {
    start = rec.mark('enter');
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction((n) => document.documentElement.getAttribute('data-pk-slide') === String(n), s.slide);
  }
  await page.waitForTimeout(s.target * 1000 + 300);
  const end = start + s.target;
  const r = await rec.stop();
  await ctx.close();
  const timeline = { raw, start, end, speeds: [] };
  writeFileSync(join(C.RAW_DIR, `${s.id}.json`), JSON.stringify({ ...timeline, recorder: r }, null, 2));
  return timeline;
}

// ------------------------------------------------------------------ proof (forge test + slide 6)

async function captureProof(browser, s) {
  const ansiFile = join(C.RAW_DIR, 'forge-test.ansi');
  if (!(REUSE_FORGE && existsSync(ansiFile))) {
    log('running forge test in contracts/ (its real output is what the terminal page shows)');
    const t = Date.now();
    const r = spawnSync('forge', ['test', '--color', 'always'], { cwd: C.CONTRACTS_DIR, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.error) throw new Error(`forge test could not start: ${r.error.message} (is Foundry on PATH?)`);
    writeFileSync(ansiFile, r.stdout);
    writeFileSync(join(C.RAW_DIR, 'forge-test.meta.json'), JSON.stringify({ exitCode: r.status, seconds: (Date.now() - t) / 1000, ranAt: new Date().toISOString() }, null, 2));
    if (r.status !== 0) throw new Error(`forge test exited ${r.status}; not putting a failing run on screen. Output: ${ansiFile}`);
  }
  const ansi = readFileSync(ansiFile, 'utf8');
  const plain = ansi.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  const summary = plain.split('\n').reverse().find((l) => /tests passed/.test(l))?.trim();
  if (!summary) throw new Error(`no "tests passed" summary in ${ansiFile}`);
  const ranAt = statSync(ansiFile).mtime.toISOString().slice(0, 10);
  const html = forgeTermHtml({ ansi, caption: `recorded output of forge test (run ${ranAt}), replayed` });
  const htmlFile = join(C.RAW_DIR, 'forge-term.html');
  writeFileSync(htmlFile, html);

  // Part A: the terminal page scrolls through the output and ends on the summary line.
  const TERM_S = 12;
  const ctx = await newContext(browser);
  const page = await ctx.newPage();
  await page.goto(pathToFileURL(htmlFile).href, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  const rawA = join(C.RAW_DIR, `${s.id}a.mp4`);
  const rec = await new Recorder(page, rawA).start();
  await page.waitForTimeout(300);
  const startA = rec.mark('start');
  await page.waitForTimeout(1200);
  // An eased scroll from the top to the bottom over 8.8 s, then the summary holds.
  await page.evaluate(
    (ms) =>
      new Promise((resolve) => {
        const el = document.getElementById('scroll');
        const max = el.scrollHeight - el.clientHeight;
        const t0 = performance.now();
        const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
        const step = (now) => {
          const x = Math.min(1, (now - t0) / ms);
          el.scrollTop = max * ease(x);
          if (x < 1) requestAnimationFrame(step);
          else resolve();
        };
        requestAnimationFrame(step);
      }),
    8800,
  );
  while (rec.t() < startA + TERM_S + 0.2) await page.waitForTimeout(50);
  const rA = await rec.stop();
  await ctx.close();

  // Part B: the proof slide.
  const SLIDE_S = s.target - TERM_S;
  const ctxB = await newContext(browser, { colorScheme: 'light' });
  const pageB = await ctxB.newPage();
  await pageB.goto(`${APP_URL}/pitch#${s.slide}`, { waitUntil: 'load' });
  await deckReady(pageB);
  const rawB = join(C.RAW_DIR, `${s.id}b.mp4`);
  const recB = await new Recorder(pageB, rawB).start();
  await pageB.waitForTimeout(400);
  const startB = recB.mark('start');
  await pageB.waitForTimeout(SLIDE_S * 1000 + 300);
  const rB = await recB.stop();
  await ctxB.close();
  const timeline = { parts: [{ raw: rawA, start: startA, end: startA + TERM_S, speeds: [] }, { raw: rawB, start: startB, end: startB + SLIDE_S, speeds: [] }], summary };
  writeFileSync(join(C.RAW_DIR, `${s.id}.json`), JSON.stringify({ ...timeline, recorders: [rA, rB] }, null, 2));
  return timeline;
}

// ------------------------------------------------------------------ devnet: freshness

async function devnetModules() {
  const sdk = await import('@counterbook/sdk');
  const chain = await import('../local-devnet/lib/chain.mjs');
  return { sdk, chain };
}

/** The app segments tell the walkthrough's story from its start, so they need a devnet nobody has used yet. */
async function verifyFresh() {
  const problems = [];
  if (!(await DEV.rpcUp())) {
    throw new Error(`no devnet RPC at ${DEV.RPC_URL}. Start one with \`pnpm devnet --fresh\` and wait for "Ready to record".`);
  }
  if (!(await appUp())) throw new Error(`the app is not answering at ${APP_URL}. Is \`pnpm devnet --fresh\` still running?`);
  const record = DEV.applySdkDevnetEnv();
  const { sdk, chain } = await devnetModules();
  const pc = chain.publicClient;
  const vault = { address: record.vault, abi: sdk.counterbookVaultAbi };
  const hook = { address: record.hook, abi: sdk.counterbookHookAbi };
  const [params, pending, live, supply, swaps] = await Promise.all([
    pc.readContract({ ...vault, functionName: 'params' }),
    pc.readContract({ ...vault, functionName: 'pendingParams' }),
    pc.readContract({ ...hook, functionName: 'liveOrder' }),
    pc.readContract({ address: record.vault, abi: (await import('viem')).erc20Abi, functionName: 'totalSupply' }),
    pc.getContractEvents({ address: record.uniswap.poolManager, abi: chain.poolManagerEventsAbi, eventName: 'Swap', fromBlock: BigInt(record.deployBlock) }),
  ]);
  const st = await (await fetch(DEV.INFO_URL.replace(/\/info$/, '/devnet/state'))).json();
  if (supply === 0n) problems.push('the vault is not seeded (pnpm devnet --fresh seeds it)');
  if (params.targetWeight !== 500_000) problems.push(`target weight is ${params.targetWeight / 1e4}%, not 50% (the walkthrough already ran)`);
  if (pending[2]) problems.push('a curator change is pending');
  if (live.cloid !== 0n) problems.push('the hook has a live order');
  if (st.orders?.length) problems.push(`the HyperCore simulator has seen ${st.orders.length} order(s)`);
  // The seed realigns the empty and then the seeded pool; on a moving book each realignment can take two
  // passes (a buy, then a sell back), so up to four seed swaps. The walkthrough's own state (target weight,
  // proposal, orders) is checked above.
  if (swaps.length > 4) problems.push(`${swaps.length} pool swaps since deployment (the seed makes at most 4): demo swaps already ran`);
  if (problems.length) {
    throw new Error(
      `this devnet is not fresh:\n  - ${problems.join('\n  - ')}\nStop the devnet (Ctrl-C in its terminal), run \`pnpm devnet --fresh\`, wait for "Ready to record", then run this again.`,
    );
  }
  log(`devnet is fresh: seeded, target 50%, no proposal, no order, ${swaps.length} seed swap(s)`);
  return record;
}

// ------------------------------------------------------------------ devnet: the walkthrough driver

/** Runs `scenario.mjs --step` and presses Enter for each beat, the way the narrator would in terminal B. */
class Scenario {
  constructor() {
    this.buf = '';
    this.beats = [];
    this.logFile = join(C.RAW_DIR, 'scenario.log');
    writeFileSync(this.logFile, '');
    this.p = spawn(process.execPath, ['--experimental-transform-types', '--no-warnings', '--import', REGISTER, join(REPO, 'tools', 'local-devnet', 'scenario.mjs'), '--step'], {
      cwd: REPO,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, CB_VIDEO_CHILD: '' },
    });
    const onData = (d) => {
      const s = String(d);
      this.buf += s;
      writeFileSync(this.logFile, s, { flag: 'a' });
    };
    this.p.stdout.on('data', onData);
    this.p.stderr.on('data', onData);
    this.exited = new Promise((resolve) => this.p.on('close', (code) => resolve(code)));
    this.code = null;
    this.exited.then((c) => (this.code = c));
    this.consumed = 0; // buffer offset up to the last Enter
  }

  /** The beat waiting for Enter, if the scenario is at a prompt. */
  prompt() {
    const tail = this.buf.slice(this.consumed);
    if (!/Press Enter to run it\.\s*$/.test(tail)) return null;
    const m = [...tail.matchAll(/>> Beat (\d+)\/(\d+): (.+)/g)].pop();
    return m ? { n: Number(m[1]), total: Number(m[2]), title: m[3].trim() } : null;
  }

  async waitPrompt(timeoutMs = 240_000) {
    const t = Date.now();
    for (;;) {
      const p = this.prompt();
      if (p) return p;
      if (this.code !== null) throw new Error(`the walkthrough exited (code ${this.code}) before the next beat; see ${this.logFile}`);
      if (Date.now() - t > timeoutMs) throw new Error(`no beat prompt after ${timeoutMs / 1000} s; see ${this.logFile}`);
      await sleep(100);
    }
  }

  /** Presses Enter at the next prompt; returns the beat it started. */
  async advance(expect) {
    const p = await this.waitPrompt();
    if (expect && !expect.test(p.title)) throw new Error(`expected a beat matching ${expect}, the walkthrough is at "${p.title}"`);
    this.consumed = this.buf.length;
    this.p.stdin.write('\n');
    this.beats.push({ ...p, at: Date.now() });
    log(`beat ${p.n}/${p.total}: ${p.title}`);
    return p;
  }

  /** Waits for output (since the last Enter) matching re; returns the match. */
  async waitFor(re, timeoutMs = 240_000) {
    const t = Date.now();
    for (;;) {
      const m = re.exec(this.buf.slice(this.consumed));
      if (m) return m;
      if (this.code !== null) throw new Error(`the walkthrough exited (code ${this.code}) while waiting for ${re}; see ${this.logFile}`);
      if (Date.now() - t > timeoutMs) throw new Error(`timed out waiting for ${re}; see ${this.logFile}`);
      await sleep(100);
    }
  }

  since() {
    return this.buf.slice(this.consumed);
  }

  kill() {
    if (this.code === null) this.p.kill('SIGINT');
  }
}

// ------------------------------------------------------------------ devnet: camera (CSS transforms only)

/**
 * Camera moves are CSS transforms on the page, nothing else changes. zoomMain scales the panes grid
 * (main#terminal) about a point and clips it to its own box, so the striped "Local devnet. Not a live
 * deployment." banner, the header badge and the market strip stay in frame. zoomTop scales the whole page
 * anchored at the top-left, which keeps the banner in frame too.
 */
const camera = {
  async reset(page, ms = 1300) {
    await page.evaluate((ms) => {
      const ease = `transform ${ms}ms cubic-bezier(0.65, 0, 0.35, 1)`;
      const root = document.querySelector('.terminal-root');
      root.style.transition = ease;
      root.style.transform = '';
      const main = document.querySelector('main#terminal');
      for (const c of main.children) {
        c.style.transition = ease;
        c.style.transform = '';
      }
    }, ms);
  },
  async zoomTop(page, s, ms = 1300) {
    await page.evaluate(
      ({ s, ms }) => {
        const root = document.querySelector('.terminal-root');
        root.style.transformOrigin = '0 0';
        root.style.transition = `transform ${ms}ms cubic-bezier(0.65, 0, 0.35, 1)`;
        root.style.transform = `scale(${s})`;
      },
      { s, ms },
    );
  },
  /** Centres `sel` (inside main#terminal) at scale s, clamped so the grid always fills its box. */
  async zoomMain(page, sel, s, ms = 1300, { ax = 0.5, ay = 0.5 } = {}) {
    await page.evaluate(
      ({ sel, s, ms, ax, ay }) => {
        const main = document.querySelector('main#terminal');
        main.style.overflow = 'hidden';
        const target = document.querySelector(sel);
        if (!target) throw new Error(`camera: no element ${sel}`);
        // Measure without the current transforms.
        const kids = [...main.children];
        const saved = kids.map((c) => c.style.transform);
        kids.forEach((c) => {
          c.style.transition = 'none';
          c.style.transform = '';
        });
        const m = main.getBoundingClientRect();
        const r = target.getBoundingClientRect();
        const offs = kids.map((c) => {
          const b = c.getBoundingClientRect();
          return [b.left - m.left, b.top - m.top];
        });
        kids.forEach((c, i) => (c.style.transform = saved[i]));
        void main.offsetWidth;
        const cx = r.left - m.left + r.width * ax;
        const cy = r.top - m.top + r.height * ay;
        const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
        const tx = clamp(m.width / 2 - s * cx, m.width - s * m.width, 0);
        const ty = clamp(m.height / 2 - s * cy, m.height - s * m.height, 0);
        kids.forEach((c, i) => {
          c.style.transformOrigin = `${-offs[i][0]}px ${-offs[i][1]}px`;
          c.style.transition = `transform ${ms}ms cubic-bezier(0.65, 0, 0.35, 1)`;
          c.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
        });
      },
      { sel, s, ms, ax, ay },
    );
  },
  /** Smoothly scrolls a pane's own scroll area (to 'bottom', 'top' or a pixel offset). */
  async scrollPane(page, sel, to) {
    await page.evaluate(
      ({ sel, to }) => {
        const el = document.querySelector(sel);
        if (!el) return;
        const top = to === 'bottom' ? el.scrollHeight : to === 'top' ? 0 : to;
        el.scrollTo({ top, behavior: 'smooth' });
      },
      { sel, to },
    );
  },
};

const PANE = {
  fee: '.ga-fee',
  ladder: '.ga-ladder',
  ticket: '.ga-ticket',
  inventory: '.ga-inventory',
  lower: '.ga-lower',
  chart: '.ga-chart',
};

/** EIP-1193 provider backed by anvil for one dev account (same as tools/local-devnet/capture.mjs). */
function walletScript({ address, rpcUrl }) {
  let id = 0;
  const call = async (method, params) => {
    const res = await fetch(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
    const body = await res.json();
    if (body.error) {
      const err = new Error(body.error.message);
      err.code = body.error.code;
      throw err;
    }
    return body.result;
  };
  const listeners = {};
  const provider = {
    isDevnetTestWallet: true,
    async request({ method, params = [] }) {
      switch (method) {
        case 'eth_requestAccounts':
        case 'eth_accounts':
          return [address];
        case 'eth_chainId':
          return '0x3e7';
        case 'net_version':
          return '999';
        case 'wallet_switchEthereumChain':
        case 'wallet_addEthereumChain':
          return null;
        case 'wallet_requestPermissions':
        case 'wallet_getPermissions':
          return [{ parentCapability: 'eth_accounts' }];
        case 'eth_sendTransaction':
          throw Object.assign(new Error('the video capture wallet does not send transactions'), { code: 4001 });
        default:
          return call(method, params);
      }
    },
    on(ev, fn) {
      (listeners[ev] ??= []).push(fn);
    },
    removeListener(ev, fn) {
      listeners[ev] = (listeners[ev] ?? []).filter((x) => x !== fn);
    },
  };
  window.ethereum = provider;
  const info = {
    uuid: '7f1d1c2e-0000-4000-8000-00000000d3e2',
    name: 'Devnet test wallet',
    icon: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMiAzMiI+PHJlY3Qgd2lkdGg9IjMyIiBoZWlnaHQ9IjMyIiBmaWxsPSIjZGNiNjZiIi8+PC9zdmc+',
    rdns: 'xyz.counterbook.devnet-test-wallet',
  };
  const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) }));
  window.addEventListener('eip6963:requestProvider', announce);
  announce();
}

// ------------------------------------------------------------------ devnet: the session

async function captureDevnet(browser) {
  await verifyFresh();
  const accounts = await DEV.rpc('eth_accounts');
  const alice = accounts[DEV.ROLE.alice];

  const scenario = new Scenario();
  const ctx = await newContext(browser);
  // A read-only wallet for alice (the walkthrough's depositor), so "Your position" shows her real shares and claim.
  await ctx.addInitScript(walletScript, { address: alice, rpcUrl: DEV.RPC_URL });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => log(`page error: ${e.message}`));
  let rec = null;
  const segs = {};
  const speeds = [];
  const facts = {};
  try {
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await page.getByText(/hook\.quoteFee at block/).first().waitFor({ state: 'attached', timeout: 120_000 });
    await page.getByText(/vault\.nav\(\) at block/).first().waitFor({ state: 'attached', timeout: 60_000 });
    const connect = page.getByRole('button', { name: /^Connect/ }).first();
    if (await connect.isVisible().catch(() => false)) {
      await connect.click();
      await page.getByRole('button', { name: /Devnet test wallet/ }).click();
    }
    await page.getByRole('region', { name: 'Your position' }).getByText(/Wallet on this network/).waitFor({ timeout: 30_000 });
    const details = page.getByRole('region', { name: 'Details' });
    const ticket = page.getByRole('region', { name: 'Your position' });
    // Tabs are switched with a DOM click, so the pointer never moves and no hover style shows.
    const tab = (where, name) => where.getByRole('tab', { name, exact: true }).evaluate((el) => el.click());
    await page.mouse.move(1000, 112); // park the (invisible) pointer on an empty part of the market strip
    await scenario.waitPrompt();
    // The chart plots from page load; give it some history (the recording guide waits about 30 s).
    log('warming up the chart (30 s)');
    await page.waitForTimeout(30_000);

    rec = await new Recorder(page, join(C.RAW_DIR, 'devnet-session.mp4')).start();
    await page.waitForTimeout(500);
    const until = async (t0, s) => {
      while (rec.t() < t0 + s) await page.waitForTimeout(40);
    };
    const speed = (t0, t1, targetOut, what) => {
      const real = t1 - t0;
      if (real <= targetOut * 1.25) return null;
      const factor = Math.min(16, Math.max(2, Math.round(real / targetOut)));
      const s = { t0, t1, factor, realSeconds: +real.toFixed(1), what };
      speeds.push(s);
      return s;
    };

    // ---------------- S07 overview: the whole terminal, then the market strip and the book ladder
    let t0 = rec.mark('S07');
    await until(t0, 3.5);
    await camera.zoomTop(page, 1.5);
    await until(t0, 8.4);
    await camera.reset(page, 900);
    await page.waitForTimeout(200);
    await camera.zoomMain(page, PANE.ladder, 1.55, 1300, { ay: 0.42 });
    await until(t0, 13.4);
    await camera.reset(page);
    await until(t0, 15);
    segs.S07 = { start: t0, end: rec.mark('S07-end') };
    facts.S07 = 'Full terminal with the striped "Local devnet. Not a live deployment." banner and the LOCAL DEVNET badge; zoom (CSS transform, banner kept in frame) on the market strip (bid, ask, perp oracle, spot, mirrored from mainnet every second), then on the Book @107 ladder (simulated HyperCore: the mainnet book plus simulated orders) with the v4 pool price marker.';

    // ---------------- S08 swaps
    t0 = rec.mark('S08');
    await tab(details, 'Activity');
    await scenario.advance(/sells 4 HYPE/);
    const sell = await scenario.waitFor(/check: SwapPriced\.fee ([\d.]+ bp) == PoolManager Swap\.fee ([\d.]+ bp): (\w+)/);
    facts.sell = sell[0];
    await page.waitForTimeout(1200);
    await camera.zoomMain(page, PANE.fee, 1.7);
    await page.waitForTimeout(3300);
    await camera.scrollPane(page, `${PANE.fee} .pane-scroll`, 'bottom');
    await page.waitForTimeout(3000);
    await camera.scrollPane(page, `${PANE.fee} .pane-scroll`, 'top');
    await page.waitForTimeout(900);
    await scenario.advance(/buys HYPE with 600 USDC/);
    const buy = await scenario.waitFor(/check: SwapPriced\.fee ([\d.]+ bp) == PoolManager Swap\.fee ([\d.]+ bp): (\w+)/);
    facts.buy = buy[0];
    await page.waitForTimeout(3600);
    await camera.reset(page);
    await page.waitForTimeout(1300);
    await scenario.advance(/Arbitrage back/);
    await scenario.waitPrompt(); // the arbitrage swap landed and the state printed
    await page.waitForTimeout(1500);
    await camera.zoomMain(page, PANE.lower, 1.45, 1300, { ax: 0.3, ay: 0.2 });
    await until(t0, 25.6);
    await camera.reset(page);
    await until(t0, 27.2);
    segs.S08 = { start: t0, end: rec.mark('S08-end') };
    facts.S08 = `scenario.mjs --step beats 1-3, run live: the trader sells 4 HYPE (after a realigning arbitrage swap if the book moved), buys with 600 USDC, then an arbitrage swap pulls the pool back to the book. Pool swap fee pane zoomed: the term breakdown (base, gap, spread, inventory), the regime, and the footer "Recomputed with computeFee ... matches the hook"; Activity feed updating. Terminal check lines: "${facts.sell}" / "${facts.buy}".`;

    // ---------------- S09 curator
    t0 = rec.mark('S09');
    await tab(details, 'Curator');
    await camera.zoomMain(page, PANE.lower, 1.5, 1300, { ax: 0.32, ay: 0.3 });
    await scenario.advance(/Curator proposes/);
    const pend = await scenario.waitFor(/pendingParams\(\): exists=true, activatesAt=(\d+)/);
    facts.activatesAt = Number(pend[1]);
    await page.waitForTimeout(1500);
    await until(t0, 6);
    const cdStart = rec.t();
    await scenario.waitPrompt(); // the countdown runs inside the walkthrough until the delay has passed
    const cdEnd = rec.t() + 0.3;
    await page.waitForTimeout(300);
    const cdSpeed = speed(cdStart, cdEnd, 8.5, 'curator delay countdown');
    await scenario.advance(/Activate/);
    await scenario.waitFor(/tx activateParams/);
    await page.waitForTimeout(1200);
    await camera.scrollPane(page, `${PANE.inventory} .pane-scroll`, 'bottom');
    await camera.zoomMain(page, PANE.inventory, 1.6, 1300, { ay: 0.85 });
    await page.waitForTimeout(4300);
    await camera.zoomMain(page, PANE.fee, 1.6, 1300, { ay: 0.45 });
    await page.waitForTimeout(3600);
    await camera.reset(page);
    await page.waitForTimeout(1400);
    segs.S09 = { start: t0, end: rec.mark('S09-end') };
    const skewLine = /the vault is now ([-\d.]+%) long HYPE against the new 35% target/.exec(scenario.since());
    facts.S09 = `Beat 4: the curator's change (target HYPE weight 50% -> 35%) is signed with a hash-based one-time key and sent through PostQuantumCurator.execute, which verifies it on-chain and calls proposeParams (the terminal shows the replay reverting with LeafAlreadyUsed and a direct proposeParams reverting with NotCurator); Details > Curator shows the "Curator key: Hash-based, post-quantum" card (one-time keys used) and "Parameter change pending" with the block countdown (activates at block ${facts.activatesAt}); the ${C.fmtTime(cdEnd - cdStart)} real wait is shown at ${cdSpeed ? `${cdSpeed.factor}x speed with an "${cdSpeed.factor}x speed" caption` : 'normal speed'}. Beat 5: activateParams; Inventory skew beam against the new 35% target${skewLine ? ` (the vault is ${skewLine[1]} long HYPE)` : ''}, then the fee pane: sells pay the skew term, buys get a discount.`;

    // ---------------- S10 maker order
    t0 = rec.mark('S10');
    await tab(details, 'Book leg orders');
    await camera.scrollPane(page, `${PANE.inventory} .pane-scroll`, 'top');
    await scenario.advance(/poke\(\) places/);
    const pokeAt = rec.t();
    await scenario.waitFor(/tx poke/);
    await page.waitForTimeout(1500);
    await camera.zoomMain(page, PANE.ladder, 1.6, 1300, { ay: 0.45 });
    // Wait until HyperCore has processed the order: resting (openOrders line), or every attempt rejected.
    await scenario.waitFor(/HyperCore openOrders for the CoreAgent|HyperCore rejected every attempt|no order placed/);
    const restAt = rec.t();
    const rejections = (scenario.since().match(/HyperCore rejected it silently/g) ?? []).length;
    facts.rejections = rejections;
    const rejSpeed = restAt - pokeAt > 10 ? speed(pokeAt + 4, restAt, 3, 'silent ALO rejection(s), cooldown and re-poke') : null;
    await page.waitForTimeout(3800);
    await camera.zoomMain(page, PANE.lower, 1.5, 1300, { ax: 0.4, ay: 0.25 });
    await page.waitForTimeout(4200);
    const next = await scenario.waitPrompt();
    let fillOutcome = 'none';
    let waitSpeed = null;
    if (/Wait for the fill/.test(next.title)) {
      await scenario.advance(/Wait for the fill/);
      const wStart = rec.t() + 0.8;
      await camera.zoomMain(page, PANE.lower, 1.5, 1300, { ax: 0.4, ay: 0.55 });
      const after = await scenario.waitPrompt();
      const wEnd = rec.t() + 0.2;
      waitSpeed = speed(wStart, wEnd, 5, 'waiting for the fill (or the TTL cancel)');
      const filled = /FILLED on HyperCore: (.+)/.exec(scenario.since());
      fillOutcome = filled ? `filled: ${filled[1].trim().replace(/maker fee ([\d.]+ \w+) \([\d.]+%\)/, 'fee $1')}` : /not filled within/.test(scenario.since()) ? 'not filled within its TTL; the hook cancelled it (CoreWriter action 11)' : 'unknown';
      await page.waitForTimeout(2500);
      if (/Next poke/.test(after.title)) {
        await scenario.advance(/Next poke/);
        await scenario.waitFor(/tx poke \(after the cooldown\)/);
        await page.waitForTimeout(1500);
        await camera.scrollPane(page, `${PANE.inventory} .pane-scroll`, 'bottom');
        await camera.zoomMain(page, PANE.inventory, 1.6, 1300, { ay: 0.85 });
        await page.waitForTimeout(4300);
      }
    }
    await camera.reset(page);
    await page.waitForTimeout(1800);
    segs.S10 = { start: t0, end: rec.mark('S10-end') };
    const sec5 = scenario.buf.slice(scenario.buf.lastIndexOf('5. poke()'));
    const orders = [...sec5.matchAll(/MakerOrderPlaced (sell|buy) ([\d.]+) HYPE @ ([\d.]+) (ALO|IOC)/g)].map(
      (m) => `${m[1]} ${m[2]} HYPE @ ${m[3]} ${m[4] === 'ALO' ? 'ALO (post-only, rests on the book)' : 'IOC (skew past the hard band: takes liquidity at once)'}`,
    );
    facts.S10 = `Beat 6: poke() sends the hook's rebalancing order through CoreWriter${orders[0] ? `: ${orders[0]}` : ''}; Book @107 ladder and Details > Book leg orders (joined to MakerOrderPlaced by cloid).${rejections ? ` HyperCore rejected ${rejections} attempt(s) silently (an ALO that would have crossed); the walkthrough re-poked after the cooldown${rejSpeed ? `, shown at ${rejSpeed.factor}x speed` : ''}.` : ''} Outcome: ${fillOutcome}${waitSpeed ? ` (the wait shown at ${waitSpeed.factor}x speed with a caption)` : ''}; Fills (simulated) table.${orders[1] ? ` Next poke: the hook infers the fill from balances (MakerOrderCancelled reason 3) and places ${orders[1]}; Inventory skew beam.` : ' Then the Inventory skew beam.'}`;
    facts.fill = fillOutcome;

    // ---------------- S11 redemption
    t0 = rec.mark('S11');
    await camera.scrollPane(page, `${PANE.inventory} .pane-scroll`, 'top');
    await tab(details, 'Activity');
    await tab(ticket, 'Claim');
    await scenario.advance(/redeems 40%/);
    const claimLine = await scenario.waitFor(/claimOf\(alice\) = (.+), ready=(\w+)/);
    facts.claim = claimLine[0];
    await page.waitForTimeout(1200);
    await camera.zoomMain(page, PANE.ticket, 1.55, 1300, { ay: 0.3 });
    await page.waitForTimeout(3000);
    await scenario.advance(/Sweep/);
    const swStart = rec.t() + 1;
    await scenario.waitPrompt();
    const swEnd = rec.t() + 0.2;
    const swSpeed = speed(swStart, swEnd, 3, 'sweep cooldown and the HyperCore -> HyperEVM transfer');
    await page.waitForTimeout(2000);
    await scenario.advance(/claims/);
    await scenario.waitFor(/tx alice claims/);
    await page.waitForTimeout(2200);
    await camera.zoomMain(page, PANE.lower, 1.45, 1300, { ax: 0.3, ay: 0.2 });
    await scenario.advance(/Crystallize/);
    const crStart = rec.t() + 1;
    await scenario.waitFor(/tx crystallize/);
    const crEnd = rec.t() + 0.2;
    const crSpeed = speed(crStart, crEnd, 3, 'crystallize interval');
    await page.waitForTimeout(3200);
    await camera.reset(page);
    await page.waitForTimeout(1500);
    segs.S11 = { start: t0, end: rec.mark('S11-end') };
    const cryst = /Crystallized feeShares .+/.exec(scenario.since());
    facts.S11 = `Beats 9-12: alice (the walkthrough's depositor; the page's read-only wallet is her address) redeems 40% of her shares: pool leg and idle paid now, the book-leg share becomes a claim (${facts.claim}). "Your position" > Claim shows the claim waiting, then ready after sweep() brings the funds back from HyperCore (CoreWriter action 13)${swSpeed ? `, wait shown at ${swSpeed.factor}x` : ''}; alice claims; crystallize()${crSpeed ? ` after the crystallize interval (shown at ${crSpeed.factor}x)` : ''}${cryst ? ` (${cryst[0].trim()})` : ''}. Activity pane: Redeemed, Swept, Claimed, Crystallized.`;
    void cdSpeed;

    await scenario.waitFor(/Walkthrough complete/, 60_000).catch(() => log('the walkthrough did not print "Walkthrough complete" within 60 s'));
    const r = await rec.stop();
    rec = null;
    const timeline = { raw: r.file, segs, speeds, facts, recorder: { seconds: r.seconds, framesWritten: r.framesWritten, framesReceived: r.framesReceived }, marks: r.marks, beats: scenario.beats };
    writeFileSync(join(C.RAW_DIR, 'devnet-session.json'), JSON.stringify(timeline, null, 2));
    return timeline;
  } finally {
    if (rec) await rec.stop().catch(() => {});
    scenario.kill();
    await ctx.close().catch(() => {});
  }
}

// ------------------------------------------------------------------ cutting and the manifest

async function finish(id, timeline) {
  const s = seg(id);
  const out = join(C.SEG_DIR, `${id}.mp4`);
  let parts;
  if (s.kind === 'proof') {
    const a = join(C.RAW_DIR, `${id}-a.mp4`);
    const b = join(C.RAW_DIR, `${id}-b.mp4`);
    await cutSegment(timeline.parts[0].raw, a, timeline.parts[0]);
    await cutSegment(timeline.parts[1].raw, b, timeline.parts[1]);
    await joinClips([a, b], out);
    rmSync(a, { force: true });
    rmSync(b, { force: true });
    parts = [{ what: 'forge test terminal', seconds: timeline.parts[0].end - timeline.parts[0].start }, { what: '/pitch slide 6', seconds: timeline.parts[1].end - timeline.parts[1].start }];
    s.onScreen = `First ${Math.round(timeline.parts[0].end - timeline.parts[0].start)} s: a terminal-styled page replaying the captured stdout of a real \`forge test --color always\` run in contracts/ (verbatim), scrolling to its summary line "${timeline.summary}", with the caption "recorded output of forge test". Then /pitch slide 6 (the proof slide).`;
  } else if (s.kind === 'devnet') {
    const sg = timeline.segs[id];
    parts = await cutSegment(timeline.raw, out, { start: sg.start, end: sg.end, speeds: timeline.speeds });
    s.onScreen = timeline.facts[id];
  } else {
    parts = await cutSegment(timeline.raw, out, timeline);
  }
  const p = await C.probe(out);
  const v = p.streams.find((x) => x.codec_type === 'video');
  const entry = {
    id,
    title: s.title,
    file: `segments/${id}.mp4`,
    duration: +Number(p.format.duration).toFixed(2),
    target: s.target,
    onScreen: s.onScreen,
    parts,
    video: { codec: v?.codec_name, profile: v?.profile, width: v?.width, height: v?.height, pix_fmt: v?.pix_fmt, fps: v?.r_frame_rate, audioStreams: p.streams.filter((x) => x.codec_type === 'audio').length },
    capturedAt: new Date().toISOString(),
  };
  results.set(id, entry);
  log(`${id} ${entry.duration.toFixed(1)} s  ${s.title}`);
}

async function writeManifestAndPreview() {
  const segments = SEGMENTS.map((s) => results.get(s.id)).filter(Boolean);
  const total = segments.reduce((a, s) => a + s.duration, 0);
  const missing = SEGMENTS.filter((s) => !results.has(s.id) || !existsSync(join(C.SEG_DIR, `${s.id}.mp4`))).map((s) => s.id);
  const m = {
    generatedAt: new Date().toISOString(),
    note: 'Silent visual track. Narration is recorded by the presenter (tools/video/voice/SNN.*) and added by assemble.mjs; no synthetic voice.',
    format: { width: C.W, height: C.H, fps: C.FPS, codec: 'h264', pix_fmt: 'yuv420p', audio: 'none' },
    totalSeconds: +total.toFixed(2),
    total: C.fmtTime(total),
    missing,
    preview: missing.length ? null : 'preview-silent.mp4',
    segments,
  };
  if (!missing.length) {
    const files = SEGMENTS.map((s) => join(C.SEG_DIR, `${s.id}.mp4`));
    await concatCopy(files, join(C.OUT_DIR, 'preview-silent.mp4'), join(C.RAW_DIR, 'preview-list.txt'));
    const d = await C.duration(join(C.OUT_DIR, 'preview-silent.mp4'));
    m.previewSeconds = +d.toFixed(2);
  }
  writeFileSync(MANIFEST, JSON.stringify(m, null, 2));
  console.log('\n  id   duration  target  title');
  for (const s of segments) console.log(`  ${s.id}  ${s.duration.toFixed(1).padStart(7)} s  ${String(s.target).padStart(4)} s  ${s.title}`);
  console.log(`  total ${C.fmtTime(total)}${missing.length ? `   (missing: ${missing.join(', ')})` : ''}`);
  if (!missing.length) log(`preview: ${join(C.OUT_DIR, 'preview-silent.mp4')}`);
  log(`manifest: ${MANIFEST}`);
}

// ------------------------------------------------------------------ main

const loadTimeline = (name) => {
  const f = join(C.RAW_DIR, `${name}.json`);
  if (!existsSync(f)) throw new Error(`--recut: ${f} not found (capture first)`);
  return JSON.parse(readFileSync(f, 'utf8'));
};

const devnetWanted = SEGMENTS.filter((s) => s.kind === 'devnet' && want.has(s.id)).map((s) => s.id);
const others = SEGMENTS.filter((s) => s.kind !== 'devnet' && want.has(s.id));

if (RECUT) {
  for (const s of others) await finish(s.id, loadTimeline(s.id));
  if (devnetWanted.length) {
    const tl = loadTimeline('devnet-session');
    for (const id of devnetWanted) await finish(id, tl);
  }
  await writeManifestAndPreview();
  process.exit(0);
}

if (!(await appUp())) {
  console.error(`[video] the app is not answering at ${APP_URL}. Start the devnet with \`pnpm devnet --fresh\` and wait for "Ready to record".`);
  process.exit(1);
}
// Check freshness before spending time on the slides.
if (devnetWanted.length) {
  try {
    await verifyFresh();
  } catch (e) {
    console.error(`[video] ${e.message}`);
    process.exit(1);
  }
}

const browser = await chromium.launch();
let failed = null;
try {
  if (devnetWanted.length) {
    log(`devnet session for ${devnetWanted.join(', ')} (one continuous walkthrough, about 4-5 minutes)`);
    const tl = await captureDevnet(browser);
    for (const id of devnetWanted) await finish(id, tl);
  }
  for (const s of others) {
    log(`capturing ${s.id} (${s.title})`);
    const tl = s.kind === 'proof' ? await captureProof(browser, s) : await captureSlide(browser, s);
    await finish(s.id, tl);
  }
} catch (e) {
  failed = e;
} finally {
  await browser.close();
}
await writeManifestAndPreview();
if (failed) {
  console.error(`\n[video] capture failed: ${failed.message}`);
  process.exit(1);
}
