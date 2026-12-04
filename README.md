# Counterbook

One inventory. Two venues.

Counterbook is a curated Uniswap v4 vault on HyperEVM. It holds one inventory across a Uniswap v4 pool position and a float on Hyperliquid's HyperCore spot order book. Each swap is priced from the order book read in the same block, and when flow skews the vault, it rebalances by posting maker orders on HyperCore through CoreWriter. NAV and the curator's performance fee are computed on-chain, and the curator role, the only privileged key, can be held by a post-quantum hash-based key verified on-chain.

Demo video (4:55, narrated by the author): https://youtu.be/G2lWoIGruzU

## Status

Built for the Uniswap Hook Incubator (UHI11) hookathon, theme "Active Management and Curation".

- **Not deployed on any chain.** HyperEVM testnet funds could not be obtained, and a mainnet deployment was declined: a real maker order needs a vault of about 105 USDC or more (one order is at most 10% of NAV, and HyperCore's minimum order is 10 USDC). The local devnet below is the demo.
- **170 Foundry tests**: unit, integration, fuzz, invariant (with `fail_on_revert`), the review's regression tests, Uniswap V4Quoter tests, and 37 for the post-quantum curator (including a test vector shared with the TypeScript signer).
- **Coverage**: 97.28% of lines and 80.81% of branches in `src/`, measured with `forge coverage --ir-minimum`. This excludes `HashSig`'s inline-assembly verifier, which forge coverage can't instrument; it is fuzzed against a plain-Solidity reference and checked against the shared test vector.
- **One independent review**, not a professional audit: 1 high, 3 medium, 3 low and 6 informational findings. Ten proofs of concept were reproduced; every finding is fixed except one informational item that is a documented limit, and the proofs of concept are kept as regression tests. See the [Audit section of contracts/README.md](contracts/README.md#audit).
- **Live site**: [app.counterbook.xyz](https://app.counterbook.xyz) shows live HyperCore data with an explicit "not deployed" state; [docs](https://counterbook.xyz/docs) and [landing page](https://counterbook.xyz/about) on counterbook.xyz.

## How it works

- **Pricing.** The hook prices every swap from HyperCore's best bid and offer, read through a precompile in the same block. The fee is a base rate plus the pool's gap to the book, the book's spread, and the vault's inventory skew. See [Fee model](https://counterbook.xyz/docs/fee-model).
- **Rebalancing.** When flow skews the vault, the hook posts a maker order on HyperCore through CoreWriter instead of swapping through an AMM. Order outcomes are inferred from HyperCore balances, because CoreWriter returns nothing. See [Rebalancing](https://counterbook.xyz/docs/rebalancing).
- **Curation.** NAV is computed on-chain across both venues. A curator sets parameters within immutable bounds and behind a delay, and earns a performance fee only on outperformance against holding the assets (high-water mark). See [Curation](https://counterbook.xyz/docs/curation).
- **Post-quantum curator.** The curator is the only privileged key in the system: prices are read in-block, the HyperCore account is driven by contract code, and anyone can call `poke`. `PostQuantumCurator` can hold the role and acts only on a hash-based one-time signature verified on-chain (WOTS+ in a Merkle tree over keccak-256, the XMSS/LMS family). Its security rests on keccak-256 alone, it has an optional hybrid mode that also requires an ECDSA operator, and the hook and vault are unchanged. It protects curator authority only; depositors' wallets still use ECDSA. See [Post-quantum curator](https://counterbook.xyz/docs/post-quantum) and the byte-exact [spec](docs/spec/hashsig.md).

## Screenshots

From the local devnet (`pnpm devnet --exit --capture`). The contracts run on a local anvil chain against simulated HyperCore, with prices mirrored from the HyperEVM mainnet precompiles; the app labels this throughout.

![The Counterbook terminal on the local devnet: book mid and spread, book versus pool chart, the simulated HyperCore book, the deposit form, the fee pane and NAV by leg](docs/design/devnet/terminal-1440.png)

![Book leg orders pane: the hook's sell order filled as a maker on the simulated HyperCore book, inferred from balances](docs/design/devnet/orders-filled-maker-order.png)

![Pool swap fee pane: hook.quoteFee for both directions, broken into base, gap, spread and inventory terms](docs/design/devnet/swap-fee-breakdown.png)

## Watch it without installing

A read-only hosted copy of the local devnet runs at **[devnet.counterbook.xyz](https://devnet.counterbook.xyz)**. It shows the same contracts on an anvil chain, with HyperCore simulated and prices mirrored from HyperEVM mainnet. It replays the scripted walkthrough on a loop. It is not a live deployment, and it accepts no transactions.

## Run the whole stack locally

One command starts a local chain with the HyperCore precompiles mocked and fed real HyperEVM mainnet prices every second, a simulated HyperCore exchange, the real contracts, a scripted scenario and the app:

```bash
git clone --recurse-submodules https://github.com/kunal-drall/counterbook && cd counterbook
pnpm install
pnpm devnet          # app at http://localhost:3105, labelled "Local devnet"
```

The scenario activates the vault's HyperCore account, seeds the vault, funds the book leg, runs swaps and shows the fee changing with gap, spread and skew. The curator then moves the target weight from 50% to 35%, signed with a hash-based one-time key and verified on-chain by `PostQuantumCurator`; the hook posts a maker order on the simulated book, and it fills. It finishes with a redemption, an async claim and the performance fee.

`pnpm devnet --exit` stops after the scenario; `--capture` also writes screenshots to `tools/local-devnet/.state/screenshots/`. With the devnet running, `pnpm devnet:scenario` runs the walkthrough again. Requires Node 22.18+, pnpm 10 and Foundry 1.9. Details: [tools/local-devnet/README.md](tools/local-devnet/README.md).

## Test

```bash
# contracts
cd contracts
forge build --sizes && forge test        # 170 tests
FOUNDRY_PROFILE=ci forge test            # fuzz at 10,000 runs
forge coverage --ir-minimum --report summary --no-match-coverage "(test|script)/"
cd ..

# SDK
pnpm --filter @counterbook/sdk typecheck
pnpm --filter @counterbook/sdk test

# web (app, landing page and docs)
pnpm --filter web exec tsc --noEmit
pnpm --filter web lint
pnpm --filter web build
```

## Repository

| Path | What |
|---|---|
| `contracts/` | Foundry project. `src/`: `CounterbookHook`, `CounterbookVault`, `CoreAgent`, libraries, and `interfaces/` (the ABI contract). `test/`: the test suites. `script/`: deploy scripts and presets. [contracts/README.md](contracts/README.md) covers the architecture, action whitelist, invariants, audit table, deploy runbook and limitations. |
| `packages/sdk/` | `@counterbook/sdk`, TypeScript on viem: HyperCore precompile reads, a bit-exact port of the fee math, CoreWriter codec, HyperCore info and WebSocket client, ABIs, deployment records |
| `apps/web/` | Next.js app: terminal (app.counterbook.xyz), landing page (/about), docs (/docs) |
| `tools/local-devnet/` | `pnpm devnet`: anvil, precompile mocks fed live prices, simulated HyperCore, scenario, screenshots |
| `tools/hl-actions/` | HyperCore actions signed with a Foundry keystore through `cast` (big blocks toggle) |
| `docs/` | Protocol design, architecture, handoff, UI plans and curated screenshots |

Start with [docs/PROTOCOL_DESIGN.md](docs/PROTOCOL_DESIGN.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Project status, history, decisions and remaining work are in [docs/HANDOFF.md](docs/HANDOFF.md).

## Partner integrations

No partner integrations.

## Credits

- [Uniswap v4](https://github.com/Uniswap/v4-core) core and [periphery](https://github.com/Uniswap/v4-periphery): PoolManager, StateLibrary, LiquidityAmounts, HookMiner, StateView and the V4Quoter.
- [OpenZeppelin uniswap-hooks](https://github.com/OpenZeppelin/uniswap-hooks): `BaseHook`, which the Counterbook hook extends.
- [hyper-evm-lib](https://github.com/hyperliquid-dev/hyper-evm-lib) by Obsidian: the CoreWriter and CoreDepositWallet interfaces, and the CoreWriter encodings and bridge logic that `CoreAgent` and `VaultLib` mirror.
- [Aven](https://github.com/SATISH-JALAN/Aven): the idea of a v4 fee set from the in-block HyperCore price and of charging the gap between pool and book, and the recompute-the-fee-from-events verifier pattern. Counterbook builds the curation and inventory layer on top of that idea.
- [Bunni v2](https://github.com/Bunniapp/bunni-v2): reference design for hook-managed Uniswap v4 liquidity (no code reused).
