/**
 * Landing copy, links and addresses in one place.
 * Addresses come from @counterbook/sdk: contract addresses from the deployment record
 * (null until the deploy script writes it), system addresses from the SDK's verified constants.
 */
import { ADDRESSES, getDeployment, PRECOMPILES, type Deployment } from "@counterbook/sdk";

export const SITE_URL = "https://counterbook.xyz";
export const APP_URL = "https://app.counterbook.xyz";
export const DOCS_PATH = "/docs";

export const ONE_LINER = "Curated Uniswap v4 liquidity that rebalances as a maker on Hyperliquid’s order book.";

export type Beat = {
  id: string;
  rail: string;
  title: string;
  body: string;
  /** Optional secondary line under the body. */
  note?: string;
};

export const BEATS: Beat[] = [
  {
    id: "priced",
    rail: "Priced from the book",
    title: "Every swap is priced from the book.",
    body: "In the same block, the hook reads HyperCore’s best bid and ask. The fee is a base rate plus the pool’s gap to the book, the book’s spread, and the vault’s skew.",
    note: "The gap term builds on Aven’s in-block pricing.",
  },
  {
    id: "skew",
    rail: "Flow tips the vault",
    title: "Flow tips the vault.",
    body: "When traders sell HYPE into the pool, the vault ends up holding more HYPE than its target. Trades that add to the skew pay more. Trades that reduce it pay less.",
  },
  {
    id: "counterweight",
    rail: "The counterweight",
    title: "The book leg counters it.",
    body: "Past the curator’s band, the vault posts a maker order on HyperCore through CoreWriter. When it fills, net exposure is back on target, without trading through an AMM.",
    note: "Orders reach HyperCore a few seconds after the block, and fills are read from balances. The book is live; the vault\u2019s order is drawn, as the vault is not deployed yet.",
  },
  {
    id: "verify",
    rail: "Check the manager",
    title: "Anyone can check the manager.",
    body: "NAV is computed on-chain from both legs at the book mid. The curator is paid only on outperformance against holding the assets, and every fee can be recomputed from events and HyperCore data.",
    note: "The curator\u2019s own key can be post-quantum: PostQuantumCurator acts only on a hash-based signature verified on-chain.",
  },
];

export type Approach = {
  name: string;
  examples: { label: string; href: string }[];
  does: string;
  leaves: string;
  glyph: "tilted" | "elsewhere" | "margin" | "counterweight";
  ours?: boolean;
};

export const APPROACHES: Approach[] = [
  {
    name: "Fee-only hooks",
    examples: [{ label: "Aven", href: "https://github.com/SATISH-JALAN/Aven" }],
    does: "Raise the swap fee when the pool drifts from HyperCore prices read in the same block. Counterbook’s gap term builds on this idea.",
    leaves: "The position stays skewed after one-sided flow.",
    glyph: "tilted",
  },
  {
    name: "Liquidity managers",
    examples: [
      { label: "Arrakis", href: "https://arrakis.finance" },
      { label: "Gamma", href: "https://www.gamma.xyz" },
    ],
    does: "Rebalance a concentrated position, typically by swapping the leftover tokens through AMMs or aggregators.",
    leaves: "Swap fees and price impact on each rebalance.",
    glyph: "elsewhere",
  },
  {
    name: "Perp hedges",
    examples: [
      { label: "lambda", href: "https://github.com/SkyYap/lambda-protocol" },
      { label: "coldcascade", href: "https://github.com/reymom/coldcascade" },
    ],
    does: "Offset the position’s exposure with perp orders on Hyperliquid.",
    leaves: "Funding payments, margin to maintain, and liquidation risk.",
    glyph: "margin",
  },
  {
    name: "Counterbook",
    examples: [],
    does: "Prices each swap from the HyperCore book, then corrects skew with spot maker orders on that book.",
    leaves: "Maker fees, fills that are not guaranteed, and orders that land a few seconds after the block.",
    glyph: "counterweight",
    ours: true,
  },
];

export type Contract = { name: string; role: string; address: `0x${string}` | null };

function readDeployment(chainId: 998 | 999): Deployment | null {
  try {
    return getDeployment(chainId);
  } catch {
    return null; // a malformed record is treated as not deployed rather than shown
  }
}

function contractsFor(d: Deployment | null): Contract[] {
  return [
    { name: "CounterbookHook", role: "Prices swaps, records inventory", address: d?.hook ?? null },
    { name: "CounterbookVault", role: "Shares, NAV, curator fee", address: d?.vault ?? null },
    { name: "CoreAgent", role: "The vault\u2019s HyperCore account", address: d?.coreAgent ?? null },
  ];
}

export type ContractGroup = { chainId: 998 | 999; title: string; contracts: Contract[] };

/** Deployed contracts per network, testnet first (the live deployment target). null address = not deployed yet. */
export const CONTRACT_GROUPS: ContractGroup[] = [
  { chainId: 998, title: "Contracts on HyperEVM testnet", contracts: contractsFor(readDeployment(998)) },
  { chainId: 999, title: "Contracts on HyperEVM mainnet", contracts: contractsFor(readDeployment(999)) },
];

export const REPO_URL = "https://github.com/kunal-drall/counterbook";

/** Real HyperEVM addresses the contracts read from or write to. */
export const SYSTEM_ADDRESSES: { label: string; address: `0x${string}` }[] = [
  { label: "Best bid and ask (precompile)", address: PRECOMPILES.bbo },
  { label: "Spot balances (precompile)", address: PRECOMPILES.spotBalance },
  { label: "Perp oracle for the basis check (precompile)", address: PRECOMPILES.oraclePx },
  { label: "CoreWriter, for orders", address: ADDRESSES.coreWriter },
  { label: "Uniswap v4 PoolManager on HyperEVM", address: ADDRESSES.poolManager },
];

export const HYPERCORE_DOCS =
  "https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore";

export const CREDITS: { label: string; href: string; what: string }[] = [
  { label: "Aven", href: "https://github.com/SATISH-JALAN/Aven", what: "the in-block gap fee" },
  { label: "hyper-evm-lib", href: "https://github.com/hyperliquid-dev/hyper-evm-lib", what: "HyperCore reads and actions" },
  { label: "OpenZeppelin uniswap-hooks", href: "https://github.com/OpenZeppelin/uniswap-hooks", what: "hook base" },
  { label: "Bunni v2", href: "https://github.com/Bunniapp/bunni-v2", what: "vault design reference" },
];
