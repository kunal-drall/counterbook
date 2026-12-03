# Local devnet

The whole Counterbook stack on your machine: the real contracts from `contracts/src` on a local anvil
chain, HyperCore's precompiles and CoreWriter replaced by mocks, a simulated HyperCore exchange that
trades against the **live mainnet HYPE/USDC book**, and the web app pointed at all of it. It runs the
deployed-state code paths of the app and SDK end to end without any public deployment or funds.

Nothing here is a deployment on a public network. The only public endpoints it touches are read-only:
the HyperEVM mainnet RPC (precompile reads for the price mirror) and the HyperCore info API (the L2
book, candles).

## One command

```sh
git submodule update --init --recursive
pnpm install
pnpm devnet
```

Prerequisites: Node 22 (22.18 or later; type stripping and `module.registerHooks`), pnpm 10,
Foundry (forge and anvil 1.x), and free ports 8545, 8547 and 3105. Network access to
`rpc.hyperliquid.xyz` and `api.hyperliquid.xyz`.

`pnpm devnet` then:

1. Builds `contracts/src` (`forge build src`) and regenerates the SDK ABIs from it
   (`pnpm --filter @counterbook/sdk gen:abis`), so the app and scripts always match the contracts
   being deployed. Nothing is deployed from cached bytecode.
2. Starts anvil on `127.0.0.1:8545`: chain id 999, 1 s blocks, 100M block gas, `cancun`.
3. Runs `contracts/Devnet.s.sol` with anvil's first dev account (`--unlocked`; anvil signs, no key is
   passed anywhere). It compiles the current contracts and deploys the HyperCore mocks, a Uniswap v4
   PoolManager and StateView, the hook (mined CREATE2 address), the vault (which deploys its
   CoreAgent), wires them, initializes the pool at the live reference price, and deploys a
   `PoolSwapTest` router. The mocks' code is then copied to the addresses the contracts call
   (`anvil_setCode`), and Multicall3 is put at its canonical address.
4. Starts `hypercore.mjs`: the price mirror, the HyperCore simulator and its info API on `:8547`.
5. Starts the app (`next dev -p 3105`, `NEXT_DIST_DIR=.next-devnet`) with the dev-only overrides.
6. Runs the scenario (below), then keeps everything running: open http://localhost:3105.

Ctrl-C stops every process it started. Flags: `--no-app`, `--no-scenario`, `--exit` (stop after the
scenario), `--capture` (Playwright screenshots after the scenario), `--step` (run the scenario one beat
at a time, see below), `--fresh` (see below), `--bake` (for the hosted devnet image: deploy and seed as
`--fresh` does, without the app, then write the chain state, simulator state and record to
`.state/baked` and exit). With the devnet up: `pnpm devnet:scenario` runs the
walkthrough again, `pnpm devnet:capture` takes the screenshots.

### Recording: `--fresh` and `--step`

`docs/DEMO_RECORDING.md` is the full recording guide. In short:

- `pnpm devnet --fresh` makes every take start from the same point. It stops whatever a previous devnet
  left behind (another `devnet.mjs`, stray scenario, capture or simulator scripts, and anvil, node or
  `next dev` listening on 8545 / 8547 / 3105; it names each process it stops and refuses to touch anything
  else), checks the ports again, starts everything, activates the CoreAgent and seeds the vault
  (`scenario.mjs --seed-only`), then prints **Ready to record** with the URL and keeps running. No demo
  swaps have run and no order is live.
- `pnpm devnet:scenario --step` (in a second terminal) runs the walkthrough one beat at a time: before
  each beat it prints one plain line about what is about to happen on screen and waits for Enter. It skips
  the seed when the vault is already seeded. Ctrl-D runs the rest without pausing, so
  `yes '' | pnpm devnet:scenario --step` runs straight through.
- `pnpm devnet --fresh --step` does both in one terminal. `pnpm devnet --step` runs the normal start with
  the scenario in step mode.

Without these flags nothing changes. Without `--fresh`, a busy port stops the start with the process
that holds it and a pointer to `--fresh`. The check also catches a stale `next dev` on the IPv6 wildcard,
which a plain bind test on 127.0.0.1 misses on macOS. Missed, it would keep serving the previous chain's
deployment at http://localhost:3105.

A start takes two to four minutes: `forge build src` (a minute or two on a fresh clone, cached
afterwards), ~40 s for the deploy script to compile the contracts again with `via_ir` (forge doesn't
cache a script that lives outside `contracts/`), ~30-60 s for the first `next dev` compile. The scenario
then takes about three minutes, most of it the curator delay and the order's lifetime.

## Why chain id 999

The devnet is shaped like HyperEVM mainnet so the mainnet mandate applies unchanged: spot pair 107,
spot asset 10107, perp 159, HYPE Core token 150, USDC at `0xb883...630f`, CoreDepositWallet at
`0x6B9E...0A24`, mainnet Params, HookConfig, VaultConfig and caps. The SDK's chain-999 constants, the
app's mainnet code paths and the mirrored mainnet book all line up, and the fee caps fit the real book
(a testnet-shaped devnet would need the testnet's wide caps for a book it doesn't mirror).

The cost of reusing 999 is that a wallet identifies chains by id. A browser wallet configured for
HyperEVM mainnet would send "devnet" transactions to mainnet, to addresses that only exist locally.
So with the devnet overrides on, the app checks the connected wallet's own RPC before any write (genesis
block hash and vault code must match the devnet) and blocks writes otherwise. To use a real browser
wallet, point its chain 999 RPC at `http://127.0.0.1:8545` in a separate browser profile; the
screenshot script injects its own EIP-1193 wallet instead.

## What is mocked, and how

| Address | What | Source |
|---|---|---|
| `0x...0801` spotBalance, `0x...0807` oraclePx, `0x...0808` spotPx, `0x...080e` bbo, `0x...0810` coreUserExists | Precompile mocks: raw `abi.encode` input with no selector, same return layouts | `contracts/test/utils/Mocks.sol` (`SpotBalanceMock`, `PxMock`, `BboMock`, `UserExistsMock`) |
| `0x2222...2222` | HYPE system address; records native HYPE sent to it | `HypeSystemMock` (Mocks.sol) |
| `0xb883...630f` | USDC, 6 decimals, freely mintable | `MockUSDC` (Mocks.sol) |
| `0x6B9E...0A24` | Circle CoreDepositWallet: `deposit(amount, dex)` pulls USDC and records it | `MockCoreDepositWallet` (Mocks.sol) |
| `0x3333...3333` | CoreWriter: `sendRawAction(bytes)` emits `RawAction(address indexed user, bytes data)` after spending ~25k gas | `contracts/DevnetCoreWriter.sol` |
| `0xcA11...CA11` | Multicall3 (viem and wagmi multicall target) | canonical bytecode shipped in the workspace's viem |

`DevnetCoreWriter` replaces Mocks.sol's `MockCoreWriter` for one reason: that mock pauses forge's gas
metering through the cheatcode address (absent on anvil) and records actions in storage, about 240k
gas per order, which would exceed the hook's 200k `AGENT_GAS` stipend and make every order fail
silently. The real CoreWriter only emits a log; so does this one.

Precompile values live in the mocks' storage (layouts checked with `forge inspect ... storageLayout`)
and are written with `anvil_setStorageAt`, so the mirror and the simulator never send transactions.

## Price mirror

Every second (`MIRROR_INTERVAL_MS`), `hypercore.mjs` reads the real mainnet precompiles `bbo(10107)`,
`oraclePx(159)` and `spotPx(107)` from `https://rpc.hyperliquid.xyz/evm` with `@counterbook/sdk`'s
`readMarketSnapshot` (one batched request) and writes them into the local mocks. Every fee, NAV, guard
and order on the devnet therefore sees the live mainnet book. If the RPC refuses a read (rate limit,
outage) it falls back to the same HyperCore state through the info API (l2Book top of book, perp
`oraclePx`) and says so in the log; on repeated failures it keeps the last value and backs off.

## Simulated HyperCore

`hypercore.mjs` watches the local CoreWriter's `RawAction` logs, decodes them with the SDK's
`decodeCoreAction`, and applies them `HYPERCORE_DELAY_BLOCKS` (default 2) blocks after the EVM block,
with Hyperliquid's semantics:

- **Limit order (action 1)** on `@107`: price on a valid tick, whole lots, at least 10 USDC notional,
  enough free balance, else rejected with Hyperliquid's status name. ALO that would cross the book on
  arrival is rejected silently. A resting order holds its funds (`hold` in `0x0801`) and fills, at its
  limit price, when the mirrored mainnet book crosses it. IOC (and the marketable part of a GTC) takes
  liquidity from the mirrored mainnet L2 book up to its limit. Fees: 0.040% maker, 0.070% taker
  (Hyperliquid's base tier), charged in the token received.
- **Cancel** by cloid (11) or oid (10) releases the hold.
- **Send asset (13)** to a token's system address is a HyperCore to HyperEVM transfer: it debits the
  Core balance and credits the sender's EVM address (native HYPE via `anvil_setBalance`, USDC by
  minting the mock token from a dev account). Non-HYPE transfers also charge 200k gas at the current
  base fee in HYPE on Core, and fail without that HYPE, as on Hyperliquid.
- **Spot send (6)** moves Core balances between accounts (used once, to activate the CoreAgent).
- **Bridging in**: native HYPE sent to `0x2222...2222` and USDC deposited through the
  CoreDepositWallet are credited to the sender's Core balance after the same delay.
- **Accounts**: `coreUserExists` (`0x0810`) turns true when an address first receives a Core asset;
  actions from an account that doesn't exist are ignored ("unactivated accounts cannot send CoreWriter
  actions").

Not modelled: queue priority and partial fills of resting orders (a crossed order fills in full),
perp dexes and sub-accounts, the account-creation fee, rate limits and fee tiers.

Its info API (`http://127.0.0.1:8547/info`) answers `openOrders`, `frontendOpenOrders`,
`userFills`, `orderStatus`, `historicalOrders` and `spotClearinghouseState` for the simulated
accounts, and `l2Book` for `@107` as the mainnet book with the simulated resting orders merged in
(what HyperCore itself would show). Everything else is proxied to the mainnet info API.
`GET /devnet/state` dumps the simulator state. Simulated fills carry ids like `devnet-sim-fill-3`
instead of L1 hashes, since there is no L1 transaction.

## Deployment differences (all local-only)

The deploy follows `contracts/script/Deploy.s.sol` (`DeployBase.run`) with `DeployConfig`'s mainnet
mandate, Params, HookConfig and VaultConfig. It differs in three ways, all visible on chain:

- It deploys its own PoolManager and StateView (anvil has no Uniswap), like `DeployTestnet`.
- Bounds are `mainnetBounds()` with `paramDelayBlocks = 30` and `crystallizeEveryBlocks = 60`
  (`DEVNET_PARAM_DELAY_BLOCKS`, `DEVNET_CRYSTALLIZE_EVERY_BLOCKS`) so a strategy change and a
  crystallization fit in a demo. Mainnet's 86,400 blocks are unchanged in `DeployConfig`.
- Roles are anvil dev accounts: 0 deployer, 1 curator, 2 protocol fee recipient, 3 depositor
  (alice), 4 trader and keeper, 5 the screenshot wallet, 9 the simulator's USDC minter.

## Deployment record and app overrides

The record is written to `packages/sdk/src/deployments/local.json` (gitignored). The committed
deployment files (`packages/sdk/src/deployments/998.json`, `999.json`, `contracts/deployments/`) are
never written: the deploy script writes only `local.json`, forge's broadcast and cache output go to
`tools/local-devnet/.state/`, and `devnet.mjs` compares `git status` of those paths with the state at
startup after deploying and after the scenario, restores the two tracked SDK files if the run changed
them, and reports anything else.

The app and SDK read the record through dev-only, off-by-default environment variables
(`packages/sdk/src/devnet.ts`):

| Variable | Effect |
|---|---|
| `NEXT_PUBLIC_LOCAL_DEVNET=1` | turns the overrides on; without it the SDK and app behave exactly as in production |
| `NEXT_PUBLIC_LOCAL_DEVNET_DEPLOYMENT` | the record (JSON); `getDeployment` and `getNetworkConfig` return it for its chain id, with `v4` from its `uniswap` field |
| `NEXT_PUBLIC_RPC_URL_999` | the anvil RPC for chain 999, for the browser, `/api/snapshot` and wagmi |
| `NEXT_PUBLIC_HL_INFO_URL_999` | the simulator's info API |

The record is passed in an environment variable rather than imported, so a fresh clone without
`local.json` builds. With the overrides on, the app shows a "Local devnet" banner and badge on every
screen, labels chain 999 "Devnet" instead of "Mainnet", drops explorer links (local transactions are
on no explorer), reads the book from the simulator, and checks the wallet's RPC before writes.
`devnet.mjs` passes these variables to `next dev` only; nothing is written to an `.env` file.

The deposit, redeem and claim forms work against the devnet like they would on a live deployment:
deposits pair the typed side with the other token through `quoteDeposit` (deposits are proportional to
the vault's net composition), redemptions show the exact amounts from a simulated `redeem` and derive
their minimums from it, and claims show what is payable now when only part of a claim is on HyperEVM.

`devnet.mjs` writes the exact variables it used to `.state/app.env.json`, for running `next dev` by hand
against a devnet started with `--no-app`.

## The scenario

`scenario.mjs` (run by `pnpm devnet`, again with `pnpm devnet:scenario`) is the screen-recorded
walkthrough. Every step is a transaction; it prints the hash and the decoded state (NAV by leg, skew,
`liveOrder`, `quoteFee` both ways with the fee terms recomputed by the SDK's `computeFee`):

0. Deployment addresses, the mirrored market, the local-only bounds; faucet USDC for the dev accounts.
1. Activate the CoreAgent (runbook step 6): the deployer bridges 2 USDC to its own Core account
   through the CoreDepositWallet and spot-sends 1 USDC to the CoreAgent with CoreWriter action 6.
2. Seed: about 5,000 USDC of value at the target weight (the first deposit sets the composition;
   2% of NAV per order clears HyperCore's 10 USDC minimum), `sweep()` 20% to HyperCore, `recenter()`.
   Then a second deposit offering more HYPE than the vault's mix needs: `quoteDeposit` shows what is
   taken, and the unused HYPE comes back.
3. Swaps both ways through the PoolSwapTest router: each swap's `SwapPriced.fee` equals the
   PoolManager `Swap.fee` and the SDK's `verifySwapPriced`; the gap term moves to whichever side is
   toxic; an arbitrage swap back to the book pays it.
4. Curator strategy migration: `proposeParams` with target weight 50% to 35% (and hard band 20%, so
   the rebalance stays a maker order), early activation reverts, countdown, `activateParams`. The
   vault is now about 15% long HYPE: sells pay the skew term, buys get a discount.
5. `poke()`: the hook places an ALO two ticks behind the touch through CoreWriter; HyperCore rests it
   two blocks later; it fills when the mirrored book crosses it, or the hook cancels it on TTL. If the
   book moved through the price before HyperCore ran the order, the ALO is rejected silently; the scenario
   then waits out the cooldown and pokes again (the hook sees `hold == 0`, clears the record and posts a
   fresh order), up to five times. The
   hook never hears back from HyperCore: the next poke infers the outcome from balances (hold released)
   and clears its record.
6. Redemption: pool leg and idle paid at once, the book-leg share as an async claim; `sweep()` brings
   it back with action 13; `claim()`.
7. `crystallize()`: the performance fee against the HODL benchmark.

## Screenshots

`pnpm devnet:capture` (Playwright, chromium, `@playwright/test` from `apps/web`) first poke the hook
so a vault order rests on the simulated book and has the curator propose a change (for the pending
countdown), then captures every panel at 1440 px and every mobile view at 390 px, and drives deposit,
redeem and claim through the forms with an injected EIP-1193 wallet backed by anvil dev account 5.
Output: `tools/local-devnet/.state/screenshots/`.

## Files

| File | What |
|---|---|
| `devnet.mjs` | the one command: preflight, build, anvil, deploy, mocks, simulator, app, scenario |
| `contracts/Devnet.s.sol`, `contracts/DevnetCoreWriter.sol` | deploy script and the CoreWriter stand-in (compiled with `contracts/` as the project root) |
| `hypercore.mjs` | price mirror, HyperCore simulator, info API |
| `scenario.mjs` | the walkthrough |
| `capture.mjs` | Playwright screenshots (on failure: `FAILED.png` and the position ticket's text) |
| `hosted.mjs`, `lib/gateway.mjs` | the hosted, read-only devnet (`deploy/railway/Dockerfile`): starts the chain baked by `devnet.mjs --bake`, the simulator and `next start`, replays the walkthrough on a loop (reverting to the post-seed snapshot between runs), and serves everything through one public gateway (read-only JSON-RPC allowlist at `/rpc`, info API at `/hl/info`, per-IP rate limits) |
| `lib/procs.mjs` | port checks and the `--fresh` cleanup of leftover devnet processes |
| `lib/register.mjs` | Node module hooks that load `@counterbook/sdk` from its TypeScript source |
| `lib/common.mjs`, `lib/chain.mjs`, `lib/mirror.mjs` | shared constants, viem clients, the mirror |
| `.state/` (gitignored) | compiler output, broadcast files, logs (`anvil.log`, `hypercore.log`, `app.log`, ...), simulator state, screenshots |

## Troubleshooting

- **Port in use**: a previous devnet is still running, or something else holds 8545 / 8547 / 3105. The
  message names the process; `pnpm devnet --fresh` stops leftover devnet processes and starts clean.
- **`cannot read the mainnet HyperCore market`**: the mirror needs `rpc.hyperliquid.xyz` or
  `api.hyperliquid.xyz`. Set `MAINNET_RPC_URL` to another HyperEVM mainnet RPC if you have one.
- **The order neither fills nor stays**: fills need the mainnet book to move through the order's price
  within its 30-block lifetime; otherwise the scenario shows the TTL cancel instead. Both are expected.
- **Logs**: `tools/local-devnet/.state/hypercore.log` has every simulated action, fill and transfer.
