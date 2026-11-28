# Counterbook: system architecture (v0)

Companion to `PROTOCOL_DESIGN.md` (mechanism).

## 1. Who uses it and what they already run

| User | Their stack today | What we meet them with |
|---|---|---|
| Depositors (HYPE / kHYPE holders) | Rabby or MetaMask on HyperEVM (chain 999), app.hyperliquid.xyz | Injected wallets via EIP-6963 discovery (no custom wallet or extra SDK); native HYPE deposits; the same chain and explorer they already use |
| Curators | Multisig (Safe on HyperEVM), dashboards | Curator actions are plain contract calls, and every parameter is visible on-chain |
| Routers / aggregators / liquidators | viem / ethers, Uniswap v4 Quoter and Universal Router on 999 | A standard v4 dynamic-fee pool on Uniswap's own PoolManager; `quoteFee` view; nothing custom to integrate |
| Judges / auditors | GitHub, Foundry, block explorer | `forge test`, live tx hashes, events that are easy to recompute |

## 2. System

```
                 +----------------------- HyperEVM (999) -----------------------+
 wallets ------> |  Uniswap v4 PoolManager 0x12D4...6B1F                         |
 routers ------> |     ^  beforeSwap / afterSwap                                 |
                 |  CounterbookHook --reads--> precompiles 0x801 0x807 0x80e 0x810|
                 |     |  placeMaker / cancel                                    |
                 |  CoreAgent --sendRawAction--> CoreWriter 0x3333...3333        |
                 |  CounterbookVault (ERC-20 shares, position, NAV, curator)     |
                 +------------------------------|--------------------------------+
                                                | delayed a few seconds
                 +----------------------- HyperCore ----------------------------+
                 |  spot order book HYPE/USDC (@107), CoreAgent's spot balances  |
                 +---------------------------------------------------------------+
                         ^ info API / WebSocket (orders, fills, book)
 apps/web  ------ viem eth_call (precompiles, vault views, events) ------^
```

## 3. Repository

```
counterbook/
  contracts/            Foundry. Solidity 0.8.26, cancun. src/, test/, script/, deployments/
    src/interfaces/     Frontend contract (ABI source of truth): ICounterbookVault, ICounterbookHook, ICoreAgent, CounterbookTypes
  packages/sdk/         @counterbook/sdk. TypeScript, viem. Constants, precompile codecs, unit math,
                        fee function (bit-exact port of FeeMath.sol), CoreWriter codec, HyperCore info client, ABIs
  apps/web/             Next.js 16 (App Router, Turbopack), React 19, Tailwind v4
    src/app/(app)/      app.counterbook.xyz: the terminal
    src/app/(site)/     counterbook.xyz/about: landing
    src/app/(docs)/     counterbook.xyz/docs: Fumadocs
    src/proxy.ts        host routing (Next 16 "proxy", formerly middleware)
    src/styles/         tokens.css (brand primitives shared by all surfaces)
    content/docs/       MDX for the docs
  docs/                 design documents (not the website)
```

## 4. Tech stack and why

| Layer | Choice | Reason |
|---|---|---|
| Contracts | Foundry 1.9, Solidity 0.8.26, OpenZeppelin `uniswap-hooks` (BaseHook), v4-core/periphery via uniswap-hooks, `hyper-evm-lib` (test simulator only) | Matches Uniswap's deployed v4 on 999; OZ's audited hook base; our own non-reverting precompile reader on the swap path |
| Chain access | viem 2 | Raw `eth_call` with no selector for precompiles; typed ABIs from `contracts/out` |
| Wallet | wagmi 3 + injected connector with EIP-6963 discovery | What HyperEVM users have (Rabby, MetaMask); no third-party SDKs or keys |
| Data cache | TanStack Query 5 | Polling per block (~1 s); request deduplication |
| HyperCore data | Hyperliquid info API (REST) + WebSocket | openOrders / userFills / orderStatus for the CoreAgent address; l2Book |
| Charts | lightweight-charts 5 | Trading-grade time series (pool price vs book mid, fee) |
| Motion | GSAP 3 (+ ScrollTrigger), Lenis, Motion | Landing scroll choreography; UI micro-interactions |
| 3D / shaders | three + @react-three/fiber (landing only, lazy-loaded) | Only where it explains the mechanism |
| Docs | Fumadocs (core/ui/mdx), KaTeX, Mermaid | Lives inside the same Next app under /docs |
| Hosting | Vercel, one project, two domains | Host-based routing in `proxy.ts` |
| QA | Playwright, Vitest, forge test | E2E on the deployed URL; SDK unit tests; contract tests |

## 5. Domains and routing (one Vercel project)

| Host | Path | Result |
|---|---|---|
| `counterbook.xyz`, `www.counterbook.xyz` | `/` | 308 redirect to `https://app.counterbook.xyz/` |
| `counterbook.xyz` | `/docs/**` | Docs |
| `counterbook.xyz` | `/about` | Landing (`/landing` redirects with 308 to `/about`) |
| `counterbook.xyz` | any other page path | 308 redirect to `https://app.counterbook.xyz/<path>` |
| `app.counterbook.xyz` | `/docs/**`, `/about`, `/landing` | 308 redirect to `https://counterbook.xyz/<path>` |
| `app.counterbook.xyz` | everything else | App |
| localhost, `*.vercel.app` | everything | Served directly (`/`, `/about`, `/docs`) for development and previews |

Static assets, `/_next/*`, `/api/*` and files with extensions are never redirected. Hosts come from `NEXT_PUBLIC_ROOT_HOST` (default `counterbook.xyz`) and `NEXT_PUBLIC_APP_HOST` (default `app.counterbook.xyz`).

## 6. Data flow in the app

1. **Every block (~1 s):** the app makes one `eth_call` multicall, or a server route that batches it:
   - BBO `0x80e`, oracle `0x807`
   - pool `slot0` via StateView
   - `vault.nav()`, `hook.quoteFee(true/false)`, `hook.liveOrder()`
2. **Every 2 s, or on a WebSocket push:** HyperCore `openOrders`, `userFills` and `spotClearinghouseState` for the CoreAgent address.
3. **Events:** `getLogs` over recent blocks for `SwapPriced`, `MakerOrderPlaced`, `Deposited`, `Redeemed`, `Recentered`, `Swept`, `Crystallized`, paginated in ranges the RPC accepts.
4. **Before deployment:** the app runs on live HyperCore data alone and shows the vault as "not deployed" with the deploy checklist. It never shows invented numbers.

## 7. Environments

| Name | Chain | v4 PoolManager | Use |
|---|---|---|---|
| local | anvil, plus mocks etched at the precompile addresses | deployed by the test | Unit, fuzz and invariant tests |
| fork | 999 fork + hyper-evm-lib CoreSimulatorLib | `0x12D4…6B1F` | Integration tests |
| testnet | 998 | our own (BUSL allows non-production use) | Rehearsal |
| mainnet | 999 | `0x12D4…6B1F` (Uniswap's, listed in Uniswap docs) | The submission's live proof |

## 8. Order of work

1. Contracts + tests: the binary qualification and 15% Functionality.
2. SDK: fee port, codecs, HyperCore client.
3. App terminal, using live data.
4. Docs.
5. Landing.
6. Deploy to Vercel, then mainnet contracts once a funded deployer key exists.
7. Live order proof.
8. QA.
9. Video.

v1 items (vault factory, idle-float lending, Elysium adapter) start only after v0 is shipped and verified.
