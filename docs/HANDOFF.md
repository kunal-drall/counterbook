# Counterbook: handoff

What this project is, how it got here, what state it is in, and exactly what is left. Written so another engineer, agent or coding tool can take over at any point.

Last updated 2026-12-01.

## 1. In one paragraph

Counterbook is a curated Uniswap v4 vault on HyperEVM (Hyperliquid's EVM, chain 999). It holds one inventory across two venues: a concentrated v4 pool position (the pool leg) and a float on Hyperliquid's HyperCore spot order book (the book leg).

- **Pricing.** The hook prices every swap from HyperCore's best bid and offer, read through a precompile in the same block. The fee is a base rate plus the pool's gap to the book, the book's spread, and the vault's inventory skew.
- **Rebalancing.** When flow skews the vault, it posts maker orders on HyperCore through CoreWriter instead of swapping through an AMM.
- **Curation.** NAV is computed on-chain across both venues. A curator sets parameters within immutable bounds and behind a delay, and earns a performance fee only on outperformance against holding (high-water mark).

It was built for the Uniswap Hook Incubator cohort 11 (UHI11) hookathon, theme "Active Management and Curation", project ID `HK-UHI11-1252`. The hookathon deadline is **2026-12-03** and demo day is 2026-12-11.

## 2. Where everything is

| What | Where |
|---|---|
| Source | https://github.com/kunal-drall/counterbook (public, branch `main`) |
| Live site | https://counterbook.xyz (Vercel; pushing to `main` deploys production) |
| App | https://app.counterbook.xyz. `counterbook.xyz/` redirects here. |
| Docs | https://counterbook.xyz/docs (13 pages) |
| Landing | https://counterbook.xyz/about (`/landing` redirects here) |
| On-chain deployment | **None, on any chain.** See decision D6. |
| Hosted devnet | https://devnet.counterbook.xyz: read-only, Railway project `counterbook-devnet`; built from `deploy/railway/Dockerfile`; runtime `tools/local-devnet/hosted.mjs` with gateway `lib/gateway.mjs` |

### Repository layout

```
contracts/            Foundry. Solidity 0.8.26, cancun, via_ir.
  src/                CounterbookHook, CounterbookVault, CoreAgent, libraries/, interfaces/ (the ABI contract)
  test/               133 tests: unit, integration, fuzz, invariant, audit/ regression, Quoter
  script/             Deploy.s.sol (testnet + mainnet), DeployConfig.sol, record-deployment.py
  README.md           Architecture, whitelist, invariants, audit table, runbook, limitations
packages/sdk/         @counterbook/sdk (TypeScript, viem): chains, precompile reads, fee port, CoreWriter codec,
                      HyperCore info/ws client, generated ABIs, deployment loader, dev-only devnet overrides
apps/web/             Next.js 16 app router; three root layouts:
  src/app/(app)/      terminal (app.counterbook.xyz)
  src/app/(site)/     landing (/about)
  src/app/(docs)/     Fumadocs (/docs); content in content/docs/*.mdx
  src/proxy.ts        host routing (Next 16 "proxy", formerly middleware)
  src/styles/tokens.css  brand primitives
tools/local-devnet/   `pnpm devnet`: anvil + precompile mocks fed live prices + simulated HyperCore + scenario
tools/hl-actions/     HyperCore L1 actions signed with a Foundry keystore through `cast` (big blocks toggle)
docs/                 PROTOCOL_DESIGN.md, ARCHITECTURE.md, HANDOFF.md (this file), design/ (UI plans)
docs/internal/        local only, gitignored: strategy notes, chain research, machine-specific handoff
```

## 3. How to run and verify

Prerequisites: Node 22.18 or later, pnpm 10, Foundry 1.9.

```bash
git clone --recurse-submodules https://github.com/kunal-drall/counterbook && cd counterbook
pnpm install

# contracts
cd contracts && forge build --sizes && forge test           # expect 133 passed
FOUNDRY_PROFILE=ci forge test                                # fuzz at 10,000 runs
forge coverage --ir-minimum --report summary --no-match-coverage "(test|script)/"
cd ..

# SDK
pnpm --filter @counterbook/sdk typecheck
pnpm --filter @counterbook/sdk test                          # expect 135 passed, 9 skipped (LIVE=1 runs the live ones)

# web
pnpm --filter web exec tsc --noEmit
pnpm --filter web lint
pnpm --filter web build

# the whole stack, locally (the judge demo)
pnpm devnet            # app at http://localhost:3105, labelled "Local devnet"; scenario runs automatically
pnpm devnet --exit --capture   # run the scenario, write screenshots to tools/local-devnet/.state/screenshots, stop
```

Coverage on 2026-11-29: 97.27% lines, 95.42% statements, 80.50% branches, 96.38% functions. On 2026-12-03, with the post-quantum curator: 97.28% of lines and 80.81% of branches in `src/`, excluding `HashSig`'s inline assembly, which forge coverage can't instrument (6.8% shown). It is fuzzed against the plain-Solidity reference in `test/utils/HashSigSigner.sol`. `test_codeSizes` fails under coverage only, because coverage builds unoptimized.

Contract sizes (runtime, limit 24,576 B):

| Contract | Size |
|---|---|
| CounterbookHook | 20,358 B |
| VaultLib | 20,902 B (linked library) |
| CounterbookVault | 18,253 B |
| CoreAgent | 5,881 B |

## 4. Session history

All work so far happened in one long session on 2026-11-28 and 2026-11-29, with Claude Code coordinating parallel agents. In order:

### 4.1 Idea validation (2026-11-28)

The starting idea was "HyperSwitch": a HyperEVM v4 hook with dynamic fees from HyperCore and CoreWriter rebalancing. Research found strong prior art:

- **Aven** (ETHGlobal Mumbai, Uniswap Foundation 3rd place): live on HyperEVM mainnet, with fees from the HyperCore oracle and mark price read in-block.
- **lambda** (UHI8 winner): hedges with a CoreWriter perp.
- **coldcascade** (ETHOnline, 1inch prize): reads the HyperCore book and hedges with IOC perp orders.

The concept was reframed into the unclaimed angle: one inventory across two venues, rebalanced with spot maker orders, with NAV and a curator fee computed on-chain. Colosseum Copilot's corpus had no winning oracle-priced AMM; Solana attempts such as Nomad Finance didn't place.

### 4.2 Naming

"HYPERSWITCH" is a live USPTO registration (No. 7,645,400) held by Juspay, a payments company whose open-source repo has 45.9k stars. The project was renamed **Counterbook** after a conflict screen. The domain counterbook.xyz was bought by the user on Hostinger, with DNS on Vercel.

### 4.3 Design

`docs/PROTOCOL_DESIGN.md` covers the mechanism: fee function, two control loops, vault, curation, CoreAgent whitelist, security and testing. `docs/ARCHITECTURE.md` covers the system, stack and routing. The contract interfaces in `contracts/src/interfaces/` were written first, as the ABI contract shared by all workstreams.

### 4.4 Build (parallel agents)

Five agents ran in parallel, each owning one directory:

- **Contracts:** hook, vault, CoreAgent and libraries, with tests.
- **SDK:** includes a bit-exact TypeScript port of `FeeMath`, proven on shared vectors.
- **App terminal:** live HyperCore data, an explicit not-deployed state, and every panel for the deployed state.
- **Docs:** Fumadocs, branded.
- **Landing page:** the headline is a balance beam, with the live HyperCore book in one pan and a GSAP scroll sequence.

An integrator wired them together: routing proxy, tokens, CI, Vercel. Skills used: Anthropic frontend-design, Vercel web-design-guidelines, GSAP, Uniswap v4-security-foundations and v4-hook-generator, Pashov solidity-auditor.

### 4.5 Corrections found while building

- HyperCore to HyperEVM transfers use CoreWriter **action 13** (send asset), not action 6.
- The CoreDepositWallet address needed EIP-55 checksumming.
- SDK ABIs needed the custom errors merged in from the implementation and linked-library artifacts.
- The app's error mapping became an exact name-to-message map.

### 4.6 Repository location

The user's external SSD is exFAT. macOS writes `._` AppleDouble files there, which break forge. The repo therefore lives inside an APFS disk image stored on the SSD (see the local handoff).

### 4.7 Deployment attempts

- **Testnet:** the HyperEVM testnet faucet needs mainnet history on the receiving wallet. Third-party faucets needed accounts or social posts. The user could not obtain testnet HYPE.
- **Mainnet:** declined. A real maker order needs a vault of about $105 or more, because `maxOrderFraction` is capped at 10% of NAV and HyperCore's minimum order is $10.
- **Result:** decision D6, no on-chain deployment. The local devnet is the demo.

### 4.8 Independent audit (2026-11-29)

One read-only review produced 1 High, 3 Medium, 3 Low and 6 Informational findings, all confirmed with proof-of-concept tests. All are fixed, and the PoCs are kept as regression tests in `contracts/test/audit/AuditRegression.t.sol`. The invariant campaign now runs with `fail_on_revert`. The details are in the "Audit" section of `contracts/README.md` and on the docs Security page.

### 4.9 Chain research

Question: would another chain make this a stronger product?

- Only Base (Hanji) and Monad (Kuru) have a same-EVM order book a hook could call synchronously. Both books are thin, and a thin same-EVM book can be moved inside the swapping transaction.
- HyperCore's in-block price cannot be moved by an EVM transaction, and its book is the deepest of any chain.
- Decision D7: stay on HyperEVM, and pitch multiple venues as v1. Published as `/docs/venues`.

### 4.10 Local devnet

The devnet is `tools/local-devnet`. Running the app against real contracts there found and fixed 11 app bugs. The worst was that redeem minimums were estimated at the book mid while the vault pays at the pool price, which made redemptions revert. The app now simulates `redeem` from the wallet.

### 4.11 Router quoting and coverage

`contracts/test/Quoter.t.sol` proves that Uniswap's V4Quoter quotes equal the executed outputs, including with the vault skewed. Coverage was measured.

### 4.12 Forms

The user was given answers for the UHI "Project Details Update" (rename to Counterbook, new description) and "Progress Update 2". Whether they submitted them is not recorded here.

### 4.13 Post-quantum curator (2026-12-03, night before submission)

- **Why.** On Dec 2, 2026 the NSA urged an immediate move to post-quantum cryptography after AI-assisted cryptography disclosures. Ethereum's research favours hash-based signatures over Keccak-256. Solana is targeting quantum-resistant recovery keys by March 2027. Colosseum Copilot showed that generic "quantum wallet/vault" projects are common in hackathons and none are among the published winners, so the feature is scoped to Counterbook's own trust problem: the curator is its only privileged key.
- **What.**
  - `contracts/src/PostQuantumCurator.sol` and `libraries/HashSig.sol`: WOTS+ (w = 16, 67 chains) in a Merkle tree over keccak-256, verified on-chain, with key epochs and rotation via a signed call. An optional hybrid operator requires an ECDSA account as well. The hook and vault are untouched.
  - `packages/sdk/src/hashsig.ts`: keygen, signing, a verifier mirror and the execute digest.
  - A byte-exact spec in `docs/spec/hashsig.md`. A shared vector (`contracts/test/vectors/hashsig_vector.json`) is reproduced by Solidity, TypeScript and a one-off independent Python implementation.
- **Numbers.**
  - 37 new forge tests, so 170 pass in total. 41 new SDK tests.
  - About 92k gas to verify, 159k worst case. A whole `execute(proposeParams)` at height 10 is about 378k gas.
- **Where it shows.**
  - The devnet deploys a `PostQuantumCurator` as the vault's curator. It uses a public devnet-only key, `keccak256("counterbook-devnet-curator-hashsig")`, at height 10, and the curator account is the operator.
  - The walkthrough's 50% to 35% change is hash-signed. It then shows a replay reverting with `LeafAlreadyUsed` and a direct `proposeParams` reverting with `NotCurator`.
  - The app's Curator pane shows a "Curator key: Hash-based, post-quantum" card, and Activity shows "Curator action, hash-signed".
  - Also: `/docs/post-quantum`, pitch slide 6, a landing note, the README, and video segment S06 (13 segments now).
- **Signer rules (in the spec and docs).**
  - Never sign twice with one leaf.
  - Keep a local counter that only goes up, and check `isUsed`. `usedCount` is not a safe pointer.
  - Use one master secret per (contract, epoch).
- **Not reviewed.** It was added after the independent review and is in scope for the planned audit.

### Commits on `main`

| Commit | Change |
|---|---|
| 018312c | scaffold, interfaces, design docs |
| c60e77c | SDK and deploy tooling |
| 94900bf | docs site |
| e99b631 | app terminal |
| 2b872b8 | landing page and integration |
| 6cda2ed | contracts and tests |
| ceff51e | contracts README, deploy recording, decodable errors |
| 7fea988 | Venues docs page |
| 0fb7b58 | audit fixes and regression tests |
| 2a8b678 | docs for proportional deposits and the review |
| b73c7eb | local devnet and app integration fixes |
| ad1140b | V4Quoter tests |

## 5. Decisions (and why)

| ID | Decision | Why |
|---|---|---|
| D1 | Reframe from "fee hook + CoreWriter hedge" to a curated cross-venue maker vault | The fee half (Aven) and perp hedging (lambda, coldcascade) already existed. The curator vault with on-chain NAV and maker rebalancing matches the UHI11 brief and was unclaimed. |
| D2 | Rename HyperSwitch to Counterbook | Juspay's live US trademark in a financial class; crowded "Hyp-" prefix on Hyperliquid (39 of 219 protocols on DefiLlama) |
| D3 | Spot maker (ALO) orders, IOC only past the hard band | No funding, margin or liquidation; maker fee 0.040% versus 0.070% taker (base tier) |
| D4 | Order state inferred from balances (`hold`), never from CoreWriter | CoreWriter returns nothing; orders are delayed a few seconds; ALO rejection is silent |
| D5 | Proportional deposits (`quoteDeposit`) | Audit M-1: a deposit in any mix followed by a redemption was a fee-free swap at the mid |
| D6 | No on-chain deployment for the hookathon; the local devnet is the demo | Testnet funds unobtainable; mainnet declined (a real order needs about $105 of vault NAV) |
| D7 | HyperEVM first; other venues are v1 behind an oracle guard | The in-block reference cannot be moved by EVM transactions, and HyperCore has the deepest book. Same-EVM books are thin and manipulable within a transaction. |
| D8 | One Next.js app, three root layouts, host routing in `proxy.ts` | One Vercel project serves counterbook.xyz (docs, about) and app.counterbook.xyz |

## 6. Known limitations (honest list)

- **Not deployed on any chain.** HyperCore behaviour (CoreWriter delay, ALO rejection, transfer timing, the USDC HyperCore to HyperEVM path) is modelled in tests and in the devnet simulator, not observed on chain.
- **One independent review, not a professional audit.** Unaudited for outside deposits.
- **Fills are inferred from balances.** A silently rejected ALO waits `ttlBlocks` before it is replaced.
- **The fast loop mostly runs through `poke()`.** Wallet-estimated swaps usually carry less gas than `minGasForLoop` (650k). `poke()` is permissionless.
- **No emergency exit.** NAV-priced actions revert while HyperCore reads fail or the book is dislocated.
- **Claims are paid first come, first served** from HyperEVM balances.
- **No performance-fee equalisation** between depositors who enter at different times.
- **Gas use varies with the market price.** Integrators sending exact gas estimates should add 20–30% headroom.
- **Small vaults cannot rebalance.** A vault below about $105 of NAV can never place an order: 10% cap times $10 minimum.

## 7. Work left, and how to finish it

### P0: required before the 2026-12-03 deadline

**1. Demo video (owner: the user; must be the user's own voice, at most 5 minutes)**

- The UHI rules mark down AI voices and bar them from demo day. Never generate or synthesize the narration.
- Full guide: [docs/DEMO_RECORDING.md](DEMO_RECORDING.md).
- **Prepared:** the visuals are captured as 13 silent segments in `tools/video/out/segments/` (S06 is the post-quantum curator slide), with a silent preview at `tools/video/out/preview-silent.mp4`. Re-capture with `pnpm devnet --fresh` then `node tools/video/capture.mjs`.
- **Narration:** [docs/VIDEO_SCRIPT.md](VIDEO_SCRIPT.md), with the timed PDF at `docs/video/counterbook-video-script.pdf`. The user records `tools/video/voice/S01.m4a` … `S13.m4a` in their own voice.
- **Assembly:** `node tools/video/assemble.mjs` produces `tools/video/out/counterbook-demo.mp4` and fails if it runs over 5:00.
- Recording surface: `pnpm devnet --fresh`, which resets to a seeded vault and prints "Ready to record". Then run `pnpm devnet:scenario --step` on camera; it pauses before each of 12 beats.
- Suggested shot list (about 4:30):
  1. **0:00–0:40** Problem. The landing page at counterbook.xyz/about: LPs lose to stale prices, then end up skewed.
  2. **0:40–1:30** How it works. Docs "How it works" and "Fee model" pages; credit Aven for in-block pricing.
  3. **1:30–3:30** Devnet app:
     - the market strip (live mirrored prices);
     - swaps in the terminal and the fee breakdown changing, with "matches the hook";
     - the curator changing the target weight 50% to 35% (Curator pane countdown);
     - `poke()` placing the maker order (Book leg and Orders panes, joined by cloid), then the fill;
     - inventory back toward target;
     - a redemption with an async claim.
  4. **3:30–4:10** Proof. `forge test` (170 passing), coverage, the audit regression tests, `Quoter.t.sol`.
  5. **4:10–4:30** Limits stated plainly: not deployed on-chain, why, and v1 venues.
- Upload to YouTube or Loom, add the link to the README and the submission. Keep it public or unlisted, accessible to judges.

**2. Final submission form (owner: the user)**

- Submission type: Uniswap Hook Incubator (UHI). Cohort: UHI11 (the user's own cohort).
- Repo link: https://github.com/kunal-drall/counterbook, branch `main`. Video link.
- Partner integrations: none. The README already says "No partner integrations". Do not select any partner.
- The description must say there is no on-chain deployment and point to `pnpm devnet`.

**3. Push the CI workflow: DONE (2026-12-01, commit 934455c; first run green)**

- `.github/workflows/ci.yml` exists locally but untracked. GitHub rejected it because the `gh` OAuth token lacks the `workflow` scope.
- The user runs `gh auth refresh -h github.com -s workflow`. Then:

  ```bash
  git add .github/workflows/ci.yml
  git commit -m "Add CI: forge build and test, SDK tests, web lint, typecheck and build"
  git push
  ```

- Acceptance: the Actions run is green. The job checks out submodules, needs Foundry and pnpm, and runs `pnpm install --frozen-lockfile`.

**4. Final README and site pass (owner: any agent)**

- Add the video link to the README.
- Add 2–3 curated devnet screenshots to `docs/design/`. The capture output in `tools/local-devnet/.state/screenshots/` is gitignored, so copy the chosen files.
- Re-run the production QA from the box below.
- Acceptance: every link in the README resolves; no claim on the site contradicts "not deployed on any chain".

> **Production QA:** load app.counterbook.xyz, counterbook.xyz/about, /docs and /docs/fee-model at 1440 and 390 px. Expect zero console errors, no horizontal scroll, the app defaulting to mainnet with "Vault not deployed on mainnet", and no devnet UI in production.

### P1: valuable if time allows before the deadline

**5. Read-only fork test against real precompiles: DONE (commit 3ec03ad, `test/fork/HyperCoreLive.t.sol`; opt in with `HYPERCORE_LIVE=true`)**

- Use `vm.rpc("eth_call", ...)` against `https://rpc.hyperliquid.xyz/evm` to read `0x080e`, `0x0807` and `0x0808`.
- Assert that `HyperCoreReader` decodes the same values the SDK's `readMarketSnapshot` returns.
- This closes the auditor's "no fork test against real precompiles" gap. Mark it skipped without an RPC.

**6. Docs consistency pass: DONE (commit 9d887f5)**

Check the Integrate, Rebalancing and Contracts pages against the post-audit code:

- `quoteDeposit` and proportional deposits;
- cancel reason 4 (retry);
- `liveOrder` kept until `hold == 0`;
- partial claims;
- `SweepCooldown`;
- the new `Bounds` caps.

**7. Pitch deck: DONE (commit 8db07b2). Live at counterbook.xyz/pitch; PDF export at docs/pitch/counterbook-pitch.pdf**

Optional. Use the BRAND notes in `docs/internal/` (local) for the positioning.

### P2: after the hookathon (v1)

**8. On-chain deployment**

1. Fund the deployer.
2. `node tools/hl-actions/big-blocks.mjs --account <keystore> --password-file <file> [--mainnet]`. Each deploy transaction needs 5–8M gas, over the 3M small-block limit.
3. `forge script script/Deploy.s.sol:DeployTestnet|DeployMainnet --broadcast --skip-simulation --account ... --password-file ...`
4. `python3 -I script/record-deployment.py <chainId>`.
5. Activate the CoreAgent on HyperCore with at least 1 USDC (`coreAccountActive()` must be true).
6. Seed proportionally, `sweep()`, `recenter()`.
7. Commit both deployment records: `contracts/deployments/<id>.json` and `packages/sdk/src/deployments/<id>.json`. The app and landing page light up from them.

A mainnet demo with real orders needs about $105 or more of vault NAV. After seeding, the curator should `setDepositsPaused(true)` until a professional audit.

**9. Venue adapters (see `/docs/venues`)**

- Elysium, once its HyperCore upgrade ships.
- Then same-EVM books such as Hanji on Base and Kuru on Monad, with a Chainlink Data Streams or Pyth Pro guard on the book price.
- New agent and reader contracts. The fee function, NAV and curation stay unchanged.

**10. Product roadmap**

- vault factory and multiple curators;
- lending idle HyperCore float (CoreWriter action 15, behind its own bounds);
- bounties for permissionless maintenance calls;
- aggregator integrations (KyberSwap, 0x, LI.FI);
- emergency exit and performance-fee equalisation;
- a professional audit before outside deposits.

## 8. Rules for whoever takes over

- **Read `AGENTS.md`.** No fabricated data anywhere: every number in the UI comes from a live read or a recorded on-chain event, and missing data gets an explicit state. No unverified claims ("first", "eliminates LVR", "zero keepers", "zero fees", "risk-free"). No emojis. Credit prior art: Aven, hyper-evm-lib, OpenZeppelin uniswap-hooks, Bunni v2.
- **Commits are authored as `kunal-drall` only.** Do not add `Co-Authored-By` or any other attribution trailer. This is the user's explicit instruction.
- **Pushing to `main` deploys production** on Vercel. Run the verification commands in section 3 before pushing.
- **Never put private keys in files, logs or arguments.** Deploys use a Foundry keystore (`--account`) with a password file, or a hardware wallet.
- **Interfaces are the ABI contract.** `contracts/src/interfaces/` may be extended, never renamed or reduced. After any change, run `forge build` and then `pnpm --filter @counterbook/sdk gen:abis`, which also merges custom errors from the implementation artifacts.
- **Keep the fee port in lockstep.** If `FeeMath` changes, regenerate `contracts/test/vectors/fee_vectors.json` with `gen_fee_vectors.py`, and the SDK test must still match every vector.
- **Next.js 16 differs from older versions.** Read `node_modules/next/dist/docs/` before using a Next API. Middleware is `src/proxy.ts`.
- **Parallel builds.** Build with `NEXT_DIST_DIR=.next-<name>` and revert the per-run include lines Next adds to `apps/web/tsconfig.json` before committing.
