# Counterbook protocol design v0.1

> **Status:** draft, 2026-11-28.
> - Scope tags: **v0** is what ships for the UHI11 hookathon (deadline Dec 3, 2026); **v1** comes after.
> - Values marked *live* were read from HyperEVM mainnet (chain 999) on 2026-11-28.

---

## 1. Summary

A curated liquidity vault for one trading pair. It holds a **single inventory across two venues**:

1. **Pool leg.** A concentrated Uniswap v4 position on HyperEVM, owned by the vault. It serves atomic, composable EVM flow: routers, liquidators, other contracts.
2. **Book leg.** A float of both assets held by the vault's own HyperCore account. It rebalances the vault's net exposure by posting **maker** orders on HyperCore's spot order book through CoreWriter.

A v4 hook prices every swap from HyperCore state read in the same block. Three terms set the fee:
- **gap:** how far the pool price has drifted from the order book.
- **spread:** how wide the book is.
- **inventory skew:** whether the trade pushes the vault further from its target mix.

The vault computes its NAV on-chain from both legs. A curator sets strategy parameters inside immutable limits and is paid a performance fee only on outperformance against holding the assets (HODL). That outperformance is measured from chain state.

**What is new, and what is borrowed (credit these in the README):**

| Piece | Prior art | This design |
|---|---|---|
| Fee from the in-block HyperCore price | [Aven](https://github.com/SATISH-JALAN/Aven): oracle and mark price, gap fee | Spot BBO mid as the reference, plus a spread term and an **inventory-skew term**. The gap term follows Aven's idea. |
| CoreWriter inventory management | [lambda](https://github.com/SkyYap/lambda-protocol), [coldcascade](https://github.com/reymom/coldcascade): perp hedges, IOC taker | **Spot maker** orders: no funding, margin or liquidation. An IOC is used only past a hard band. |
| Rebalancing liquidity managers (Arrakis, Gamma) | Swap the leftover tokens through an AMM | Net exposure is fixed on the deepest venue; venue balances are re-equalized lazily (section 6) |
| Vault NAV and curator fees | An off-chain keeper or oracle prices the inventory | **NAV across both venues from precompiles**, and a performance fee against HODL with a high-water mark |

---

## 2. Goals and non-goals

**Goals (v0):**
- G1. No swap ever reverts because of a HyperCore read.
- G2. LP outcome better than a static 30 bp pool and a fee-only hook, measured by markouts and PnL against HODL.
- G3. Net exposure stays within a band set by the curator, without swapping through the vault's own pool.
- G4. The curator can't move funds. Every curator power is bounded and delayed.
- G5. Every fee and every order can be recomputed from events plus public HyperCore data.

**Non-goals (v0):**
- Multiple pairs or curators per deployment.
- Elysium support. The design leaves an adapter seam for it.
- Lending out idle float (CoreWriter action 15 makes this possible; it's v1).
- Instant, full-value redemptions (section 8).

---

## 3. System overview

```mermaid
flowchart LR
  subgraph HyperEVM["HyperEVM (chain 999)"]
    R[Router / aggregator / liquidator] -->|swap| PM[Uniswap v4 PoolManager<br/>0x12D4...6B1F]
    PM <-->|beforeSwap / afterSwap| H[Hook<br/>fee + inventory signal]
    V[Vault<br/>shares, position, NAV, curator] -->|modifyLiquidity via unlock| PM
    H -->|reads| PC[(Precompiles<br/>0x801 spotBalance<br/>0x807 oracle<br/>0x80e BBO<br/>0x810 coreUserExists)]
    V -->|reads| PC
    H -->|placeMaker / cancel| A[CoreAgent<br/>Core account, action whitelist]
    V -->|bridge / sweep| A
    A -->|sendRawAction| CW[CoreWriter<br/>0x3333...3333]
  end
  subgraph HyperCore
    CW -.->|delayed a few seconds| OB[(Spot order book<br/>HYPE/USDC @107)]
    OB -.->|balances, BBO next block| PC
  end
```

| Contract | Responsibility | Mutable state | Who can call |
|---|---|---|---|
| `Hook` | Validates pool setup; prices each swap; records inventory deltas; may trigger the fast rebalancing loop | Cached skew, last-dispatch block, live-order record | PoolManager only (callbacks) |
| `Vault` | ERC-20 shares; owns the v4 position; deposits and redemptions; recentering; sweep; NAV; performance fee; curator parameters | Parameters, pending parameters, HODL basket, claims, in-transit amounts | Anyone (guarded); curator for parameters |
| `CoreAgent` | Holds the HyperCore account. Sends only whitelisted CoreWriter actions. Holds EVM tokens on their way to Core. | Nonce | Hook and Vault only (immutable addresses) |
| `lib/HyperCoreReader` | Safe, gas-capped `staticcall` wrappers and unit scaling | none | internal |
| `lib/FeeMath` | Pure fee function | none | internal |
| `lib/CoreActions` | Byte-exact CoreWriter encoders | none | internal |
| `lib/PxRules` | Tick and lot rounding: at most 5 significant figures, `8 − szDecimals` decimals for spot, lot = `szDecimals` | none | internal |

**Why three contracts:**
- The HyperCore account is whichever address calls CoreWriter. Isolating it in `CoreAgent` keeps the whitelist auditable and small.
- It lets an `ElysiumCoreAgent` replace it later.
- It keeps each contract under 24 KB.
- The Vault owns the position because the position belongs to the address that calls `modifyLiquidity`.

**Wiring:** the Hook stores `vault` and `agent` as set-once addresses, initialized by the deployer in the same script. The Vault and the Agent store the Hook and each other as immutables. The CREATE2 addresses are mined first.

---

## 4. Prices and reads

### 4.1 Mandate constants (v0: HYPE/USDC)

| Constant | Value | Source |
|---|---|---|
| `currency0` | native HYPE (`address(0)`), 18 decimals | v4 sorts currencies by address, so native comes first |
| `currency1` | USDC `0xb88339CB7199b77E23DB6E890353E22632Ba630f`, 6 decimals | *live*: `symbol()` returns USDC |
| `SPOT_INDEX` | 107 (`@107`, HYPE/USDC) | *live* `spotMeta` |
| `SPOT_ASSET` (for orders and BBO) | 10107 (= 10000 + 107) | docs (asset IDs) |
| `PERP_INDEX` (sanity check) | 159 (HYPE perp) | *live* `meta` |
| Core token indices | HYPE 150 (szDecimals 2, weiDecimals 8); USDC 0 (weiDecimals 8) | *live* `spotMeta` |
| USDC EVM→Core | Circle CoreDepositWallet `0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24`, `deposit(amount, type(uint32).max)` | `spotMeta` link and hyper-evm-lib |
| HYPE EVM↔Core | system address `0x2222…2222` | docs (transfers) |

### 4.2 Reads

| Read | Precompile | Input | Output | Gas (docs formula) |
|---|---|---|---|---|
| BBO | `0x80e` | `abi.encode(uint32 SPOT_ASSET)` | `(uint64 bid, uint64 ask)` | 2000 + 65·(32+64) ≈ 8.2k |
| Spot price | `0x808` | `abi.encode(uint32 SPOT_INDEX)` | `uint64` | ≈ 6.2k |
| Perp oracle | `0x807` | `abi.encode(uint32 PERP_INDEX)` | `uint64` | ≈ 6.2k |
| Spot balance | `0x801` | `abi.encode(address, uint64 token)` | `(uint64 total, uint64 hold, uint64 entryNtl)` | 2000 + 65·(64+96) ≈ 12.4k |
| Core account exists | `0x810` | `abi.encode(address)` | `bool` | ≈ 6.2k |

**Read safety:**
- Every read is `address(pc).staticcall{gas: READ_GAS}(input)`, with `READ_GAS = 30_000`.
- The read is treated as failed when `ok == false`, or when `data.length` differs from what's expected, or when the decoded value is 0.
- No library that reverts is used anywhere on the swap path.
- Invalid input burns all gas forwarded to the precompile; the cap bounds that cost.

### 4.3 Units

- Spot prices from precompiles are scaled by `10^(8 − szDecimals_base)`. For HYPE that's `10^6`.
  - *Live:* BBO 62,844,000 / 62,845,000 → $62.844 / $62.845.
- Perp oracle is scaled by `10^(6 − szDecimals)`. For HYPE that's `10^4`.
  - *Live:* 628,535 → $62.8535.
- **Reference price:** `P_int = (bid + ask) / 2`. Relative spread `s = (ask − bid) / P_int`.
- **To a v4 price** (raw token1 per raw token0):
  - `p_raw = P_int · 10^(dec1 − dec0 − (8 − szDec))`.
  - For HYPE/USDC that is `P_int · 10^(6 − 18 − 6) = P_int · 10^−18`.
  - `sqrtPriceX96_ref = sqrt(P_int · 2^192 / 10^18)`, computed with `FullMath.mulDiv` then `sqrt`. The intermediate value is about 4e65, well below uint256's maximum.
  - Test vector: `P_int = 62_845_000` → `sqrtPriceX96 ≈ 6.28e23`. Pin the exact value in a unit test.
- **Core balances** are in Core wei (weiDecimals 8):
  - HYPE in EVM units = `total · 10^10`.
  - USDC in EVM units = `total / 100`.
- **CoreWriter order fields:** `limitPx` and `sz` are `10^8 ×` the human-readable value. `limitPx` must also satisfy the tick rules, so round it with `PxRules` before encoding.

### 4.4 Basis check

`basis = |P_int/10^6 − oracle/10^4| / P` compares the spot mid with the perp oracle.

If `basis > BASIS_CAP`, the spot book may be dislocated or manipulated. The hook enters the DISLOCATED regime (section 5), and vault actions revert.

This check is only possible because the asset has a perp. The v0 mandate therefore requires one, which excludes thin HIP-1 spot-only tokens.

---

## 5. Swap path

### 5.1 Permissions

| Hook flag | Purpose |
|---|---|
| `beforeInitialize` | Require `key.fee == DYNAMIC_FEE_FLAG`, `key.hooks == this`, the mandate's currencies and tick spacing, and a single pool per hook |
| `beforeAddLiquidity` | Revert unless `sender == vault`. All liquidity goes through the vault. |
| `beforeSwap` | Compute the fee; return `fee | OVERRIDE_FEE_FLAG` on **every** path |
| `afterSwap` | Record the inventory delta; maybe run the fast loop |

Mine the hook address with HookMiner so it has exactly these flags.

### 5.2 Fee function

Notation:
- `P` is the reference mid; `p` is the pool price from `slot0`.
- `g = (p − P) / P` is the signed gap.
- `d = +1` for `zeroForOne` (the user sells HYPE to the pool) and `−1` otherwise.
- `k` is the vault's inventory skew (section 6), positive when long HYPE.

```
toxic   t = max(0, d · g)          // trade profits from the pool being stale
inv     i = d · k                  // > 0 if the trade worsens the vault's skew
fee     f = clamp( f_base + α·t + β·s/2 + γ·i ,  f_min , f_max )
```

All terms are in pips (1e-6). `t`, `s` and `k` are 1e6-scaled fixed point.

- **Gap term (α·t).** An arbitrageur pays roughly the stale value they are taking. With α = 1, the arbitrage trade only happens once the gap exceeds the fee, and LPs keep the rest. This follows Aven's insight; credit it.
- **Spread term (β·s/2).** A wide HyperCore book means uncertainty, so the fee charges for it.
- **Inventory term (γ·i).** This is the new part. Trades that push the vault further off target pay more. Trades that bring it back pay less, down to `f_min`. The pool advertises for the flow that rebalances it, in the style of Avellaneda–Stoikov inventory skew. Arbitrageurs who trade in the rebalancing direction rebalance the vault for free.

**Regime labels** (emitted for observability; they don't change the formula):

| Regime | Condition | Fee |
|---|---|---|
| `FALLBACK` | Any read failed | `f_fallback` (default 30 bp) |
| `DISLOCATED` | `basis > BASIS_CAP`, or `s > SPREAD_CAP`, or `t > GAP_CAP` | `f_max` |
| `REBALANCING` | `|k| > softBand`, or a maker order is live | formula |
| `CALM` | otherwise | formula |

### 5.3 Swap sequence

```mermaid
sequenceDiagram
  participant U as Router
  participant PM as PoolManager
  participant H as Hook
  participant PC as Precompiles
  participant A as CoreAgent
  participant CW as CoreWriter
  U->>PM: swap(key, params)
  PM->>H: beforeSwap
  H->>PC: staticcall 0x80e BBO, 0x807 oracle (gas-capped)
  PC-->>H: bid, ask, oracle (state as of block build)
  H->>H: g, s, k(cached) -> fee
  H-->>PM: fee | OVERRIDE_FEE_FLAG
  PM->>PM: execute swap at fee
  PM->>H: afterSwap(delta)
  H->>H: update cached EVM inventory from delta
  alt |k_cached| > softBand and cooldown passed and gasleft() > G_MIN
    H->>PC: 0x801 spotBalance x2, 0x810 exists
    H->>A: placeMaker(side, px, sz, cloid) or cancel(cloid)
    A->>CW: sendRawAction(0x01 | 000001 | abi.encode(...))
  end
  H-->>PM: selector
  Note over CW: Executes on HyperCore a few seconds later.<br/>The result is visible only through balances in later blocks.
```

---

## 6. Inventory model: two control loops

### 6.1 NAV

```
X = x_pos(P) + x_evm + x_core_total + x_transit        // HYPE
Y = y_pos(P) + y_evm + y_core_total + y_transit        // USDC
NAV = P · X + Y − claimsReserved
k   = (P · X − w* · NAV) / NAV                         // w* = curator target weight, default 0.5
```

- `x_pos(P)` and `y_pos(P)` are the position's amounts at the **reference** price `sqrtPriceX96_ref`, computed with `LiquidityAmounts.getAmountsForLiquidity`. The pool's own price is not used, so a swap in the same block can't distort NAV. Fees owed to the position are settled into vault balances on every vault action (`modifyLiquidity` with zero delta).
- `x_core_total` and `y_core_total` come from `0x801.total`, which includes `hold`, the funds sitting in resting orders.
- The reference price is HyperCore state fixed when the EVM block is built. **No EVM transaction can move it within a block.** Moving it means trading on HyperCore's book.

### 6.2 Fast loop: net exposure (in `afterSwap`, or `poke()` when idle)

**Why:** after directional flow, the pool leg ends up skewed. The book leg trades the excess on HyperCore as a maker, and the vault's **net** exposure returns to target without touching the pool.

**Decision, at most once per `cooldownBlocks`:**

1. **Cheap pre-check.** Estimate `k` from cached Core balances plus EVM deltas accumulated from `BalanceDelta`. If `|k̂| ≤ softBand`, return.
2. **Full read.** Read Core balances and `coreUserExists(agent)`. If the account doesn't exist, return without reverting.
3. **Manage a live order** (one is live when `hold > 0` and a `liveOrder` record exists):
   - If its age exceeds `ttlBlocks`, or `|orderPx − P| / P > repriceTol`, cancel it (action 11, `(SPOT_ASSET, cloid)`) and return. The replacement goes out on a later call.
4. **Place an order:**
   - **Side:** sell HYPE if `k > 0`, buy HYPE if `k < 0`.
   - **Size:** `sz = min(|k|·NAV/P, maxOrderNotional/P, coreFree)`, rounded down to the lot. Skip if notional is below 10 USDC (HyperCore's minimum).
   - **`softBand < |k| ≤ hardBand` → maker:** tif = 1 (ALO). Price it `offsetTicks` behind the touch:
     - sell: `ask + offsetTicks·tick`
     - buy: `bid − offsetTicks·tick`
     - Then round to the tick rules.
   - **`|k| > hardBand` → urgent:** tif = 3 (IOC), limit `P·(1 ∓ maxSlippage)`.
   - **`cloid = uint128(uint256(keccak256(abi.encode(block.number, nonce)))) | 1`.** Store `liveOrder {cloid, isBuy, px, sz, placedBlock}`.
5. Emit `MakerOrderPlaced`.

**What the hook can't know.** Order actions execute after the EVM block, a few seconds late. The hook never learns whether an order filled or was rejected. An ALO that would cross on arrival is rejected silently.

The protocol therefore **infers state from balances only**:
- `hold` equals 0 and the balances have changed: the order filled, fully or partly.
- `hold` equals 0 and the balances are unchanged: it was rejected or cancelled.

NAV is always computed from balances, so a missed fill never corrupts accounting. It only delays the next rebalance.

**Rebalancing cost.** HyperCore's base-tier spot fees are **0.040% maker** and 0.070% taker ([fee schedule](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/fees)). Maker orders save about 3 bp plus the half-spread against taking, and earn whatever spread the order captures. Don't claim "zero fees".

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Dispatched: |k| > softBand, cooldown ok
  Dispatched --> Resting: next block, hold > 0
  Dispatched --> Idle: next block, hold == 0 (filled or rejected)
  Resting --> Idle: hold == 0 (filled)
  Resting --> Cancelling: age > ttl or price moved
  Cancelling --> Idle: next block
```

### 6.3 Slow loop: venue allocation (`sweep()`, permissionless)

After several fast-loop rebalances the venues drift apart. Typically the pool leg ends up long the asset that flow sold to it, while the book float holds the other one. `sweep()` re-equalizes the venues:

- **Target:** Core float `φ*` of NAV (default 20%), bounded to `[φ_lo, φ_hi]`, split at `w*` inside the float.
- **EVM → Core:**
  - The Vault removes the needed liquidity and sends tokens to `CoreAgent`.
  - HYPE: `CoreAgent` sends native HYPE to `0x2222…2222`.
  - USDC: `CoreAgent` calls CoreDepositWallet `deposit(amount, type(uint32).max)`.
  - Credit lands after the next qualifying EVM block.
- **Core → EVM:** CoreWriter action 13, send asset `(systemAddress(token), address(0), SPOT_DEX, SPOT_DEX, tokenIndex, wei)`, where `SPOT_DEX = type(uint32).max`. The linked token's system transaction credits this contract's EVM address in a later block. A transfer costs 200k gas at the next block's base price, paid from the account's HYPE on Core, so quote-token transfers need a small HYPE balance there ([transfers docs](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/hypercore-less-than-greater-than-hyperevm-transfers); hyper-evm-lib `CoreWriterLib.bridgeToEvm`).
- While transfers are in flight, `x_transit` and `y_transit` track them, and **deposits, redemptions, recentering and crystallization revert** until `inTransit == 0` or `transitDeadline` passes. This is the simplest correct choice for v0.

---

## 7. Liquidity shape

- **One position**, `[P·(1 − w), P·(1 + w)]`, rounded to tick spacing. The curator sets `w`.
- **`recenter()`** (permissionless):
  - **Trigger:** the pool tick leaves the inner band, or the position is more than `singleSidedMax` on one side.
  - **Guard:** `|g| ≤ RECENTER_TOL` (the pool must be near the reference) and `block.number ≥ lastRecenter + recenterCooldown`.
  - **Steps:** unlock → remove all liquidity (settling fees) → add the maximum liquidity the EVM balances allow at the new range.
  - **Leftover single-sided tokens stay idle** and count in NAV. The fast loop neutralizes the exposure they add on HyperCore. Recentering never swaps through any AMM.

---

## 8. Vault

| Action | Rules |
|---|---|
| `deposit(x, y, minShares)` | Guards: reads OK, `|g| ≤ tol`, `basis ≤ cap`, not in transit, deposits not paused. `shares = (P·x + y) · supply / NAV`. On the first deposit, mint `MIN_SHARES` to a dead address (protects against share-inflation attacks). Tokens join EVM idle and enter the position at the next recenter, or straight away if the deposit is in range. |
| `redeem(shares, minX, minY)` | Same guards. With `f = shares / supply`, the redeemer immediately receives `f` of the position (removed) plus `f` of EVM idle. A **claim** is created for `f` of the Core float and reserved out of NAV. `sweep()` brings it to EVM, and `claim()` pays it out. This is ERC-7540-style asynchronous redemption for the Core leg only. |
| `crystallize()` | Section 9.3. Minimum interval `crystallizeEvery`. |
| `sweep()`, `recenter()`, `poke()` | Permissionless and guarded. In v1 they can carry a small bounty. |

---

## 9. Curation

### 9.1 Roles

| Role | Can | Cannot |
|---|---|---|
| Curator (one address, e.g. a multisig) | Propose parameters inside the bounds; pause new deposits | Move funds, change the Core account, pause redemptions, exceed bounds, skip the delay |
| Protocol | Receives its share of the performance fee (rate capped at deploy) | Anything else; there are no admin functions |
| Anyone | Swap, deposit, redeem, poke, sweep, recenter, crystallize | |

### 9.2 Parameters (illustrative HYPE/USDC defaults)

| Parameter | Default | Immutable bound |
|---|---|---|
| `f_base` | 5 bp | ≤ 30 bp |
| `f_min` / `f_max` | 1 bp / 100 bp | `f_max` ≤ 500 bp |
| `f_fallback` | 30 bp | fixed at deploy |
| `α` (gap) / `β` (spread) / `γ` (skew) | 1.0 / 0.5 / 0.005 (`k` is a fraction, so 20% skew gives γ·0.2 = ±10 bp) | α ≤ 1.5, β ≤ 2, γ ≤ 0.02 |
| `w*` target weight | 50% | 20–80% |
| Range half-width `w` | 4% | 0.5–50% |
| `softBand` / `hardBand` | 5% / 15% skew | hardBand ≤ 30% |
| Core float `φ*` | 20% of NAV | ≤ 40% |
| `maxOrderNotional` | 2% of NAV | ≤ 5% |
| `offsetTicks` / `ttlBlocks` / `cooldownBlocks` | 2 / 30 / 10 | cooldown ≥ 5 (protects the rate-limit budget) |
| `BASIS_CAP` / `SPREAD_CAP` / `GAP_CAP` | 50 bp / 30 bp / 200 bp | |
| Performance fee | 15% of outperformance (10% curator, 5% protocol) | total ≤ 20%, protocol ≤ 5% |
| Parameter change delay | 24 h (86,400 small blocks) | ≥ 1 h; demo deployments may use a short delay set at deploy |

**Change flow:** `proposeParams(p)`, then a wait of `delay`, then anyone calls `activateParams()`. Depositors who disagree can redeem during the delay. This is the v0 answer to "strategy migration": the change is visible and every depositor can opt out of it.

### 9.3 Performance fee against HODL (high-water mark)

On deposit or crystallization the vault records a **HODL basket per share** `(b, q)` at target weights:
`b = w*·PPS/P`, `q = (1 − w*)·PPS`.

Later, with `PPS_t = NAV/supply` and benchmark `B_t = b·P_t + q`:

```
if PPS_t > B_t:
    F = perf · (PPS_t − B_t) · supply            // value owed
    feeShares = F · supply / (NAV − F)           // minted to curator / protocol
    reset (b, q) at current PPS and P
else:
    no fee; basket unchanged (the curator must catch up first)
```

Every input is chain state: NAV from both venues and `P` from HyperCore. **Any depositor can recompute the curator's fee.** This is the property the UHI11 theme is asking for ("performance fees … for curators").

---

## 10. CoreAgent

**Action whitelist.** The selector is hard-coded and there is no generic passthrough.

| Allowed | Constraints |
|---|---|
| Action 1, limit order | `asset == SPOT_ASSET`, `reduceOnly == false`, `tif ∈ {1 ALO, 3 IOC}`, `|px − P|/P ≤ maxOrderDeviation`, `sz` within the size cap and free balance |
| Action 11, cancel by cloid | `asset == SPOT_ASSET` |
| Action 13, send asset | `destination` ∈ system addresses of the two mandate tokens only (`0x2222…2222`; the `0x20…` address for USDC), `subAccount` = 0, both dex = `type(uint32).max` (spot). Funds can only return to this contract on EVM. Quote-token transfers need a small HYPE balance on Core for the transfer gas. |

**Never callable**, so no code path should exist for them:
- 2 vault transfer
- 3/4/5 staking
- 7 USD class transfer
- 9 **add API wallet**: this would give an off-chain key trading control of the account
- 6 spot send (transfers go through the constrained action 13 instead)
- 12 approve builder fee
- 13 send asset to any other destination, sub-account or dex
- 15 borrow/lend: v1 only, behind its own bounds

**Activation.** "Unactivated accounts cannot send CoreWriter actions." The deploy script must credit the CoreAgent's Core account with at least 1 USDC. Then `0x810(agent)` must return true before any order is sent.

**Rate limits.** HyperCore allows 1 request per 1 USDC traded cumulatively, with a 10k initial buffer; once limited, one request per 10 s. The cooldown plus threshold dispatch keeps the agent well inside this. The policy also always tries to cancel before placing a new order.

---

## 11. Events

```solidity
event SwapPriced(bool zeroForOne, uint24 fee, int32 gapPips, uint32 spreadPips, int32 skewPips, uint8 regime, uint64 bid, uint64 ask);
event ReadFailed(address precompile);
event MakerOrderPlaced(uint128 cloid, bool isBuy, uint64 limitPx, uint64 sz, uint8 tif, uint64 refPx);
event MakerOrderCancelled(uint128 cloid, uint8 reason);
event Recentered(int24 tickLower, int24 tickUpper, uint160 sqrtPriceRefX96);
event Swept(address token, uint256 amount, bool toCore);
event Crystallized(uint256 feeShares, uint256 pps, uint256 benchmark);
event ParamsProposed(bytes32 hash, uint256 activatesAt);
event ParamsActivated(bytes32 hash);
```

- **Off-chain verifier.** It recomputes `fee` from `SwapPriced` inputs and the parameters, and checks it against `Swap.fee` in the PoolManager. Aven has the same pattern; credit it.
- **Order tracking.** The UI joins `MakerOrderPlaced.cloid` with HyperCore's `openOrders`, `userFills` and `orderStatus` for the CoreAgent address. That join is the live demo.

---

## 12. Security

### 12.1 Invariants (fuzz and invariant tests)

- I1. `beforeSwap` never reverts because of a read: covers 0-byte return, revert, all gas burned and a zero value.
- I2. Every `beforeSwap` return has `OVERRIDE_FEE_FLAG` set, and `fee ≤ f_max ≤ immutable cap`.
- I3. Only the Vault can add liquidity to the pool.
- I4. No function lets the curator or anyone else move vault assets to an arbitrary address.
- I5. CoreAgent only encodes the actions in section 10. This is fuzzed over all inputs.
- I6. Deposit, redeem, recenter and crystallize revert whenever any guard fails (reads, gap, basis, in transit).
- I7. NAV is conserved across deposit and redeem: the PPS change from rounding is at most 1 wei per share.
- I8. Within one block, at most one order dispatch per side.

### 12.2 Threats

| Threat | Mitigation |
|---|---|
| Same-block pool manipulation, then deposit or redeem | NAV uses `P_ref` (HyperCore state that EVM transactions can't move) and actions require `|g| ≤ tol` |
| Manipulating HyperCore spot to move `P` | Requires a perp (basis check against the oracle) and a minimum book depth for the mandate; the order price band is relative to `P` |
| Stale or failed reads | Fallback fee; vault actions revert |
| Adverse selection on delayed maker orders | Passive offset, TTL cancel, size cap, `hardBand` IOC as the escape hatch |
| Silent order rejection | Accounting reads balances, not order status; the policy is idempotent |
| Rate-limit exhaustion | Cooldown, threshold dispatch, cancel before place |
| Curator misconfiguration | Immutable bounds, delay, depositors can exit |
| Precompile gas griefing | `READ_GAS` cap; afterSwap skips the loop when `gasleft() < G_MIN` |
| Account not activated | `0x810` check; skip without reverting |
| Bridging in flight | NAV counts in-transit amounts; vault actions locked until settled |
| Share inflation on first deposit | Dead shares |
| Reentrancy | PoolManager lock plus `nonReentrant` on vault entry points |
| BUSL licence | Use Uniswap's listed PoolManager on chain 999. A self-deployed PoolManager is for testnet only. |

---

## 13. Gas budget (estimates)

| Path | Extra cost over a vanilla v4 swap |
|---|---|
| `beforeSwap` (BBO + oracle + `slot0` + math) | about 25–30k |
| `afterSwap`, no dispatch (delta bookkeeping) | about 5–8k |
| `afterSwap` with dispatch (2× `0x801` + `0x810` + CoreWriter about 47k) | about 80–100k, at most once per cooldown |

All of this fits easily in a 3M-gas small block. Measure with `forge snapshot`.

---

## 14. Testing plan

1. **Unit tests:**
   - Fee function vectors.
   - Unit conversions, pinned to the live values in section 4.3.
   - Tick and lot rounding.
   - CoreWriter bytes compared against the documented layout.
2. **Mocks** (`vm.etch` onto the precompile addresses):
   - Normal, reverting, empty-data, gas-burning and zero-value reads.
   - A CoreWriter mock that records actions.
   - An "exchange mock" that applies fills or rejections **N blocks later**, to cover the delay and silent ALO rejection. `CoreSimulatorLib` doesn't model either.
3. **Fuzz** (10k runs): fee bounds, I1–I2, I5, I8.
4. **Invariant runs** against a handler: random swaps, deposits, redemptions, pokes and fills. Checks I3, I4, I6 and I7.
5. **Fork** against a chain-999 RPC, with `CoreSimulatorLib` for balances and BBO via `vm.rpc`.
6. **Live proof on mainnet:**
   - One small pool on Uniswap's PoolManager.
   - CoreAgent activated.
   - One swap that dispatches an ALO, with the EVM tx hash and the order visible in `openOrders` for the CoreAgent.
7. **Replay** (off-chain, TypeScript): HyperCore candles and BBO history (Hydromancer Reservoir or the info API). Compare a static 30 bp pool, a fee-only hook and this design on PnL against HODL, 1 s / 5 s / 60 s markouts, fill rate and rebalancing cost.

---

## 15. Deployment runbook (v0)

1. Mine the hook address with HookMiner for the flags `beforeInitialize | beforeAddLiquidity | beforeSwap | afterSwap`. Compute the CREATE2 addresses for the Vault and CoreAgent.
2. Deploy CoreAgent, Vault and Hook. Wire the set-once addresses.
3. **Activate CoreAgent on HyperCore:** send at least 1 USDC to its Core account (spot send from a funded Core account, or the CoreDepositWallet path). Confirm `0x810(agent) == true`.
4. Initialize the pool with `fee = DYNAMIC_FEE_FLAG` at `sqrtPriceX96_ref`.
5. Seed:
   - deposit HYPE and USDC
   - `sweep()` to fund the Core float
   - `recenter()`
6. Make one small swap that skews the vault and trips the fast loop. Record the tx hash, the `RawAction` event and the HyperCore order.
7. Record addresses and transactions in `deployments/999.json`.

**Testnet (998):** Uniswap has no v4 deployment there. Deploy your own PoolManager (allowed for non-production use) for rehearsal.

---

## 16. Scope and 5-day plan

| Day | Deliverable |
|---|---|
| D1 (Nov 29) | Libraries (`HyperCoreReader`, `FeeMath`, `CoreActions`, `PxRules`) plus unit tests; Hook with `beforeSwap`; mocks |
| D2 (Nov 30) | Vault: deposit, redeem, NAV, recenter; afterSwap fast loop; CoreAgent whitelist; fuzz and invariants |
| D3 (Dec 1) | Mainnet deploy, activation, seeding, a live order with proof; performance fee; sweep (one direction if time is short) |
| D4 (Dec 2) | Single-page UI (BBO against the pool, fee, NAV by venue, live Core orders); replay numbers |
| D5 (Dec 3) | README (credits; partner integrations or "No partner integrations"); record a video in your own voice, at most 4:30; submit |

**Cut first if short on time:** both directions of `sweep`, the async claim UI, the replay charts. **Never cut:** I1/I2 tests, the live order proof, the video.

**v1:**
- Vault factory and multiple curators.
- Lending out idle Core float (action 15, bounded).
- Bounties for permissionless calls.
- Venue adapters (see the docs' Venues page): Elysium first, then same-EVM order books such as Hanji on Base and Kuru on Monad, each with an oracle guard (Chainlink Data Streams or Pyth Pro) on the book price, because a same-EVM book can be moved inside the swapping transaction.
- Aggregator integrations.
- An audit before taking outside deposits.

---

## 17. Open questions

1. **Delay and rejections.** Measure the ALO rejection rate and fill latency at 0, 1 and 3 ticks behind the touch on mainnet, with $10–20 orders.
2. **USDC Core→EVM.** Exercise the send-asset return path on testnet (Core → EVM credit through the CoreDepositWallet-linked token) before mainnet.
3. **Dispatch inside the swap.** Should the fast loop run inside `afterSwap` at all, or only in `poke()`? It runs in-swap for the no-keeper story; measure the extra gas on routed swaps (KyberSwap and 0x estimates).
4. **Core float size.** Is 20% `φ*` right? Less float means less exposure to the book and more frequent sweeps.
5. **Elysium.** Its sequencer-attested data and keeper-submitted orders change the trust model. Decide whether the v1 Elysium vault is a separate product tier.
