# Counterbook

One inventory. Two venues.

Counterbook is a curated Uniswap v4 vault on HyperEVM. It holds one inventory across a Uniswap v4 pool position and a float on Hyperliquid's HyperCore spot order book. Each swap is priced from the order book read in the same block, and when flow skews the vault, it rebalances by posting maker orders on HyperCore through CoreWriter. NAV and the curator's performance fee are computed on-chain.

Status: built for the Uniswap Hook Incubator (UHI11) hookathon. The contracts are **not deployed on any chain**. They have 130 Foundry tests and one independent review (findings fixed; see `contracts/README.md`). The app, docs and landing page are live at [counterbook.xyz](https://counterbook.xyz) and show live HyperCore data with an explicit "not deployed" state.

## Run the whole stack locally

One command starts a local chain with the HyperCore precompiles mocked and fed real HyperEVM mainnet prices every second, a simulated HyperCore exchange, the real contracts, a scripted scenario and the app:

```bash
git clone --recurse-submodules https://github.com/kunal-drall/counterbook && cd counterbook
pnpm install
pnpm devnet          # app at http://localhost:3105, labelled "Local devnet"
```

The scenario seeds the vault, funds the book leg, runs swaps and shows the fee changing with gap, spread and skew. The curator then moves the target weight from 50% to 35%, the hook posts a maker order on the simulated book, and it fills. It finishes with a redemption, an async claim and the performance fee. Requires Node 22.18+, pnpm 10 and Foundry. Details: [tools/local-devnet/README.md](tools/local-devnet/README.md).

## Repository

| Path | What |
|---|---|
| `contracts/` | Foundry project: hook, vault, CoreAgent, libraries, tests, deploy scripts |
| `packages/sdk/` | TypeScript SDK: HyperCore precompile reads, fee math, CoreWriter codec, ABIs |
| `apps/web/` | Next.js app: terminal (app.counterbook.xyz), landing (/about), docs (/docs) |
| `tools/local-devnet/` | One-command local stack: anvil, precompile mocks fed live prices, simulated HyperCore, scenario |
| `docs/` | Protocol design and architecture |

Start with [docs/PROTOCOL_DESIGN.md](docs/PROTOCOL_DESIGN.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Project status, history, decisions and remaining work are in [docs/HANDOFF.md](docs/HANDOFF.md).

## Partner integrations

No partner integrations.

## Credits

Built on Uniswap v4 and OpenZeppelin's uniswap-hooks. Uses hyper-evm-lib for HyperCore simulation in tests. The idea of pricing fees from Hyperliquid's in-block market data was shown by [Aven](https://github.com/SATISH-JALAN/Aven); Counterbook builds the curation and inventory layer on top of that idea.
