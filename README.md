# Counterbook

One inventory. Two venues.

Counterbook is a curated Uniswap v4 vault on HyperEVM. It holds one inventory across a Uniswap v4 pool position and a float on Hyperliquid's HyperCore spot order book. Each swap is priced from the order book read in the same block, and when flow skews the vault, it rebalances by posting maker orders on HyperCore through CoreWriter. NAV and the curator's performance fee are computed on-chain.

Status: in active development for the Uniswap Hook Incubator (UHI11) hookathon. Not deployed yet.

## Repository

| Path | What |
|---|---|
| `contracts/` | Foundry project: hook, vault, CoreAgent, libraries, tests, deploy scripts |
| `packages/sdk/` | TypeScript SDK: HyperCore precompile reads, fee math, CoreWriter codec, ABIs |
| `apps/web/` | Next.js app: terminal (app.counterbook.xyz), landing (/about), docs (/docs) |
| `docs/` | Protocol design and architecture |

Start with [docs/PROTOCOL_DESIGN.md](docs/PROTOCOL_DESIGN.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Partner integrations

No partner integrations.

## Credits

Built on Uniswap v4 and OpenZeppelin's uniswap-hooks. Uses hyper-evm-lib for HyperCore simulation in tests. The idea of pricing fees from Hyperliquid's in-block market data was shown by [Aven](https://github.com/SATISH-JALAN/Aven); Counterbook builds the curation and inventory layer on top of that idea.
