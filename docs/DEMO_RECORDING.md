# Recording the demo video

A guide for recording the Counterbook hookathon demo (UHI11, project `HK-UHI11-1252`). The video must be
**at most 5 minutes** and **in your own voice**. The UHI rules mark down AI voices and bar them from demo
day, so never generate, clone or synthesize the narration. Ordinary noise reduction on your own recording
is fine.

The talking points below are prompts, not a script. Say things in your own words.

## The framing you must keep

Say this plainly near the start of the devnet segment, and again in "Limits":

- **Nothing is deployed on-chain, on any network.** The contracts in the video are the real ones from
  `contracts/src`, running on a local anvil chain on your laptop.
- **Prices are real.** The HYPE/USDC best bid and offer and the oracle price are mirrored every second from
  the HyperEVM mainnet precompiles (read-only calls). Every fee, NAV and order in the video is computed on
  that live book.
- **Order book fills are simulated.** The hook's CoreWriter orders go to a local HyperCore simulator. It
  rests them and fills them when the mirrored mainnet book trades through their price. No order reaches
  Hyperliquid.
- **Why:**
  - The HyperEVM testnet faucet needs mainnet history on the receiving wallet, and the third-party
    faucets needed accounts or social posts, so testnet HYPE could not be obtained.
  - On mainnet, a vault that can place a real maker order needs about $105 or more of NAV: an order is
    capped at 10% of NAV and HyperCore's minimum order is $10. Putting that into an unaudited vault was
    declined.
- The app says so on every screen: the striped **"Local devnet. Not a live deployment."** banner and the
  **Local devnet** badge in the header. Keep both in frame; don't crop them out.

Avoid these words in the narration (they are unverified claims): "first", "eliminates LVR", "zero keepers",
"zero fees", "risk-free". Credit Aven when you talk about in-block pricing and the gap fee.

## Prerequisites

- Node 22.18 or later, pnpm 10, Foundry 1.x (`forge` and `anvil` on `PATH`).
- Network access to `rpc.hyperliquid.xyz` and `api.hyperliquid.xyz` (read-only price mirror).
- Free ports 8545 (anvil), 8547 (HyperCore simulator) and 3105 (app). `pnpm devnet --fresh` frees them
  if an old devnet holds them.
- A browser (Chrome or Safari), a microphone, and a screen recorder (see below).
- No wallet is needed. Every devnet transaction is sent from anvil's dev accounts. Don't connect your real
  browser wallet: the devnet reuses chain id 999 (HyperEVM mainnet's id), and the app blocks writes from a
  wallet that isn't pointed at the devnet anyway.

## Once, before recording day

```sh
cd /Volumes/Counterbook/counterbook
git submodule update --init --recursive
pnpm install

# Warm the Solidity build so `forge test` on camera runs in seconds instead of compiling for minutes.
cd contracts
forge build
forge test                 # note the "N tests passed" line; that's the number you say on camera
forge coverage --ir-minimum --report summary --no-match-coverage "(test|script)/" | tee ../tools/local-devnet/.state/coverage.txt
cd ..

# Optional dry run of the whole devnet (about 6 minutes; stops by itself).
pnpm devnet --exit
```

Coverage takes several minutes, so don't run it on camera. Show the saved summary instead:
`cat tools/local-devnet/.state/coverage.txt`. The last measured numbers (2026-11-29, `docs/HANDOFF.md`) were
97.27% lines and 80.50% branches; say what your run shows.

## Each take

Every take starts from the same point: contracts freshly deployed, the CoreAgent activated, the vault
seeded with about 6,000 USDC of value at a 50% HYPE target, no demo swaps run, and no live order.

1. **Terminal A (keep it off camera):**

   ```sh
   cd /Volumes/Counterbook/counterbook
   pnpm devnet --fresh
   ```

   It stops anything an earlier devnet left on the ports (it names each process it stops), builds,
   starts anvil, deploys, starts the simulator and the app, seeds the vault, and prints:

   ```
   ==============================================================================
     Ready to record.
     app        http://localhost:3105   (reload the browser tab now; ...)
   ```

   This takes 2 to 4 minutes. Leave it running.

2. **Browser:** open or **reload** http://localhost:3105. The chart plots from the moment the page loads,
   and a tab left over from the previous take still shows the old chain. Wait about 30 seconds so the
   "Book vs pool" chart has some history.

3. **Terminal B (the one you show):**

   ```sh
   cd /Volumes/Counterbook/counterbook
   pnpm devnet:scenario --step
   ```

   Before each beat it prints one plain line saying what is about to happen and where to look, then waits:

   ```
   >> Beat 1/12: Swap: the trader sells 4 HYPE into the pool
      On screen: Pool swap fee pane: the pool drops below the book, so the buy side now pays the gap term; ...
      Press Enter to run it.
   ```

   Narrate, then press Enter. Ctrl-D runs the rest without pausing. Ctrl-C stops the walkthrough (the
   devnet keeps running in terminal A).

4. Start the recorder, record the take, stop.

5. **Next take:** Ctrl-C in terminal A, then `pnpm devnet --fresh` again. Running the walkthrough a second
   time on the same devnet works, but the vault is already at 35%, so the story no longer matches. The
   scenario prints a NOTE when that happens.

One-terminal alternative: `pnpm devnet --fresh --step` prints "Ready to record" and then starts the beats in
the same terminal. That's simpler, but the startup log sits above the beats.

The countdown is 30 blocks (30 seconds). For a shorter one, start with
`DEVNET_PARAM_DELAY_BLOCKS=15 pnpm devnet --fresh`.

## Screen layout

- Record at **1920x1080**. Put the browser at **1440x900** (or full screen at 1920x1080) with the app.
  The app is dense; 1440 wide is the layout the panels are designed for.
- Put terminal B in the remaining strip (about 480 px wide) or on a second monitor. Use a large font
  (16 to 18 pt) and a dark theme, and clear it before the take.
- Use a second browser tab for https://counterbook.xyz/about and https://counterbook.xyz/docs
  (How it works, Fee model).
- Keep a third terminal ready in `contracts/` for the proof segment, with `forge build` already run.
- Hide notifications (macOS Focus: Do Not Disturb), close other tabs, and hide bookmarks.

## Recording tools

- **OBS Studio** (free, macOS/Windows/Linux): one scene with a Display Capture source, or Window Captures
  for the browser and the terminal; audio from your microphone. Record 1920x1080, 30 fps. Record to MKV,
  then File > Remux Recordings to get an MP4.
- **QuickTime Player** (macOS): File > New Screen Recording, Options > Microphone: your mic. Simple and
  reliable, trims with Edit > Trim.
- **Loom**: easiest to share (unlisted link). The free plan caps recordings at 5 minutes, which is fine for a
  4:40 video but leaves no slack for a retake inside one recording.

Edit lightly: cut the dead seconds while the countdown and the fill run (or speed them up), and keep your
voice continuous. Upload to YouTube (unlisted) or Loom and make sure judges can open the link. Then add the
link to the README and the submission form (see `docs/HANDOFF.md` section 7).

## Shot list (4:30, at most 4:40)

Aligned with `docs/HANDOFF.md` section 7.

| Time | Segment | Screen |
|---|---|---|
| 0:00-0:35 | Problem | counterbook.xyz/about |
| 0:35-1:15 | How it works | counterbook.xyz/docs/how-it-works, then /docs/fee-model |
| 1:15-3:25 | Live devnet walkthrough | the app at localhost:3105 plus terminal B |
| 3:25-4:05 | Proof | terminal in `contracts/` |
| 4:05-4:30 | Limits and what's next | the landing page's "Limits, stated plainly", or the docs |

### 0:00-0:35 Problem (landing page)

Point at: the headline balance beam with the live HyperCore book in one pan, then scroll through "Every swap
is priced from the book", "Flow tips the vault", "The book leg counters it".

- LPs on an AMM quote stale prices; arbitrageurs trade against them whenever the pool drifts from the real
  market.
- After one-sided flow the position ends up skewed, holding more of the token that fell.
- Counterbook is a Uniswap v4 hook and vault on HyperEVM that prices every swap from Hyperliquid's order book
  and corrects skew with maker orders on that same book.
- Built for the UHI11 hookathon, "Active Management and Curation" theme.

### 0:35-1:15 How it works (docs)

Point at: How it works, "The system" diagram and "Two control loops"; then Fee model, "The formula" and
"The three terms".

- One inventory across two venues: a concentrated v4 position (the pool leg) and a float on HyperCore spot
  (the book leg).
- The hook reads HyperCore's best bid and offer through a precompile in the same block. The fee is a base
  rate plus the pool's gap to the book, the book's spread, and the vault's inventory skew.
- The gap idea builds on Aven's in-block pricing; spread, skew and the maker rebalancing are what Counterbook
  adds.
- When skew passes a band, the hook posts a post-only maker order on HyperCore through CoreWriter instead of
  swapping through an AMM.
- A curator sets parameters within immutable bounds, behind a delay, and earns a performance fee only above a
  HODL benchmark with a high-water mark.

### 1:15-3:25 Live devnet walkthrough

Open with the framing (see the top of this guide), pointing at the "Local devnet" banner. Then point at the
**market strip** across the top: the HyperCore bid, ask and oracle, mirrored live from mainnet.

The beats, as `pnpm devnet:scenario --step` prints them (12 after `--fresh`; 13 if it has to seed first).
Rough times are from a test run. There, the chain work from the first swap to crystallize took 76 blocks,
about 80 seconds: 30 of them the curator countdown, about 20 the fill wait. The rest of the 2:10 is your
narration between beats. The fill wait varies with the market.

| Beat | What happens | Point at | Takes |
|---|---|---|---|
| (Seed) | Only if the vault isn't seeded: activate the CoreAgent, deposit about 6,000 USDC of value (two deposits), sweep 20% to HyperCore, recenter. `--fresh` already did this. | Inventory pane fills | ~20 s |
| Swap: sell 4 HYPE | If the book moved since seeding, a small arbitrage swap realigns the pool first. Then the trader sells 4 HYPE. | **Pool swap fee** pane: the buy side picks up the gap term; footer: "Recomputed with computeFee ... **matches the hook**". Terminal: `SwapPriced.fee == PoolManager Swap.fee: true` | 2-3 s |
| Swap: buy with 600 USDC | The pool moves above the book. | Fee pane: now the sell side pays the gap | 2 s |
| Arbitrage back | An arbitrage swap pulls the pool back to the book and pays the gap fee to LPs. | **Book vs pool** chart: the lines rejoin | 2 s |
| Curator proposes 50% -> 35% | `proposeParams`; an early `activateParams` reverts (`ParamsDelayNotElapsed`); 30-block countdown. | Details > **Curator** tab: "Parameter change pending ... N blocks to go" | ~30 s |
| Activate | `activateParams` after the delay. The vault is now about 15% long HYPE against 35%. | **Inventory** pane skew; fee pane: sells pay the skew term, buys get a discount | 2 s |
| poke() places the order | The hook sends a post-only (ALO) sell two ticks behind the touch through CoreWriter; it rests two blocks later. | **Book @107** ladder: the brass "Vault" row, or "Vault ask ... deeper than shown" at the bottom if the book moved away; Details > **Book leg orders**: "Resting on HyperCore (simulated)", the order with its cloid and "MakerOrderPlaced, block N" | ~3 s |
| Wait for the fill | Fills when the mirrored mainnet book trades through its price; otherwise after 30 blocks a poke cancels it (CoreWriter action 11). | Book leg orders; the terminal prints the book every 5 blocks | 0-30 s |
| Next poke | After a fill: the hook infers it from balances (hold released) and clears its record, then usually posts the next order. After a TTL cancel: it clears the cancelled order and posts a fresh one. | **Inventory**: skew moved toward 35%; **Activity** | ~5 s |
| Alice redeems 40% | Pool leg and idle are paid now; the book-leg share becomes a claim. | **Activity**: Redeemed, with the claim amounts | 2 s |
| Sweep | `sweep()` brings the claimed funds back from HyperCore (CoreWriter action 13). It may wait out a short cooldown first. | Activity: Swept HyperCore -> HyperEVM | 5-20 s |
| Claim | Alice claims. | Activity: Claimed | 2 s |
| Crystallize | Performance fee against HODL with a high-water mark; it may wait for the crystallize interval. | Activity: Crystallized; terminal: price per share vs the HODL benchmark | 2-30 s |

Talking points for this segment:

- "This is a local devnet. The contracts are real; the prices come live from HyperEVM mainnet; the order
  book fills are simulated." (Then the why, in one sentence.)
- Every swap is priced in `beforeSwap` from the book read in the same block. The app recomputes the fee in
  the browser with the SDK's port of the fee math, and it matches the hook to the pip.
- The gap term charges whoever trades in the direction that profits from the pool being off the book, which
  is usually the arbitrageur. Uninformed flow in the other direction doesn't pay it.
- The curator can't change parameters instantly. Depositors see the pending change and can leave before it
  activates.
- The rebalance is a maker order on the real venue's book (simulated here), not a swap through an AMM: it
  earns the spread instead of paying price impact.
- The hook never hears back from HyperCore. It infers fills and cancels from its balances on the next
  poke. That's how HyperCore actually works: CoreWriter returns nothing.
- Redemptions pay what's on HyperEVM right away; the HyperCore share comes back asynchronously as a claim.
- The curator is paid only on outperformance against simply holding.

If the order doesn't fill within 30 blocks, that's expected behaviour, not a failure: say "it didn't fill,
so the hook cancelled it after its time to live and placed a fresh one". If you want the fill on camera,
do another take.

When the market moves fast, the terminal may print "HyperCore rejected it silently (badAloPxRejected)"
right after the poke. The book moved through the order's price in the two blocks before HyperCore ran it,
and a post-only order that would cross is rejected without notice, as on Hyperliquid. The walkthrough waits
out the cooldown and pokes again: the hook sees nothing on hold, clears its record and posts a fresh order.
That's worth a sentence on camera; it's the "the hook never hears back" point in action.

### 3:25-4:05 Proof

In the terminal in `contracts/` (already built):

```sh
forge test                                              # the full suite
forge test --match-path test/audit/AuditRegression.t.sol -vv
forge test --match-path test/Quoter.t.sol -vv
cat ../tools/local-devnet/.state/coverage.txt           # saved from the run before recording
```

Point at the pass counts, the audit regression test names, and the coverage summary.

- The whole suite: unit, integration, fuzz, invariant (run with `fail_on_revert`), audit regression and
  Quoter tests. Say the pass count your terminal shows (133 at the last handoff).
- One independent review found 1 High, 3 Medium, 3 Low and 6 Informational issues. All are fixed, and each
  proof-of-concept is kept as a regression test.
- `Quoter.t.sol` shows that Uniswap's own V4Quoter quotes exactly what the swap executes, even with the vault
  skewed, so routers and aggregators can quote the pool.
- Coverage: read the lines and branches figures off the summary.
- It's a review, not a professional audit; say so.

### 4:05-4:30 Limits and what's next

Point at "Limits, stated plainly" on the landing page, or the docs Venues page.

- Not deployed on any chain yet, and why (testnet faucet; mainnet needs about $105 of NAV per real order).
- HyperCore behaviour (order delay, silent ALO rejection, transfer timing) is modelled in tests and the
  simulator, not yet observed on chain.
- Fills are inferred from balances; a silently rejected order waits out its time to live.
- Next: deploy with a funded vault and deposits paused until a professional audit; more venues behind an
  oracle guard (see /docs/venues); vault factory and multiple curators.

## Troubleshooting

- **"port 8545 (anvil) is in use by pid ..."**: an earlier devnet is still running, maybe in another
  terminal. Run `pnpm devnet --fresh`, which stops leftover devnet processes (anvil, the simulator, `next dev`,
  old scenario runs) and checks the ports again. If the port belongs to something else (`--fresh` says "not a
  devnet process" and stops), quit that program, or move the devnet with `DEVNET_ANVIL_PORT`,
  `DEVNET_INFO_PORT` or `DEVNET_APP_PORT` (the app URL changes with the last one).
- **The app shows old data, or the chart starts mid-story**: reload the tab after every `--fresh`. Close any
  tab from an earlier take.
- **"cannot read the mainnet HyperCore market"** at start: the public HyperEVM RPC refused and the info API
  fallback failed too. Wait a minute and retry, or set `MAINNET_RPC_URL` to another HyperEVM mainnet RPC.
- **RPC rate limit during a take**: the mirror falls back to the HyperCore info API by itself (`mirror
  source: info-api` in `tools/local-devnet/.state/hypercore.log`). If both fail it keeps the last price and
  retries with backoff. The market strip then stops moving and the order can't fill, so the TTL cancel path
  runs instead. Retake if that matters.
- **`anvil` / `forge` not found**: install Foundry (https://getfoundry.sh: `curl -L https://foundry.paradigm.xyz | bash`,
  then `foundryup`), open a new terminal and check `which anvil`.
- **Stale screenshots**: `pnpm devnet:capture` deletes `tools/local-devnet/.state/screenshots/` before it
  starts. If a capture fails it saves `FAILED.png` there (the page when the step timed out) and prints the
  position ticket's text.
- **The walkthrough prints "NOTE: this devnet already ran the walkthrough"**: run `pnpm devnet --fresh`.
- **The first page load is slow**: `next dev` compiles on first visit. The devnet pre-loads `/` and the
  snapshot route before it says "Ready to record", but open the page once before you start recording.
- **Logs**: `tools/local-devnet/.state/` has `devnet.log`, `hypercore.log` (every simulated order, fill and
  transfer), `anvil.log` and `app.log`.
- **After recording**: running the app adds `.next-devnet/...` lines to `apps/web/tsconfig.json`. Remove
  those lines before committing.
