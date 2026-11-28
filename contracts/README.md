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
ref     = bboMid * 1e18 / 10^(8 - szDecimals)        oracle = oraclePx * 1e18 / 10^(6 - szDecimals)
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

**NAV** (VaultLib.nav) = position amounts at the HyperCore reference sqrt price (plus fees accrued but not collected) + EVM idle (vault and agent) + HyperCore spot totals (`0x801`, holds included) + EVM-to-Core amounts in flight - outstanding claims. The reference price can't be moved by an EVM transaction within a block. Skew = `(value0 * 1e6 - targetWeight * NAV) / NAV`.

Because the position is valued at the reference price, a swap does not change the vault's skew: arbitrage returns the pool to the reference and the position to the same composition. Skew moves when the reference moves (the position's composition follows the price), on HyperCore fills, and on deposits or redemptions. The hook caches the position (ticks, liquidity) and the net inventory outside the position principal, and recomputes the skew at the fresh reference price on every swap. `afterSwap` uses the swap's `BalanceDelta` to add the LP fee it paid to the cache. The vault pushes the cache after every action that changes it; the fast loop refreshes it from a full read.

**Fast loop** (afterSwap, or permissionless `poke()`): only once `cooldownBlocks` have passed since the last dispatch (so at most one dispatch per block) and, in a swap, only when `gasleft() > minGasForLoop`. Then:
1. Cheap pre-check on the cached skew. A swap with |skew| <= softBand and no live order stops here.
2. Full read: `vault.nav()`, `vault.position()`, `coreAgent.coreAccountActive()`, BBO. Nothing is sent while a sweep is in flight or the Core account is inactive.
3. A live order with `hold == 0` is treated as filled or rejected (cleared, `MakerOrderCancelled(reason 3)`). A resting order past `ttlBlocks` or more than `repriceTol` from the mid is cancelled (action 11), and the loop returns: cancel before place.
4. If |skew| > softBand: sell base when long, buy when short. Size is `min(|skew|, maxOrderFraction) * NAV / P`, capped by free Core balance (and the Core HYPE reserve), rounded down to the lot, with at least 10 USDC notional. Up to `hardBand` it is an ALO `offsetTicks` behind the touch; past `hardBand` it is an IOC limited to `maxSlippage` from the mid. `cloid = keccak256(block.number, nonce) | 1`.

Every external call in the loop is `try/catch` with a gas stipend (`NAV_GAS`, `EXISTS_GAS`, `AGENT_GAS`), so a failing or expensive callee can't revert the swap. The hook never learns whether an order filled; NAV comes from balances, so a missed fill only delays the next rebalance.

**Slow loop** (`sweep()`, permissionless): per token, first bring HyperCore funds back to cover claims that EVM idle can't, otherwise move the Core float toward `coreFloatTarget * NAV` (split at the target weight) when it is outside +-25%. EVM to Core: native HYPE to `0x2222...2222`, USDC through Circle's CoreDepositWallet `deposit(amount, type(uint32).max)`, mirroring hyper-evm-lib's `CoreWriterLib.bridgeToCore`. Core to EVM: action 13 `sendAsset(systemAddress, address(0), spotDex, spotDex, token, wei)`, mirroring `CoreWriterLib.bridgeToEvm`; the credit arrives on the CoreAgent's EVM address and is pulled into the vault. A non-HYPE Core-to-EVM transfer is paid in HYPE held on Core, so the vault keeps `coreHypeReserveWei` (0.01 HYPE) there: sell orders and sweeps never spend it, and a USDC transfer is only sent while it is present. A sweep locks deposit, redeem, recenter and crystallize for `transitBlocks`.

## CoreAgent action whitelist

| Action | Constraints | Caller |
|---|---|---|
| 1 limit order | `asset == spotAsset`, `reduceOnly == false`, tif in {1 ALO, 3 IOC}, price on a valid tick and within `maxOrderDeviation` of the live BBO mid, size a whole lot, notional >= 10, enough free Core balance (sells keep the HYPE reserve) | hook, vault |
| 11 cancel by cloid | `asset == spotAsset` | hook, vault |
| 13 send asset | destination is the HYPE system address `0x2222...2222` with the HYPE token, or `0x2000...0000 + quoteToken` with the quote token; `subAccount == 0`; source and destination dex both `type(uint32).max` (spot) | vault |

There is no generic passthrough and no encoder for any other action: 2 (vault transfer), 3/4/5 (staking), 6 (spot send), 7 (USD class transfer), 9 (add API wallet), 12 (builder fee), 15 (borrow/lend) are unreachable. Bridging EVM to Core and returning EVM balances can only go to the system addresses, the CoreDepositWallet, or the vault.

## Vault

- **deposit / redeem / recenter / crystallize** revert unless: no transfer in flight, every read OK (`ReadsFailed`), basis <= basisCap (`BasisTooWide`), spread <= spreadCap (`SpreadTooWide`), |gap| <= gapTolerance (`GapTooWide`), and `InTransit` otherwise. `sweep` checks reads, basis and spread.
- **deposit**: any mix, valued at the reference price; `shares = value * supply / NAV`. msg.value is excluded from NAV during its own deposit. The first deposit mints `DEAD_SHARES` to `0x...dEaD` and requires at least 0.001 USDC of value. Deposits land in EVM idle; `recenter()` puts idle into the position.
- **redeem**: with `f = shares / supply`, pays at once the principal of `f` of the position plus `f` of free EVM idle (idle beyond outstanding claims), and records a claim on `f` of the Core float net of claims EVM idle doesn't cover. `claim(to)` pays a whole claim once EVM balances cover it; `sweep()` (or a recenter, which reserves claims out of the liquidity it removes) brings funds back. Redemptions can't be paused.
- **recenter**: removes the position and adds the most liquidity the free balances allow in `[P(1-w), P(1+w)]` around the reference, widened to tick spacing. Never swaps. Cooldown `recenterCooldownBlocks`.
- **crystallize** (design 9.3): if PPS > HODL benchmark `b*P + q`, mints `F * supply / (NAV - F)` shares (F = perf fee share of the outperformance) split protocol / curator, then resets the basket at the post-fee PPS. The basket is set on the first deposit and only reset by a fee-paying crystallize; it is rounded up so rounding never counts as outperformance.
- **curator**: `proposeParams` (checked against immutable Bounds and the code limits in ParamsLib), anyone can `activateParams` after `paramDelayBlocks`, which also syncs the hook. `setDepositsPaused`. The curator can't move funds, change the Core account, pause redemptions, exceed Bounds, or skip the delay. There is no owner or admin.

## Tests

```
cd contracts
forge build --sizes
forge test                         # 118 tests, 14 suites, fuzz runs 1000
FOUNDRY_PROFILE=ci forge test      # fuzz runs 10,000
forge snapshot                     # .gas-snapshot; hot paths also in snapshots/GasTest.json
python3 -I test/vectors/gen_fee_vectors.py > test/vectors/fee_vectors.json
```

| Suite | What it covers |
|---|---|
| `test/unit/FeeMath.t.sol` | Live mainnet and testnet values pinned (refPrice 62.8445e18, oracle 62.8535e18, refSqrtPriceX96 628,079,977,837,517,084,947,467 for P_int 62,845,000); the JSON vectors; fuzz: fee within bounds, poolPrice never reverts, inventory term monotone |
| `test/vectors/fee_vectors.json` | 35 fee cases, 8 skew cases, 6 refSqrt cases generated by an independent Python implementation of the NatSpec spec (`gen_fee_vectors.py`). FeeMath matches all of them; packages/sdk runs the same file against its TypeScript port |
| `test/unit/HyperCoreReader.t.sol` | Every read under every failure mode (revert, empty, gas burn, zero, wrong length, oversized word); gas cost of a burning read is capped |
| `test/unit/CoreActions.t.sol` | Action 1 / 11 / 13 byte layout, including one order written out by hand and cross-checked against hyper-evm-lib's encoding; tick and lot rules; unit conversions; Mandate / Params / Bounds validation field by field |
| `test/CoreAgent.t.sol` | Access control; every whitelist rejection; exact bytes; bridging; fuzz: only whitelisted actions for any input |
| `test/Hook.t.sol` | Permissions vs address bits; one pool; only the vault adds liquidity; fee == FeeMath == PoolManager `Swap.fee` in both directions; fallback under every read failure mode; DISLOCATED; toxic gap; override flag; starved reads revert instead of falling back; fast loop: exact order bytes, one dispatch per block, cooldown, delayed fill, silent ALO rejection, TTL and reprice cancels, IOC past hardBand, buy side, inactive account, reverting CoreWriter, failing NAV read, gas floor, transit, cache refresh |
| `test/Vault.t.sol` | Dead shares, pro-rata and single-sided deposits, msg.value excluded from NAV; every guard on every NAV-priced action; redeem with Core claim; sweep then claim; HYPE reserve gating USDC transfers; NAV conservation; sweep amounts; recenter range and no swap; claims kept idle and funded by recenter; crystallize with and without outperformance; curator delay and bounds; deposits paused while redemptions work |
| `test/Integration.t.sol` | Full lifecycle: deposit, sweep, recenter, swaps both ways (fee == FeeMath), HyperCore move, skew, maker order with exact bytes, delayed fill, NAV update, redeem with claim, sweep, claim, crystallize. Plus the testnet preset on the live testnet book |
| `test/fuzz/SwapPathFuzz.t.sol` | Any read failure mode on any precompile, any market, any swap: beforeSwap and the real swap never revert; fee has the override flag and stays within caps |
| `test/invariant/` | Handler with deposits, redemptions, claims, swaps, arbitrage, pokes, fills, sweeps, recenters, crystallizations, market moves, guard probes and attacks |
| `test/Sizes.t.sol`, `test/Gas.t.sol` | EIP-170 sizes including VaultLib; gas of the hot paths |

Mocks: `test/utils/Mocks.sol` etches precompile mocks at `0x801/0x807/0x808/0x80e/0x810` with modes normal, revert, empty, gas burn, zero, bad length and oversized word, and a CoreWriter mock at `0x3333...` that records raw actions. `test/utils/HyperCoreSim.sol` is the exchange simulator: CoreWriter actions and bridge credits take effect two blocks later, an ALO that would cross on arrival is rejected silently, resting orders hold funds until filled or cancelled, IOCs fill at the touch, and a USDC Core-to-EVM transfer fails without HYPE on Core. hyper-evm-lib's CoreSimulatorLib doesn't model the delay or ALO rejection, so it isn't used.

### Invariants (PROTOCOL_DESIGN 12.1)

| | Invariant | Proved by |
|---|---|---|
| I1 | beforeSwap never reverts because of a read | `testFuzz_beforeSwapNeverRevertsAndSetsOverride`, `testFuzz_realSwapNeverRevertsOnReads`, `test_fallbackFeeOnEveryReadFailureMode`, `invariant_swapsNeverRevert` |
| I2 | Every beforeSwap return has OVERRIDE_FEE_FLAG; fee <= maxFee <= cap | `testFuzz_beforeSwapNeverRevertsAndSetsOverride`, `testFuzz_feeWithinBounds`, `invariant_feeWithinCap` |
| I3 | Only the vault can add liquidity | `test_onlyVaultAddsLiquidity`, `invariant_onlyVaultLiquidity` |
| I4 | Nobody can move vault assets to an arbitrary address | `test_onlyHookOrVault`, `test_withdrawGoesOnlyToVault`, `invariant_noFundsToStrangers` |
| I5 | CoreAgent only encodes whitelisted actions | `testFuzz_onlyWhitelistedActions`, `invariant_agentOnlyWhitelisted` |
| I6 | NAV-priced actions revert when any guard fails | `test_guardsRevertOnEveryReadFailure`, `test_guardsRevertOnBasisSpreadGapTransit`, `invariant_guardsHold` |
| I7 | NAV per share conserved across deposit and redeem | `test_navConservedAcrossDepositAndRedeem`, `invariant_navConserved` |
| I8 | At most one order dispatch per block | `test_onePerBlockAndCooldown` |
| | Liabilities never exceed assets | `invariant_claimsBacked` |

### Gas (forge, with mocks)

| Path | Gas |
|---|---|
| `beforeSwap` alone | 88,232 |
| Swap, no dispatch (PoolSwapTest, whole call) | 226,132 |
| Swap that dispatches a maker order | 435,189 |
| `poke()` that dispatches | 271,683 |
| `vault.nav()` | 132,143 |
| deposit / redeem / recenter / sweep | 228,168 / 364,504 / 275,938 / 373,428 |

The precompiles and CoreWriter are mocks, so these numbers aren't HyperEVM's: on chain a precompile read costs `2000 + 65 * (input + output bytes)` per the docs, and the CoreWriter's own cost isn't modelled. Treat them as relative.

### Sizes (runtime, bytes; limit 24,576)

CounterbookHook 20,469 · VaultLib 19,489 · CounterbookVault 16,900 · CoreAgent 5,881.

## Deploy runbook (testnet 998, the current target)

Nothing in this repo broadcasts by itself. Each step below that sends a transaction or moves funds needs the integrator's approval.

1. **Keystore.** `cast wallet import counterbook-testnet --interactive`, then always sign with `--account counterbook-testnet --password-file ~/.foundry/counterbook-testnet.pw`. Never pass a raw private key.
2. **Big blocks.** Each deployment transaction is above the small-block limit (testnet `eth_getBlockByNumber` reports `gasLimit` 3,000,000; forge's dry run estimates VaultLib 6.2M, PoolManager 5.2M, hook 6.2M, vault 7.6M). Enable big blocks for the deployer with `node tools/hl-actions/big-blocks.mjs --account counterbook-testnet --password-file ~/.foundry/counterbook-testnet.pw` (HyperCore action `evmUserModify { usingBigBlocks: true }`; `--off` to switch back). See the HyperEVM dual-block docs for the current big-block gas limit.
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
7. **Seed.** `deposit` HYPE (msg.value) and USDC (approve first); `sweep()` to fund the Core float (this also puts HYPE on Core, which covers the `coreHypeReserveWei` needed for USDC transfers back); wait `transitBlocks` (5) and check `nav().core0/core1`; `recenter()`.
8. **First order.** Move the vault past softBand (or wait for HyperCore to move), then a swap or `poke()` dispatches an ALO. Record the EVM tx hash (`txs.firstOrder`) and find the order in HyperCore `openOrders` for the CoreAgent address (cloid from `MakerOrderPlaced`).
9. If the deployer should stop using big blocks: `node tools/hl-actions/big-blocks.mjs ... --off`.

Mainnet (999) uses `DeployMainnet` with Uniswap's PoolManager `0x12D4Fd9C5DeDd00ab8a0bCe2CF0167bbf94b6B1F` (no PoolManager or StateView deployed; set `STATE_VIEW` to record Uniswap's). Its dry run against a 999 fork passes; it isn't the current target and stays unbroadcast.

## Deviations from PROTOCOL_DESIGN

- **Core to EVM uses action 13 (sendAsset), not action 6.** Hyperliquid's transfers page and hyper-evm-lib's `bridgeToEvm` use sendAsset to the system address. Action 6 isn't reachable.
- **Core HYPE reserve.** Not in the design: the vault keeps `coreHypeReserveWei` on Core because non-HYPE Core-to-EVM transfers are paid in HYPE.
- **Skew model.** Design 6.2 estimates the skew from Core balances plus EVM deltas from `BalanceDelta`. Because NAV (6.1) values the position at the reference price, a swap's raw delta would count a pool displacement that arbitrage undoes. The hook instead caches the position and the off-position inventory and values them at the fresh reference; `BalanceDelta` only accrues the swap's LP fee.
- **Extra deployment constants** (`HookConfig`, `VaultConfig`): reprice tolerance, IOC slippage, the loop's gas floor, the vault's gap tolerance, the agent's order band, transit window, recenter cooldown, Core HYPE reserve. The design names some of these without a home in `Params`; `Params` is unchanged.
- **Read failures.** Zero is a valid balance and a valid "account does not exist", so only prices fail on zero. A crossed book (`bid > ask`) counts as a failed read. In FALLBACK, `SwapPriced` reports zero gap and spread.
- **beforeSwap needs 100,000 gas** (`MIN_SWAP_GAS`) and otherwise reverts, so a caller can't starve the reads to force the cheaper fallback fee.
- **Deposits go to idle**; `recenter()` (permissionless, cooldown only, guarded) deploys them. The design's "recenter when the tick leaves the inner band" trigger isn't implemented.
- **In-flight accounting.** EVM-to-Core amounts count in NAV until `transitUntil`; Core-to-EVM amounts aren't tracked separately. NAV-priced actions are locked for the whole window.
- **HODL basket** is set at the first deposit and reset only by a fee-paying crystallize (resetting on every deposit would let anyone erase the high-water mark).

## Known limitations

- Fills and rejections are inferred from `hold == 0`. Correct only if `cooldownBlocks` exceeds the CoreWriter delay (min cooldown 5 on mainnet Bounds).
- Wallets estimating gas tend to send swaps below `minGasForLoop` (650k), so in practice the fast loop mostly runs through `poke()` (design open question 3).
- Redemptions and deposits revert while HyperCore reads fail or the book is dislocated. There's no emergency exit in v0.
- Claims are first come, first served on EVM idle; a claim that HyperCore can't pay (Core holdings sold, everything held in orders) waits for a recenter or for orders to clear.
- A depositor entering while the vault is above its HODL benchmark shares the next performance fee (no equalization).
- NAV briefly double counts an EVM-to-Core amount that lands before `transitUntil`; no NAV-priced action can run in that window.
- The USDC Core-to-EVM path and the HYPE system-transfer credit follow the docs and hyper-evm-lib but haven't been exercised on chain yet.
- One early invariant campaign reported an `invariant_navConserved` violation. Replaying the shrunk sequence and about 20 further seeds didn't reproduce it; the handler now logs both paths if it reappears.
- `forge fmt --check` currently reports formatting diffs in `src/`, left untouched while `src/` is under review; run `forge fmt` afterwards.
- Unaudited. Don't take outside deposits before an audit.

## Credits

- [Uniswap v4](https://github.com/Uniswap/v4-core) core and periphery (PoolManager, StateLibrary, LiquidityAmounts, HookMiner, StateView).
- [OpenZeppelin uniswap-hooks](https://github.com/OpenZeppelin/uniswap-hooks): `BaseHook`.
- [hyper-evm-lib](https://github.com/hyperliquid-dev/hyper-evm-lib) by Obsidian: CoreWriter encodings and the bridge logic mirrored in CoreAgent and VaultLib (`bridgeToCore` via `0x2222...2222` and CoreDepositWallet `deposit(amount, type(uint32).max)`, `bridgeToEvm` via sendAsset to the system address, and the HYPE-on-Core requirement for non-HYPE transfers).
- [Aven](https://github.com/SATISH-JALAN/Aven): the gap fee from the in-block HyperCore price, and the recompute-the-fee-from-events verifier pattern.
- Bunni v2: reference design for hook-managed Uniswap v4 liquidity (no code reused).
