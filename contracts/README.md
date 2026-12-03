# Counterbook contracts

A Uniswap v4 hook and a curated vault for HYPE/USDC on HyperEVM. The vault holds one inventory across two venues: a concentrated v4 position (pool leg) and a float on its own HyperCore spot account (book leg). The hook prices every swap from HyperCore state read in the same block, and rebalances the vault's net exposure with maker orders on HyperCore's spot book through CoreWriter.

The mechanism spec is `docs/PROTOCOL_DESIGN.md` (v0 scope). This file covers what is implemented, how it is tested, and how to deploy it. Deviations from the spec are listed in [Deviations from PROTOCOL_DESIGN](#deviations-from-protocol_design).

Foundry 1.9, Solidity 0.8.26, EVM `cancun`, `via_ir = true`, optimizer runs 200.

## Architecture

```
                         HyperEVM
 routers / wallets --swap--> PoolManager --beforeSwap/afterSwap--> CounterbookHook
                                  ^                                   |  reads 0x80e BBO, 0x807 oracle
                 modifyLiquidity  |                                   |  placeOrder / cancelOrder (try/catch)
                 (unlock)         |                                   v
                           CounterbookVault --bridge / sendToEvm--> CoreAgent --sendRawAction--> CoreWriter 0x3333..
                           (ERC-20 shares,  --DELEGATECALL--> VaultLib (NAV, guards, sweep, recenter, redemption legs)
                            NAV, curator)                                      |
                                                                               v (a few seconds later)
                         HyperCore: spot book HYPE/USDC, CoreAgent's spot balances (read back via 0x801)
```

| Contract | Owns | Who can call it |
|---|---|---|
| `src/CounterbookHook.sol` | Pool validation, the fee on every swap, the inventory cache, the live-order record, the fast loop | PoolManager (callbacks); anyone (`poke`, views); the vault (`syncInventory`, `syncParams`); the deployer once (`wire`, pool init) |
| `src/CounterbookVault.sol` | ERC-20 shares, the single v4 position, deposits, redemptions, async claims, curator parameters, performance fee | Anyone for deposit / redeem / claim / sweep / recenter / crystallize (guarded); curator for `proposeParams` and `setDepositsPaused` only |
| `src/CoreAgent.sol` | The HyperCore account. Holds EVM tokens on their way to or from HyperCore | Hook and vault only (immutable). Deployed by the vault's constructor |
| `src/PostQuantumCurator.sol` | Optional holder of the vault's curator role: acts only on a hash-based one-time signature (WOTS+ in a Merkle tree over keccak-256) verified on-chain; key epochs and rotation | Anyone with a valid signature (or only the operator, in hybrid mode); `rotateKeys` only through a signed `execute` |
| `src/libraries/HashSig.sol` | The WOTS+ and Merkle verifier and the signed digest, byte-exact to [docs/spec/hashsig.md](../docs/spec/hashsig.md) | internal |
| `src/libraries/VaultLib.sol` | NAV across venues, guards, sweep, recenter, redemption legs, the PoolManager callback body | Linked external library, DELEGATECALLed by the vault (runs on the vault's storage) |
| `src/libraries/FeeMath.sol` | The pure fee function, price conversions, skew | internal |
| `src/libraries/HyperCoreReader.sol` | Gas-capped, non-reverting precompile reads | internal |
| `src/libraries/CoreActions.sol` | Byte-exact encoders for CoreWriter actions 1, 11, 13 | internal |
| `src/libraries/PxRules.sol` | HyperCore spot tick and lot rules, minimum notional | internal |
| `src/libraries/Mandate.sol`, `ParamsLib.sol` | Mandate validation, unit conversions; Params / Bounds checks | internal |

`src/interfaces/` is the ABI contract with `packages/sdk` and `apps/web`.

**Why three contracts and a library.** HyperCore attributes a CoreWriter action to the address that calls CoreWriter, so the CoreAgent *is* the vault's Core account, and isolating it keeps the action whitelist small enough to audit. The vault owns the position because a v4 position belongs to the address that calls `modifyLiquidity`. VaultLib exists only to keep the vault under the 24,576-byte limit: forge links it and deploys it through the deterministic CREATE2 deployer.

**Wiring.** The hook is mined (HookMiner) for exactly `BEFORE_INITIALIZE | BEFORE_ADD_LIQUIDITY | BEFORE_SWAP | AFTER_SWAP`; no return-delta flags. The vault takes the hook address as a constructor argument and deploys the CoreAgent, so both of its links are immutable. The hook's `wire(vault)` can be called once, by the deployer address fixed in the hook's constructor, and checks that the vault points back to the hook, that the agent points to both, and that the vault runs the same mandate. Only the deployer can initialize the pool, and only one pool can exist per hook.

**Config.** All mandate constants (spot index, spot asset, perp index, Core token ids, decimals, szDecimals, USDC address, CoreDepositWallet, tick spacing) come from a `MandateConfig` constructor argument. Core contracts contain no chain-id branching. Presets live in `script/DeployConfig.sol`:

| | Mainnet (999) | Testnet (998) |
|---|---|---|
| Spot pair / asset / perp | 107 / 10107 / 159 | 1035 / 11035 / 135 |
| HYPE Core token | 150 | 1105 |
| USDC | `0xb883...630f` | `0x2B33...57D8Ab` |
| CoreDepositWallet | `0x6B9E...0A24` | `0x0B80...C206` |
| Caps (basis / spread / gap) | 50 / 30 / 200 bp | 20% each |
| beta (spread multiplier) | 0.5 | 0.05 |
| Vault gap tolerance / order band / reprice | 50 bp / 2% / 20 bp | 5% / 15% / 10% |

Testnet caps are wide because the testnet book is thin: on 2026-11-28 `bbo(11035)` read 155,140,000 / 176,510,000 (about 13% wide). With mainnet caps every swap there would be DISLOCATED and every vault guard would revert. `TestnetPresetTest` runs the testnet preset against that book.

## The fee (FeeMath)

Inputs come from the same block: BBO (`0x80e`, `10000 + spotIndex`), perp oracle (`0x807`), the pool's `slot0`, and the vault skew (cached, see below). All arithmetic is integer; unsigned divisions floor and signed divisions truncate toward zero. `packages/sdk` ports it bit for bit.

```
bboMid  = (bid + ask) / 2
ref     = bboMid * 1e18 / 10^(8 - szDecimalsBase)    oracle = oraclePx * 1e18 / 10^(6 - szDecimalsPerp)
pool    = human price from sqrtPriceX96 (FullMath, steps in FeeMath.poolPriceX18 NatSpec)
gap     = (pool - ref) * 1e6 / ref                    spread = (ask - bid) * 1e6 / bboMid
basis   = |ref - oracle| * 1e6 / ref
d = +1 (zeroForOne) or -1;  t = max(0, d * gap);  inv = d * skew
fee     = clamp(baseFee + alpha*t/1e6 + beta*spread/2e6 + gamma*inv/1e6, minFee, maxFee)
FALLBACK   (a read failed, bid = 0, ask < bid, oracle = 0)  -> fee = fallbackFee (fixed at deploy)
DISLOCATED (basis > basisCap or spread > spreadCap or t > gapCap) -> fee = maxFee
REBALANCING (|skew| > softBand or a maker order is live), else CALM
```

`beforeSwap` returns `fee | OVERRIDE_FEE_FLAG` on every path and emits `SwapPriced` with every input needed to recompute the fee. A precompile read that reverts, returns the wrong length, burns its gas, or returns zero gives the fallback fee; it never reverts the swap. Each read gets `READ_GAS = 30,000` and copies return data into a fixed buffer.

The gap term follows Aven's idea: an arbitrageur pays roughly the stale value it takes. `test_gapFeeKeepsStaleValueForLps` shows the vault beating HODL across a 1% HyperCore move because the realigning arbitrage paid the gap fee.

## Inventory and the two control loops

**NAV** (VaultLib.nav) = position amounts at the HyperCore reference sqrt price (plus fees accrued but not collected) + EVM idle (vault and agent) + HyperCore spot totals (`0x801`, holds included) + the last sweep's transfers still in flight - outstanding claims. An EVM-to-Core transfer counts as in flight until HyperCore's balance shows the credit; a Core-to-EVM transfer only between HyperCore's debit and the CoreAgent receiving it. So nothing is counted twice or dropped while a transfer lands. The reference price can't be moved by an EVM transaction within a block. Skew = `(value0 * 1e6 - targetWeight * NAV) / NAV`.

Because the position is valued at the reference price, a swap does not change the vault's skew: arbitrage returns the pool to the reference and the position to the same composition. Skew moves when the reference moves (the position's composition follows the price), on HyperCore fills, and on deposits or redemptions. The hook caches the position (ticks, liquidity) and the net inventory outside the position principal, and recomputes the skew at the fresh reference price on every swap. `afterSwap` uses the swap's `BalanceDelta` to add the LP fee it paid to the cache. The vault pushes the cache after every action that changes it; the fast loop refreshes it from a full read.

**Fast loop** (afterSwap, or permissionless `poke()`): only once `cooldownBlocks` have passed since the last dispatch (so at most one dispatch per block) and, in a swap, only when `gasleft() > minGasForLoop`. Then:
1. Cheap pre-check on the cached skew. A swap with |skew| <= softBand and no live order stops here.
2. Full read: `vault.nav()`, `vault.position()`, `coreAgent.coreAccountActive()`, BBO. While a sweep's transfer is in flight the loop neither refreshes the cache nor trades; nothing is sent while the Core account is inactive.
3. Live-order bookkeeping. HyperCore never reports order status, so it is inferred from balances. `hold > 0` means resting: past `ttlBlocks` or more than `repriceTol` from the mid it is cancelled (action 11, reasons 1 / 2). The record stays until HyperCore shows the order gone, and a cancel that didn't land is sent again after the cooldown (reason 4). `hold == 0` with the sold balance changed means filled; with nothing changed it means rejected, cancelled or not arrived yet, and is only concluded after `ttlBlocks` (reason 3). A CoreWriter delay longer than the cooldown therefore never produces a second order.
4. A new order goes out only when nothing rests on either side and |skew| > softBand: sell base when long, buy when short. Size is `min(|skew|, maxOrderFraction) * NAV / P`, capped by the free Core balance of the token sold (not held, not owed to claimants beyond EVM idle, and for HYPE not the transfer-gas reserve), rounded down to the lot, with at least 10 USDC notional. Up to `hardBand` it is an ALO `offsetTicks` behind the touch; past `hardBand` it is an IOC limited to `maxSlippage` from the mid. `cloid = keccak256(block.number, nonce) | 1`.

Every external call in the loop is `try/catch` with a gas stipend (`NAV_GAS`, `EXISTS_GAS`, `AGENT_GAS`), so a failing or expensive callee can't revert the swap. The hook never learns whether an order filled; NAV comes from balances, so a missed fill only delays the next rebalance.

**Slow loop** (`sweep()`, permissionless): per token, first bring HyperCore funds back to cover claims that EVM idle can't, otherwise move the Core float toward `coreFloatTarget * NAV` (split at the target weight) when it is outside +-25%. EVM to Core: native HYPE to `0x2222...2222`, USDC through Circle's CoreDepositWallet `deposit(amount, type(uint32).max)`, mirroring hyper-evm-lib's `CoreWriterLib.bridgeToCore`. Core to EVM: action 13 `sendAsset(systemAddress, address(0), spotDex, spotDex, token, wei)`, mirroring `CoreWriterLib.bridgeToEvm`; the credit arrives on the CoreAgent's EVM address and is pulled into the vault. A non-HYPE Core-to-EVM transfer is paid in HYPE held on Core (200k gas at the EVM base fee), so: sell orders never spend `coreHypeReserveWei` (0.01 HYPE); a HYPE pull leaves at least max(reserve, 2 x transfer cost); and a USDC pull is only sent while free HYPE covers 2 x the transfer cost at `block.basefee`. Pulls also need an active Core account. A claims pull moves at least 10 USDC of value, and `sweep()` can run once every `4 * transitBlocks` blocks. Until its transfer is observed on the other venue (or `transitBlocks` pass), deposits and crystallize revert `InTransit`; redemptions, claims and recenter keep working.

## CoreAgent action whitelist

| Action | Constraints | Caller |
|---|---|---|
| 1 limit order | `asset == spotAsset`, `reduceOnly == false`, tif in {1 ALO, 3 IOC}, price on a valid tick and within `maxOrderDeviation` of the live BBO mid, size a whole lot, notional >= 10, enough free Core balance (sells keep the HYPE reserve) | hook, vault |
| 11 cancel by cloid | `asset == spotAsset` | hook, vault |
| 13 send asset | destination is the HYPE system address `0x2222...2222` with the HYPE token, or `0x2000...0000 + quoteToken` with the quote token; `subAccount == 0`; source and destination dex both `type(uint32).max` (spot) | vault |

There is no generic passthrough and no encoder for any other action: 2 (vault transfer), 3/4/5 (staking), 6 (spot send), 7 (USD class transfer), 9 (add API wallet), 12 (builder fee), 15 (borrow/lend) are unreachable. Bridging EVM to Core and returning EVM balances can only go to the system addresses, the CoreDepositWallet, or the vault.

## Vault

- **Guards.** Every vault action needs every read OK (`ReadsFailed`), basis <= basisCap (`BasisTooWide`) and spread <= spreadCap (`SpreadTooWide`). deposit, redeem and crystallize also need |gap| <= gapTolerance (`GapTooWide`) whenever the pool price can change the position's real composition: the guard is skipped when the vault has no liquidity, or when pool and reference sit on the same side outside the range. deposit and crystallize also wait for a sweep's transfer to land (`InTransit`). `sweep` needs reads, basis, spread and no transfer in flight.
- **deposit** is proportional to the vault's current net composition. The limiting side sets `shares = amountMax * supply / net`; the other token is taken in the same ratio (rounded up); unused native HYPE is refunded and only the used quote amount is pulled. A deposit followed by a redemption returns the same basket, never a trade at the reference mid. `quoteDeposit(amount0Max, amount1Max)` returns `(shares, used0, used1)`. The first deposit sets the composition: it is valued at the reference price, mints `DEAD_SHARES` to `0x...dEaD` and needs at least 0.001 USDC of value. msg.value is excluded from NAV during its own deposit. Deposits land in EVM idle; `recenter()` puts idle into the position.
- **redeem**: with `f = shares / supply`, pays at once the principal of `f` of the position plus `f` of free EVM idle (idle beyond outstanding claims), and records a claim on `f` of the claimable Core balance (everything but the HYPE reserve) net of claims EVM idle doesn't cover. If claims exceed both EVM idle and Core (Core funds sold while claims were open), the redeemer's share of that deficit is withheld from its principal. Amounts still in flight aren't part of the claim. Redemptions can't be paused and don't wait for transfers.
- **claim(to)** pays as much of the caller's claim as EVM balances cover, per token; the rest stays claimable. `sweep()` brings HyperCore funds back; a recenter can also reserve them out of the position.
- **recenter**: removes the position, moves the then-empty pool to the reference price (no liquidity is crossed, so this costs nothing and trades against no one), and adds the most liquidity the free balances allow in `[P(1-w), P(1+w)]` around the reference, widened to tick spacing. Idle already covering claims is kept, plus whatever neither idle nor HyperCore can cover; if that would leave the pool empty it falls back to keeping only the latter, and it reverts (keeping the old position) rather than leave zero liquidity. A pool price moved for free on an empty pool therefore can't block the vault. Cooldown `recenterCooldownBlocks`.
- **crystallize** (design 9.3): if PPS > HODL benchmark `b*P + q`, mints `F * supply / (NAV - F)` shares (F = perf fee share of the outperformance) split protocol / curator, then resets the basket at the post-fee PPS. The basket is set on the first deposit, reset by a fee-paying crystallize, and re-split at the new weight (value kept) when `targetWeight` changes. It is rounded up so rounding never counts as outperformance.
- **curator**: `proposeParams` (checked against immutable Bounds and the code limits in ParamsLib), anyone can `activateParams` after `paramDelayBlocks`, which also syncs the hook. `setDepositsPaused`. The dislocation caps (basisCap, spreadCap, gapCap) also gate every vault action, so Bounds fixes a ceiling for each. The curator can't move funds, change the Core account, pause redemptions, exceed Bounds, or skip the delay. There is no owner or admin.

## Tests

```
cd contracts
forge build --sizes
forge test                         # all suites, fuzz runs 1000
FOUNDRY_PROFILE=ci forge test      # fuzz runs 10,000
forge snapshot                     # .gas-snapshot; hot paths also in snapshots/GasTest.json
python3 -I test/vectors/gen_fee_vectors.py > test/vectors/fee_vectors.json
```

| Suite | What it covers |
|---|---|
| `test/unit/FeeMath.t.sol` | Live mainnet and testnet values pinned (refPrice 62.8445e18, oracle 62.8535e18, refSqrtPriceX96 628,079,977,837,517,084,947,467 for P_int 62,845,000); the JSON vectors; fuzz: fee within bounds, poolPrice never reverts, inventory term monotone |
| `test/vectors/fee_vectors.json` | Version 2: 36 fee cases, 8 skew cases, 6 refSqrt cases generated by an independent Python implementation of the NatSpec spec (`gen_fee_vectors.py`). `market.szDecimalsPerp` scales the oracle price. FeeMath matches all of them; packages/sdk runs the same file against its TypeScript port |
| `test/unit/HyperCoreReader.t.sol` | Every read under every failure mode (revert, empty, gas burn, zero, wrong length, oversized word); gas cost of a burning read is capped |
| `test/unit/CoreActions.t.sol` | Action 1 / 11 / 13 byte layout, including one order written out by hand and cross-checked against hyper-evm-lib's encoding; tick and lot rules; unit conversions; Mandate / Params / Bounds validation field by field |
| `test/CoreAgent.t.sol` | Access control; every whitelist rejection; exact bytes; bridging; fuzz: only whitelisted actions for any input |
| `test/Hook.t.sol` | Permissions vs address bits; one pool; only the vault adds liquidity; fee == FeeMath == PoolManager `Swap.fee` in both directions; fallback under every read failure mode; DISLOCATED; toxic gap; override flag; starved reads revert instead of falling back; fast loop: exact order bytes, one dispatch per block, cooldown, delayed fill, silent ALO rejection, TTL and reprice cancels, IOC past hardBand, buy side, inactive account, reverting CoreWriter, failing NAV read, gas floor, transit, cache refresh |
| `test/Vault.t.sol` | Dead shares; proportional deposits with refunds; single-sided deposits mint nothing; msg.value excluded from NAV; every guard on every vault action (and which actions a transfer in flight locks); redeem with Core claim; partial claims, then sweep, then the rest; HYPE gas gating USDC transfers; NAV conservation; sweep amounts, landing and cooldown; recenter range; claims kept idle and funded by recenter; crystallize with and without outperformance; curator delay and bounds; deposits paused while redemptions work |
| `test/Integration.t.sol` | Full lifecycle: deposit, sweep, recenter, swaps both ways (fee == FeeMath), HyperCore move, skew, maker order with exact bytes, delayed fill, NAV update, redeem with claim, sweep, claim, crystallize. Plus the testnet preset on the live testnet book |
| `test/fuzz/SwapPathFuzz.t.sol` | Any read failure mode on any precompile, any market, any swap: beforeSwap and the real swap never revert; fee has the override flag and stays within caps |
| `test/audit/AuditRegression.t.sol` | The independent audit's proofs of concept with their assertions turned around (see [Audit](#audit)), plus a CoreWriter delay longer than the cooldown, a cancel that never lands, and the cap ceilings |
| `test/invariant/` | Handler with deposits, redemptions, claims, swaps, arbitrage, pokes, fills, sweeps, recenters, crystallizations, market moves, guard probes, attacks, and a resting order followed by large redemptions and a fill. `fail_on_revert = true`: every protocol call is in try/catch, so any revert is a harness bug |
| `test/PostQuantumCurator.t.sol` | 37 tests: valid execute; every tampering (data, target, leaf, each proof element, each of the 67 signature words, seed, chain id, contract address); leaf reuse; range and proof length; hybrid operator and open relay; rotation only through execute, new epoch, old signatures dead; verbatim revert bubbling with the leaf left unused; leaf marked used before the call (re-entrancy); fuzz round trips and assembly-vs-reference verifier; the real vault with this contract as curator (propose, delay, activate; direct `proposeParams` reverts `NotCurator`; a bounds violation leaves the leaf unused); gas at heights 4 and 10 |
| `test/vectors/hashsig_vector.json` | Generated by the SDK's TypeScript signer (`pnpm --filter @counterbook/sdk gen:hashsig-vector`); the Solidity verifier and test signer reproduce every field |
| `test/Sizes.t.sol`, `test/Gas.t.sol` | EIP-170 sizes including VaultLib; gas of the hot paths |

Mocks: `test/utils/Mocks.sol` etches precompile mocks at `0x801/0x807/0x808/0x80e/0x810` with modes normal, revert, empty, gas burn, zero, bad length and oversized word, and a CoreWriter mock at `0x3333...` that records raw actions. `test/utils/HyperCoreSim.sol` is the exchange simulator: CoreWriter actions and bridge credits take effect two blocks later, an ALO that would cross on arrival is rejected silently, resting orders hold funds until filled or cancelled, IOCs fill at the touch, a USDC Core-to-EVM transfer fails without HYPE on Core, the delay is configurable (`setDelay`), and cancels can be dropped (`setDropCancels`). hyper-evm-lib's CoreSimulatorLib doesn't model the delay or ALO rejection, so it isn't used.

### Invariants (PROTOCOL_DESIGN 12.1)

| | Invariant | Proved by |
|---|---|---|
| I1 | beforeSwap never reverts because of a read | `testFuzz_beforeSwapNeverRevertsAndSetsOverride`, `testFuzz_realSwapNeverRevertsOnReads`, `test_fallbackFeeOnEveryReadFailureMode`, `invariant_swapsNeverRevert` |
| I2 | Every beforeSwap return has OVERRIDE_FEE_FLAG; fee <= maxFee <= cap | `testFuzz_beforeSwapNeverRevertsAndSetsOverride`, `testFuzz_feeWithinBounds`, `invariant_feeWithinCap` |
| I3 | Only the vault can add liquidity | `test_onlyVaultAddsLiquidity`, `invariant_onlyVaultLiquidity` |
| I4 | Nobody can move vault assets to an arbitrary address | `test_onlyHookOrVault`, `test_withdrawGoesOnlyToVault`, `invariant_noFundsToStrangers` |
| I5 | CoreAgent only encodes whitelisted actions | `testFuzz_onlyWhitelistedActions`, `invariant_agentOnlyWhitelisted` |
| I6 | NAV-priced actions revert when any guard fails | `test_guardsRevertOnEveryReadFailure`, `test_guardsRevertOnBasisSpreadGapTransit`, `invariant_guardsHold` |
| I7 | NAV per share conserved across deposit and redeem, within the rounding of NAV itself (the position is valued with floor rounding, so one operation can move NAV by about 1 raw unit of each token) | `test_navConservedAcrossDepositAndRedeem`, `test_F1_deficitChargedToRedeemer`, `test_F2_depositRedeemIsNotASwap`, `invariant_navConserved` |
| I8 | At most one order dispatch per block, and never a second order while one may still be live | `test_onePerBlockAndCooldown`, `test_delayLongerThanCooldownNoDoubleOrder`, `test_cancelThatDoesNotLandIsRetried` |
| | Liabilities never exceed assets | `invariant_claimsBacked` |

### Gas (forge, with mocks)

| Path | Gas |
|---|---|
| `beforeSwap` alone | 88,306 |
| Swap, no dispatch (PoolSwapTest, whole call) | 226,465 |
| Swap that dispatches a maker order | 458,503 |
| `poke()` that dispatches | 294,653 |
| `vault.nav()` | 132,593 |
| deposit / redeem / recenter / sweep | 239,752 / 370,284 / 284,051 / 444,735 |
| Hash-based signature verification (`HashSig.computeRoot`), typical / worst-case digest | 91,922 / 158,642 |
| `PostQuantumCurator.execute(proposeParams)`, height 10, whole transaction | 378,404 |

The precompiles and CoreWriter are mocks, so these numbers aren't HyperEVM's: on chain a precompile read costs `2000 + 65 * (input + output bytes)` per the docs, and the CoreWriter's own cost isn't modelled. Treat them as relative.

### Sizes (runtime, bytes; limit 24,576)

CounterbookHook 20,358 · VaultLib 20,902 · CounterbookVault 18,253 · CoreAgent 5,881.

## Deploy runbook (testnet 998, the current target)

Nothing in this repo broadcasts by itself. Each step below that sends a transaction or moves funds needs the integrator's approval.

1. **Keystore.** `cast wallet import counterbook-testnet --interactive`, then always sign with `--account counterbook-testnet --password-file ~/.foundry/counterbook-testnet.pw`. Never pass a raw private key.
2. **Big blocks.** Each deployment transaction is above the small-block limit (testnet `eth_getBlockByNumber` reports `gasLimit` 3,000,000; forge's dry run on a 998 fork estimates VaultLib 6.3M, PoolManager 5.2M, hook 6.6M, vault 8.0M gas). Enable big blocks for the deployer with `node tools/hl-actions/big-blocks.mjs --account counterbook-testnet --password-file ~/.foundry/counterbook-testnet.pw` (HyperCore action `evmUserModify { usingBigBlocks: true }`; `--off` to switch back). See the HyperEVM dual-block docs for the current big-block gas limit.
3. **Reference price.** Read the BBO the pool will be initialized at:
   `cast call 0x000000000000000000000000000000000000080e $(cast abi-encode "f(uint32)" 11035) --rpc-url https://rpc.hyperliquid-testnet.xyz/evm` and decode the two words as `REF_BID`, `REF_ASK`. (Forge simulates without precompiles, so the script can't read them.)
4. **Dry run.**
   ```
   REF_BID=... REF_ASK=... CURATOR=0x... PROTOCOL_FEE_RECIPIENT=0x... \
   forge script script/Deploy.s.sol:DeployTestnet --rpc-url hyperevm_testnet \
     --account counterbook-testnet --password-file ~/.foundry/counterbook-testnet.pw --sender <deployer>
   ```
   It deploys (in simulation) PoolManager, StateView, VaultLib, the hook at a mined CREATE2 address, the vault (and its CoreAgent), wires the hook and initializes the pool at the reference sqrt price. A dry run writes only `deployments/998.dry-run.json` and `deployments/998.sdk.dry-run.json` (gitignored). The PoolManager is deployed by us because Uniswap has no v4 deployment on 998; Uniswap v4 core is BUSL-1.1, so this is for testnet use only.
5. **Broadcast** (approval required): the same command plus `--broadcast`. A broadcast writes `contracts/deployments/998.json` and `packages/sdk/src/deployments/998.json` (SDK format: `hook, vault, coreAgent, poolId, poolKey{currency0, currency1, fee, tickSpacing, hooks}, deployBlock, txs, uniswap{poolManager, stateView}`). Then fill `txs` and the real `deployBlock` from the receipts: `python3 -I script/record-deployment.py 998`.
6. **Activate the CoreAgent on HyperCore.** "Unactivated accounts cannot send CoreWriter actions": send at least 1 USDC to the CoreAgent's address on HyperCore (a spot send from a funded Core account). Check `cast call 0x0000000000000000000000000000000000000810 $(cast abi-encode "f(address)" <coreAgent>)` returns true. Add the activation tx hash to the SDK file's `txs.activateCore`.
7. **Seed.** The first `deposit` sets the vault's composition: send HYPE (msg.value) and USDC (approve first) in the ratio you want, usually 50/50 by value at the reference price. Later deposits are proportional; use `quoteDeposit` to size them. Then `sweep()` to fund the Core float (this also puts HYPE on Core, which pays for USDC transfers back); wait until `inTransit()` is false (the credits landed) and check `nav().core0/core1`; then `recenter()`.
8. **First order.** Move the vault past softBand (or wait for HyperCore to move), then a swap or `poke()` dispatches an ALO. Record the EVM tx hash (`txs.firstOrder`) and find the order in HyperCore `openOrders` for the CoreAgent address (cloid from `MakerOrderPlaced`).
9. If the deployer should stop using big blocks: `node tools/hl-actions/big-blocks.mjs ... --off`.

Mainnet (999) uses `DeployMainnet` with Uniswap's PoolManager `0x12D4Fd9C5DeDd00ab8a0bCe2CF0167bbf94b6B1F` (no PoolManager or StateView deployed; set `STATE_VIEW` to record Uniswap's). Its dry run against a 999 fork passes; it isn't the current target and stays unbroadcast.

## Deviations from PROTOCOL_DESIGN

- **Core to EVM uses action 13 (sendAsset), not action 6.** Hyperliquid's transfers page and hyper-evm-lib's `bridgeToEvm` use sendAsset to the system address. Action 6 isn't reachable.
- **Core HYPE reserve.** Not in the design: the vault keeps `coreHypeReserveWei` on Core because non-HYPE Core-to-EVM transfers are paid in HYPE.
- **Skew model.** Design 6.2 estimates the skew from Core balances plus EVM deltas from `BalanceDelta`. Because NAV (6.1) values the position at the reference price, a swap's raw delta would count a pool displacement that arbitrage undoes. The hook instead caches the position and the off-position inventory and values them at the fresh reference; `BalanceDelta` only accrues the swap's LP fee.
- **Extra deployment constants** (`HookConfig`, `VaultConfig`): reprice tolerance, IOC slippage, the loop's gas floor, the vault's gap tolerance, the agent's order band, transit window, recenter cooldown, Core HYPE reserve. The design names some of these without a home in `Params`; `Params` is unchanged. `Bounds` gained ceilings for the three dislocation caps, and `MandateConfig` the perp's szDecimals.
- **Deposits are proportional** to the vault's composition (design 8 values any mix at the reference price, which made deposit + redeem a fee-free swap).
- **Read failures.** Zero is a valid balance and a valid "account does not exist", so only prices fail on zero. A crossed book (`bid > ask`) counts as a failed read. In FALLBACK, `SwapPriced` reports zero gap and spread.
- **beforeSwap needs 100,000 gas** (`MIN_SWAP_GAS`) and otherwise reverts, so a caller can't starve the reads to force the cheaper fallback fee.
- **Deposits go to idle**; `recenter()` (permissionless, cooldown only) deploys them and first moves the empty pool to the reference. The design's "recenter when the tick leaves the inner band" trigger isn't implemented.
- **In-flight accounting.** A sweep's transfer counts until it is observed on the other venue (hard end `transitUntil`). Only deposits and crystallize wait for it; the design locked redemptions and recenter as well.
- **HODL basket** is set at the first deposit, reset by a fee-paying crystallize and re-split when `targetWeight` changes; it is not reset on deposits (that would let anyone erase the high-water mark).

## Known limitations

- Order state is inferred from balances. A silently rejected ALO is indistinguishable from one still in flight, so the loop waits `ttlBlocks` before sending a replacement.
- In-flight detection compares HyperCore balances with their value at the sweep. A resting order filling during that window can make an EVM-to-Core transfer look landed early or late; the `transitUntil` deadline bounds it. The fast loop doesn't trade while a transfer is in flight.
- Wallets estimating gas tend to send swaps below `minGasForLoop` (650k), so in practice the fast loop mostly runs through `poke()` (design open question 3).
- Redemptions and deposits revert while HyperCore reads fail or the book is dislocated. There's no emergency exit in v0.
- Claims are first come, first served on EVM balances; a claim HyperCore can't pay (Core holdings sold, or held in an order) waits for a recenter, a fill or a cancel.
- A depositor entering while the vault is above its HODL benchmark shares the next performance fee (no equalization).
- Deposit-then-redeem while the pool sits within `gapTolerance` of the reference still returns the position's real composition at the pool price; the difference from the reference valuation is second order in the gap (about gap^2 / (2w) of the redeemed position).
- The USDC Core-to-EVM path, the HYPE system-transfer credit and the transfer-gas charge follow the docs and hyper-evm-lib but haven't been exercised on chain yet.
- The `invariant_navConserved` failure seen in the first round was valuation rounding (one raw unit of USDC across the whole NAV), now covered by the documented tolerance.
- One independent review (below), not a professional audit. Don't take outside deposits before a professional audit.

## Audit

An independent read-only review of `src/` (2026-11-29) reported the findings below; the integrator reproduced all ten proofs of concept. Each is fixed, and `test/audit/AuditRegression.t.sol` keeps the proof of concept with its assertion turned around.

| Finding | Fix | Regression test |
|---|---|---|
| H-1 Claims deficit not charged to the redeemer (`_split`'s deficit branch was unreachable), so remaining holders paid for Core funds sold while claims were open | The deficit is withheld from the redeemer's principal plus idle share. New orders exclude Core balances owed to claimants beyond EVM idle | `test_F1_deficitChargedToRedeemer`, `test_H1_ordersSkipClaimOwedBalances`, invariant handler `restingThenRedeem` |
| M-1 Deposit then redeem was a fee-free swap at the reference mid | Deposits are proportional to the vault's composition (limiting side, the rest refunded); `quoteDeposit` added | `test_F2_depositRedeemIsNotASwap`, `test_depositIsProportionalAndRefundsExcess` |
| M-2 Dust redemption plus permissionless sweep kept every NAV-priced action locked | Only deposits and crystallize wait for a transfer; the lock ends when the transfer is observed; sweep cooldown `4 * transitBlocks`; claims pulls of at least 10 USDC of value | `test_F3_transitLockGriefingBounded`, `test_guardsRevertOnBasisSpreadGapTransit` |
| M-3 Recenter could leave zero liquidity; an empty pool's price moves for free and blocked every guarded action | Recenter moves the empty pool to the reference inside its own unlock, reserves claims in two tiers, never leaves zero liquidity; the gap guard is skipped when the pool price can't change the position's composition | `test_F4_emptyPoolFreeMoveDoesNotBlock`, `test_F4b_recenterKeepsLiquidity`, `test_recenterFundsClaimShortfallFromPosition` |
| L-1 Transfers in flight were double counted once the credit landed | In-flight amounts count only until observed on the other venue; the hook doesn't refresh its cache or trade meanwhile | `test_F5_noTransitDoubleCount`, `test_sweepFundsCoreFloat` |
| L-2 A targetWeight change paid the curator for directional exposure | `activateParams` re-splits the HODL basket at the new weight, keeping its value | `test_F6_noFeeOnWeightChange` |
| L-3 Claims were all-or-nothing and could include the never-pulled Core HYPE reserve | Partial claims per token; the reserve is excluded from claims | `test_F7_fullExitClaimPaid`, `test_claimAfterSweepBringsCoreFundsBack` |
| I-1 A second order could go out while the first was in flight or a cancel hadn't landed | Order record kept until HyperCore shows it gone; cancel retried; new orders only when nothing rests | `test_delayLongerThanCooldownNoDoubleOrder`, `test_cancelThatDoesNotLandIsRetried`, `test_silentAloRejection`, `test_ttlCancel` |
| I-2 The curator could raise the dislocation caps to 100% | `Bounds.maxBasisCap / maxSpreadCap / maxGapCap` | `test_I2_capsBounded`, `test_paramsRejectEachField` |
| I-3 Rebalancing is capped by the Core float: `sweep()` cannot move pool-leg funds, so the loop can stall at a skew the float cannot correct | Known limitation; the float target and sweep band bound how far the loop can correct between recenters | none (behavioural limit) |
| I-4 `sweep()` was not gated on the CoreAgent's account being active; first deposits of 1 USDC or less to new accounts are reported to fail silently (third-party report, unverified) | Sweep pulls only from an active Core account (`coreUserExists`); pushes are still allowed because they fund the account | `test_quoteTransferNeedsCoreHypeReserve` (gating path); no dedicated inactive-account test |
| I-5 USDC pulls were gated on the configured reserve, not the transfer cost | Gate on 2 x 200k gas at `block.basefee`, in Core HYPE wei | `test_quoteTransferNeedsCoreHypeReserve` |
| I-6 The oracle price used the spot szDecimals | `MandateConfig.szDecimalsPerp`; FeeMath `Market.szDecimalsPerp`; vectors version 2 | `test_feeVectors` (case "perp szDecimals differs from spot") |

## Credits

- [Uniswap v4](https://github.com/Uniswap/v4-core) core and periphery (PoolManager, StateLibrary, LiquidityAmounts, HookMiner, StateView).
- [OpenZeppelin uniswap-hooks](https://github.com/OpenZeppelin/uniswap-hooks): `BaseHook`.
- [hyper-evm-lib](https://github.com/hyperliquid-dev/hyper-evm-lib) by Obsidian: CoreWriter encodings and the bridge logic mirrored in CoreAgent and VaultLib (`bridgeToCore` via `0x2222...2222` and CoreDepositWallet `deposit(amount, type(uint32).max)`, `bridgeToEvm` via sendAsset to the system address, and the HYPE-on-Core requirement for non-HYPE transfers).
- [Aven](https://github.com/SATISH-JALAN/Aven): the gap fee from the in-block HyperCore price, and the recompute-the-fee-from-events verifier pattern.
- Bunni v2: reference design for hook-managed Uniswap v4 liquidity (no code reused).
