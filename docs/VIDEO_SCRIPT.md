# Demo video: narration script

This is the narration for the Counterbook demo video.

- **You record it in your own voice.** The UHI rules mark down AI voices and bar them from demo day.
- **Adapt the wording freely.** It's written to be said, not read word for word.
- **Every claim is backed by the repo.** Don't add claims that aren't.

The video has 13 segments. The visuals are captured separately (`tools/video/`), and you record one short audio clip per segment. The assembler places each clip over its segment. If your take runs longer than the segment, it holds the last frame so picture and voice stay in sync. Aim for the target length, but you don't need to hit it exactly.

Target total: about 4:45 (the hard limit is 5:00). Speak at a natural, slightly brisk pace; if a take runs long, the picture holds, but the total must stay under 5:00.

## How to record

1. Quiet room, same microphone and distance for every clip. Wired earbuds with a mic or a USB mic beat the laptop mic.
2. QuickTime Player, File, New Audio Recording. Or Voice Memos, then Share, Save to Files, as `.m4a`.
3. Start talking about half a second after you press record, and stop about half a second after you finish.
4. Save each clip as `S01.m4a` to `S13.m4a` in `tools/video/voice/` (create the folder; it isn't committed).
5. Re-record any single clip as often as you like. Then tell me, and I'll run `node tools/video/assemble.mjs`.

Optional: watch `tools/video/out/preview-silent.mp4` while rehearsing, to see what is on screen during each line.

Replace `[your name]` in S01.

---

## S01: Title (about 12 s). On screen: slide 1, "One inventory. Two venues."

> I'm [your name], and this is Counterbook, for the UHI11 Active Management and Curation track: curated Uniswap v4 liquidity that rebalances as a maker on Hyperliquid's order book.

## S02: Problem (about 22 s). On screen: slide 2.

> Liquidity providers lose twice. When the market moves somewhere else, the pool's price goes stale, and arbitrageurs trade against it at the LPs' expense. Then one-sided flow leaves the position skewed, and most managers fix that by swapping through AMMs, paying fees and slippage every time they rebalance.

## S03: Insight (about 22 s). On screen: slide 3.

> On Hyperliquid, the order book is chain state. A contract on HyperEVM can read HyperCore's best bid and ask in the same block, through a precompile, and it can place orders on that book through CoreWriter. No EVM transaction can move that in-block price, so it's a reference the hook can trust.

## S04: Mechanism (about 28 s). On screen: slide 4, the balance settling.

> Counterbook holds one inventory in two places: a Uniswap v4 position and a float on HyperCore's book. Every swap is priced from the book: a base fee plus the pool's gap to the book, the spread, and the vault's skew. The gap idea builds on Aven. Past its band, the vault posts a maker order instead of swapping through an AMM.

## S05: Curation (about 18 s). On screen: slide 5.

> A curator tunes the strategy, only inside immutable bounds and behind a delay, so depositors can exit first. NAV is computed on-chain across both venues, and the curator is paid only for beating a simple hold, with a high-water mark.

## S06: Post-quantum curator (about 30 s). On screen: slide 6, "One key steers the vault. It can be post-quantum."

> This week the NSA urged an immediate move to post-quantum cryptography. In Counterbook, one key matters: the curator's. Prices are read in-block, the book leg is contract code, and anyone can poke. So PostQuantumCurator can hold that role: it acts only on a hash-based one-time signature, verified on-chain. Its security rests on keccak alone: no elliptic curves, no lattices.

## S07: Devnet intro (about 15 s). On screen: the app, with the "Local devnet" banner and the market strip.

> Now the demo, with one caveat: nothing is deployed on-chain yet. This is the real contract code on a local chain, with real prices mirrored every second from HyperEVM mainnet, and simulated order-book fills.

## S08: Swaps (about 28 s). On screen: the fee pane and activity during the sell, buy and arbitrage swaps.

> Here's a swap selling HYPE into the pool. The fee pane splits the fee into base, gap, spread and skew, and the app checks it against the hook's own quote. It matches. After the sell, the pool sits below the book, so buying back costs more. The arbitrage that closes that gap pays the gap fee to the LPs.

## S09: Curator changes strategy (about 26 s). On screen: the curator pane with its hash-based key, then the countdown (sped up, marked).

> Now the curator changes strategy, from fifty to thirty-five percent HYPE. The change is signed with a hash-based one-time key and verified on-chain, spending one of its 1,024 keys. A replay reverts, and no ECDSA key can call the vault directly. After the delay, sped up here, it activates, and the fee leans against selling more HYPE.

## S10: Rebalancing on HyperCore (about 25 s). On screen: the maker order in the book ladder and the orders pane (joined by cloid), the fill (sped up, marked), then the next resting order.

> Anyone can call poke. The hook posts a post-only maker order behind the best ask on HyperCore, matched to its event by client order ID. It rests and fills, sped up. The contract gets no reply, so the next poke reads the fill from balances and posts the next maker order.

What the capture shows: the vault was inside its hard band, so the hook only posted maker (ALO) orders; the first one filled. Past the hard band it would send an immediate-or-cancel order first instead. If you re-capture and that happens, say so.

## S11: Redemption and claim (about 20 s). On screen: the redeem and claim panes, then activity.

> Redemptions pay the pool and HyperEVM share right away. The share sitting on HyperCore becomes a claim. A sweep brings those funds back, the claim pays out, and the performance fee settles against the holding benchmark.

## S12: Proof (about 22 s). On screen: recorded `forge test` output, then slide 7.

> Under the hood: a hundred and seventy Foundry tests, including fuzz and invariant suites, with ninety-seven percent line coverage. An independent review's seven findings are fixed and kept as regression tests; the post-quantum curator came after it. And Uniswap's V4Quoter quotes this pool exactly.

## S13: What's next (about 16 s). On screen: slide 8.

> Counterbook starts on HyperEVM, where the book is deepest and the in-block price can't be manipulated. Next: Elysium, order books on Base and Monad behind an oracle guard, and a professional audit before outside deposits. Thanks for watching.

---

## Words to avoid

Don't say "first", "eliminates LVR", "zero keepers", "zero fees", "risk-free" or "guaranteed". Don't call the review a professional audit. Don't imply the orders were placed on the real Hyperliquid.

For the post-quantum part, don't say "quantum-proof", "unbreakable" or "protects your wallet". Say "post-quantum curator key" or "hash-based signature". It protects the curator role only. Depositors' wallets still use ECDSA, and the post-quantum curator was added after the independent review.
