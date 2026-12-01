// pnpm devnet:capture: Playwright screenshots of every terminal panel in the deployed state, at 1440 and
// 390 px, against a running local devnet (pnpm devnet). It also drives the deposit, redeem and claim forms
// through an injected EIP-1193 wallet that forwards to anvil (anvil signs for its dev account; no key is
// handled here). Before capturing it puts the devnet in a state where every panel has something to show:
// a resting vault order (poke) and a pending curator change. Output: tools/local-devnet/.state/screenshots/.
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { counterbookHookAbi, counterbookVaultAbi } from '@counterbook/sdk';
import { parseUnits } from 'viem';
import { ADDR, APP_URL, INFO_URL, ROLE, RPC_URL, STATE_DIR, WEB_DIR, applySdkDevnetEnv, rpc, sleep } from './lib/common.mjs';
import { devnetChain, mockUsdcAbi, publicClient, walletFor } from './lib/chain.mjs';

const { chromium } = createRequire(join(WEB_DIR, 'package.json'))('@playwright/test');

const record = applySdkDevnetEnv();
const OUT = join(STATE_DIR, 'screenshots');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const accounts = await rpc('eth_accounts');
const ui = accounts[ROLE.uiWallet];
const curator = accounts[ROLE.curator];
const keeper = accounts[ROLE.trader];
const shots = [];
const log = (m) => console.log(`[capture] ${m}`);
let currentPage = null; // for the failure screenshot

async function send(from, req) {
  const gas = ((await publicClient.estimateContractGas({ account: from, ...req })) * 13n) / 10n;
  const hash = await walletFor(from).writeContract({ chain: devnetChain, ...req, gas });
  const r = await publicClient.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`${req.functionName} failed (${hash})`);
  return r;
}

async function sim() {
  return (await fetch(INFO_URL.replace(/\/info$/, '/devnet/state'))).json();
}

async function blockNumber() {
  return Number(await rpc('eth_blockNumber'));
}

/** Puts a resting vault order on the simulated book (if the skew asks for one) and a pending curator change. */
async function prepare() {
  await send(accounts[ROLE.deployer], { address: ADDR.usdc, abi: mockUsdcAbi, functionName: 'mint', args: [ui, parseUnits('5000', 6)] });
  const hook = { address: record.hook, abi: counterbookHookAbi };
  // A fresh order sits two ticks behind the touch, so the ladder shows it among the top levels. An old one
  // gets cancelled by the next poke (TTL or reprice), and the poke after that places a fresh one.
  const p = await publicClient.readContract({ ...hook, functionName: 'hookParams' });
  for (let i = 0; i < 6; i++) {
    const b = await blockNumber();
    if ((await sim()).orders.some((o) => o.status === 'open' && b - o.appliedBlock < 12)) break;
    const last = Number(await publicClient.readContract({ ...hook, functionName: 'lastDispatchBlock' }));
    while ((await blockNumber()) <= last + Number(p.cooldownBlocks)) await sleep(500);
    await send(keeper, { ...hook, functionName: 'poke', gas: 1_500_000n }).catch((e) => log(`poke: ${e.shortMessage ?? e.message}`));
    await sleep(4_000);
  }
  log(`resting vault orders on the simulated book: ${(await sim()).orders.filter((o) => o.status === 'open').length}`);
}

/** A pending curator change with its countdown running (activates an elapsed one first). */
async function proposeForCountdown() {
  const vault = { address: record.vault, abi: counterbookVaultAbi };
  const [, at, exists] = await publicClient.readContract({ ...vault, functionName: 'pendingParams' });
  if (exists && (await blockNumber()) + 5 < Number(at)) return;
  if (exists) {
    while ((await blockNumber()) < Number(at)) await sleep(500);
    await send(keeper, { ...vault, functionName: 'activateParams' });
  }
  const cur = await publicClient.readContract({ ...vault, functionName: 'params' });
  await send(curator, { ...vault, functionName: 'proposeParams', args: [{ ...cur, baseFee: cur.baseFee + 100, coreFloatTarget: 250_000 }] });
  log('curator proposed a change (base fee +1 bp, book leg target 25%) for the pending-change countdown');
}

/** EIP-1193 provider backed by anvil, announced over EIP-6963 (and as window.ethereum). */
function walletScript({ address, rpcUrl }) {
  const listeners = {};
  let id = 0;
  const call = async (method, params) => {
    const res = await fetch(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
    const body = await res.json();
    if (body.error) {
      const err = new Error(body.error.message);
      err.code = body.error.code;
      err.data = body.error.data;
      throw err;
    }
    return body.result;
  };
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
        case 'eth_sendTransaction': {
          const tx = { ...params[0], from: address };
          if (!tx.gas) {
            const est = BigInt(await call('eth_estimateGas', [tx]));
            tx.gas = `0x${((est * 13n) / 10n).toString(16)}`; // headroom, as wallets add
          }
          return call('eth_sendTransaction', [tx]);
        }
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
    uuid: '7f1d1c2e-0000-4000-8000-00000000d3e1',
    name: 'Devnet test wallet',
    icon: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMiAzMiI+PHJlY3Qgd2lkdGg9IjMyIiBoZWlnaHQ9IjMyIiBmaWxsPSIjZGNiNjZiIi8+PC9zdmc+',
    rdns: 'xyz.counterbook.devnet-test-wallet',
  };
  const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) }));
  window.addEventListener('eip6963:requestProvider', announce);
  announce();
}

async function shot(page, name, locator) {
  const file = join(OUT, `${name}.png`);
  if (locator) await locator.screenshot({ path: file });
  else await page.screenshot({ path: file, fullPage: false });
  shots.push(file);
  log(file);
}

const WARMUP_MS = Number(process.env.CAPTURE_WARMUP_MS ?? 45_000);

async function waitForData(page) {
  // Next's dev-mode indicator is not part of the app.
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
  await page.getByText(/hook\.quoteFee at block/).first().waitFor({ state: 'attached', timeout: 90_000 });
  await page.getByText(/vault\.nav\(\) at block/).first().waitFor({ state: 'attached', timeout: 60_000 });
  await page.waitForTimeout(4_000); // the book poll, the event backfill
}

const region = (page, name) => page.getByRole('region', { name, exact: true }).first();

async function desktop(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1, colorScheme: 'dark' });
  await ctx.addInitScript(walletScript, { address: ui, rpcUrl: RPC_URL });
  const page = await ctx.newPage();
  currentPage = page;
  page.on('pageerror', (e) => log(`page error: ${e.message}`));
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
  await waitForData(page);
  // The live chart plots one point per block from when the page opened; give it some history.
  await page.waitForTimeout(WARMUP_MS);
  await shot(page, '1440-full');
  await shot(page, '1440-header', page.locator('header').first());
  await shot(page, '1440-market-strip', page.getByRole('region', { name: 'HyperCore market, read in-block' }));
  await shot(page, '1440-chart', region(page, 'Book vs pool'));
  const fee = region(page, 'Pool swap fee');
  await shot(page, '1440-fee', fee);
  // The recomputation check sits at the bottom of the pane.
  await fee.locator('.pane-scroll').first().evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await page.waitForTimeout(500);
  await shot(page, '1440-fee-check', fee);
  await shot(page, '1440-inventory', region(page, 'Inventory'));
  await shot(page, '1440-book', region(page, 'Book @107'));
  const details = page.getByRole('region', { name: 'Details' });
  for (const [tab, name] of [
    ['Book leg orders', 'orders'],
    ['Activity', 'activity'],
    ['Curator', 'curator'],
    ['Inspector', 'inspector'],
  ]) {
    if (name === 'curator') await proposeForCountdown();
    await details.getByRole('tab', { name: tab }).click();
    await page.waitForTimeout(name === 'curator' ? 3_000 : 1_500);
    await shot(page, `1440-${name}`, details);
  }
  // The decoded CoreWriter actions sit below the precompile reads.
  await details.getByText('CoreWriter actions from the CoreAgent').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(500);
  await shot(page, '1440-inspector-corewriter', details);

  // Wallet: connect the injected devnet wallet, then deposit, redeem and claim through the forms.
  const connect = page.getByRole('button', { name: /^Connect/ }).first();
  if (await connect.isVisible().catch(() => false)) {
    await connect.click();
    await page.getByRole('button', { name: /Devnet test wallet/ }).click();
    await page.waitForTimeout(2_000);
  }
  const ticket = region(page, 'Your position');
  await ticket.getByText(/Wallet on this network/).waitFor({ timeout: 20_000 });
  // Type the USDC side: quoteDeposit pairs HYPE (native, no approval) with it, so the USDC amount to approve
  // stays fixed. Typed on the HYPE side, the paired USDC follows the live book every block and can outgrow an
  // exact approval a few seconds later (the form then asks to approve again).
  await ticket.getByLabel('USDC', { exact: true }).fill('150');
  await page.waitForTimeout(3_000); // quoteDeposit pairs the HYPE side
  await shot(page, '1440-ticket-deposit-form', ticket);
  const approve = ticket.getByRole('button', { name: /^Approve/ });
  const depositBtn = ticket.getByRole('button', { name: /^Deposit$/ });
  for (let i = 0; i < 3 && (await approve.isVisible().catch(() => false)); i++) {
    await approve.click();
    await ticket.getByText('Approved USDC.').waitFor({ timeout: 30_000 });
    await depositBtn.waitFor({ timeout: 15_000 }).catch(() => {}); // the allowance refetch swaps the button
    await page.waitForTimeout(1_500);
  }
  await depositBtn.click();
  await ticket.getByText('Deposited.').waitFor({ timeout: 30_000 });
  await page.waitForTimeout(2_000);
  await shot(page, '1440-ticket-deposited', ticket);

  await ticket.getByRole('tab', { name: 'Redeem' }).click();
  await ticket.getByRole('button', { name: 'Max' }).last().click();
  await ticket.getByText(/^Simulated from your wallet/).waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1_500);
  await shot(page, '1440-ticket-redeem-form', ticket);
  await ticket.getByRole('button', { name: /^Redeem$/ }).click();
  await ticket.getByText('Redeemed.').waitFor({ timeout: 30_000 });
  await page.waitForTimeout(2_000);
  await shot(page, '1440-ticket-redeemed', ticket);

  await ticket.getByRole('tab', { name: 'Claim' }).click();
  await page.waitForTimeout(5_000);
  await shot(page, '1440-ticket-claim-waiting', ticket);
  const claim = await publicClient.readContract({ address: record.vault, abi: counterbookVaultAbi, functionName: 'claimOf', args: [ui] });
  if (!claim[2]) {
    // A keeper sweeps; HyperCore sends the book-leg funds back a couple of blocks later.
    while (await publicClient.readContract({ address: record.vault, abi: counterbookVaultAbi, functionName: 'inTransit' })) await sleep(500);
    for (let i = 0; i < 40; i++) {
      const ok = await send(keeper, { address: record.vault, abi: counterbookVaultAbi, functionName: 'sweep' }).then(
        () => true,
        (e) => (/SweepCooldown|InTransit/.test(String(e.message)) ? false : (log(`sweep: ${e.shortMessage ?? e.message}`), true)),
      );
      if (ok) break;
      await sleep(1_000);
    }
    for (let i = 0; i < 40; i++) {
      const c = await publicClient.readContract({ address: record.vault, abi: counterbookVaultAbi, functionName: 'claimOf', args: [ui] });
      if (c[2]) break;
      await sleep(1_000);
    }
  }
  const btn = ticket.getByRole('button', { name: /^Claim( what is payable now)?$/ });
  await btn.waitFor({ timeout: 30_000 });
  for (let i = 0; i < 30 && (await btn.isDisabled()); i++) await page.waitForTimeout(1_000);
  await shot(page, '1440-ticket-claim-ready', ticket);
  await btn.click();
  await ticket.getByText('Claimed.').waitFor({ timeout: 30_000 });
  await page.waitForTimeout(2_000);
  await shot(page, '1440-ticket-claimed', ticket);
  await details.getByRole('tab', { name: 'Activity' }).click();
  await page.waitForTimeout(6_000);
  await shot(page, '1440-activity-after-wallet', details);
  await shot(page, '1440-full-after-wallet');
  await ctx.close();
}

async function mobile(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'dark' });
  await ctx.addInitScript(walletScript, { address: ui, rpcUrl: RPC_URL });
  const page = await ctx.newPage();
  currentPage = page;
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
  await waitForData(page);
  await page.waitForTimeout(6_000);
  const tabs = page.getByRole('tablist', { name: 'Terminal sections' });
  for (const [tab, name] of [
    ['Market', 'market'],
    ['Book', 'book'],
    ['Vault', 'vault'],
    ['Activity', 'activity'],
    ['Curator', 'curator'],
    ['Inspector', 'inspector'],
  ]) {
    await tabs.getByRole('tab', { name: tab, exact: true }).click();
    await page.waitForTimeout(2_000);
    const file = join(OUT, `390-${name}.png`);
    await page.screenshot({ path: file, fullPage: true });
    shots.push(file);
    log(file);
  }
  await ctx.close();
}

const browser = await chromium.launch();
try {
  await prepare();
  await desktop(browser);
  await mobile(browser);
} catch (e) {
  // Keep what the page showed when a step timed out: a screenshot and the position ticket's text.
  if (currentPage && !currentPage.isClosed()) {
    const file = join(OUT, 'FAILED.png');
    await currentPage.screenshot({ path: file, fullPage: false }).catch(() => {});
    const text = await region(currentPage, 'Your position').innerText({ timeout: 2_000 }).catch(() => null);
    log(`failed; the page at that moment: ${file}`);
    if (text) log(`"Your position" said:\n${text}`);
  }
  throw e;
} finally {
  await browser.close();
}
log(`${shots.length} screenshots in ${OUT}`);
