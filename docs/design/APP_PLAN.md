# App terminal: design plan (app.counterbook.xyz)

Owner: app agent. Scope: `apps/web/src/app/(app)/**`, `apps/web/src/features/app/**`, `apps/web/src/app/api/**` (except `api/search`).

## 1. Subject, audience, job

- **Subject.** One Counterbook vault, mandate HYPE/USDC: one inventory split across a Uniswap v4 pool on HyperEVM and the vault's own HyperCore spot account. A hook prices every swap from the HyperCore book read in the same block, and a CoreAgent rebalances with maker orders through CoreWriter.
- **Audience.** HyperEVM depositors who already live in Rabby or MetaMask and on app.hyperliquid.xyz; curators running the mandate; judges checking that the claims are true.
- **Primary job.** Show, from live reads only, that the vault sees the same book the user sees, prices from it, and rebalances on it. Second job: deposit, redeem, claim.
- **Network.** Testnet (998) is the default while only the testnet deployment exists; mainnet (999) is selectable. The network is named in the header at all times, and the testnet book (thin, wide spread) is shown as it is. Live mainnet HyperCore data appears only as a labelled reference line.

## 2. Tokens (from `src/styles/tokens.css`, no new colors)

| Role | Token | Use |
|---|---|---|
| Canvas | ink `#101316` | page |
| Instrument surface | graphite `#171c20` | panes, inputs |
| Rule | slate `#222a30` | hairlines, table rules, depth-bar track |
| Secondary text | steel `#8b959e` | labels, provenance captions (6.0:1 on ink) |
| Primary text | fog `#c9cfd3` | values, prose |
| Emphasis figure | paper `#ecede8` | the book mid only |
| The vault | brass `#c29a4e` / brass-bright | anything that belongs to the vault: pool price, the vault's resting order, NAV, skew marker, the primary action. Nothing else. |
| Bid / gain | patina (fills) / patina-bright (text) | |
| Ask / loss | oxide (fills) / oxide-bright (text; oxide alone fails AA on ink) | |
| Pending on HyperCore | transit `#9aa8b8`, dashed 1px | orders dispatched but unconfirmed, bridging, pending params, previews, "not deployed yet" |

**Color rule:** brass means "this is the vault". If brass appears, it marks the vault's own state. HyperCore's book is neutral with side colors. Previews and not-yet-real states are dashed transit, never solid.

## 3. Type

One family, Archivo variable (`wght` 100-900, `wdth` 62-125). Width carries hierarchy, so the terminal can be dense without shrinking text below 11 px.

| Step | Size / weight / width | Use |
|---|---|---|
| Figure XL | 34 / 300 / 125 | book mid (the one big number) |
| Figure L | 20 / 500 / 112 | NAV, fee totals, price per share |
| Value | 13 / 500 / 100 | readouts |
| Body | 13 / 400 / 100 | prose, empty states |
| Dense | 12 / 450 / 87 | tables, ladder |
| Label | 11.5 / 500 / 80 | field labels, pane captions; sentence case, never tracked caps |

IBM Plex Mono is used only in the Inspector and for hashes and addresses. Every figure uses `.num` (tabular, lining) and fixed-width slots so ticking numbers never shift layout.

## 4. Layout

Exchange users read chart, book, then ticket from left to right. Keep that order, then add the vault's own panes.

```
>= 1280
+--------------------------------------------------------------------------------+
| Counterbook  HYPE/USDC  [Testnet 998]  Vault not deployed    block  rpc  Connect|
+--------------------------------------------------------------------------------+
| 165.825    Bid 155.14  Ask 176.51  Spread 1,289 bp  Oracle  Basis  Spot  Mainnet ref |
+-------------------------------------------+-------------+----------------------+
| Book vs pool                               | Book @1035  | Deposit Redeem Claim |
|  1m candles, live mid, fee band, pool      |  ladder     |                      |
|  lower pane: spread / gap in bp            |  vault order|                      |
+-------------------------------------------+  pool line  +----------------------+
| [Book leg orders] [Activity] [Curator] [Inspector]        | Inventory            |
|                                           | Fee quote   |  NAV, PPS, HODL      |
|                                           |             |  legs, skew beam     |
+-------------------------------------------+-------------+----------------------+

1024-1279: main column (chart; ladder + fee side by side; lower tabs) + side column (ticket, inventory)
< 768:     header, compact strip, sticky tabs: Market | Book | Vault | Activity | Curator | Inspector
```

- Panes are graphite tiles on ink, separated by a 1 px ink gutter, radius 2 px, no shadows. Content is left-aligned; numbers right-aligned in columns.
- Each pane header has a sentence-case title and, on the right, **where its numbers come from** ("eth_call 0x...080e at block N", "HyperCore info API", "Preview, default parameters"). Provenance is the chrome.

## 5. Principles

1. **Every number has a source you can see.** Pane captions name the read; the Inspector shows the bytes.
2. **No value without a read.** Before deployment, vault panes describe what will appear and stay empty of figures. Fee previews say "preview, default parameters" every time.
3. **Brass is the vault.** One meaning, used sparingly.
4. **Motion answers a change.** A changed price tints for 500 ms; a new fill or event row flashes once; the block indicator ticks once per block. Nothing loops. Reduced motion removes all of it.
5. **Density through width, not size.** Condensed Archivo for tables, expanded for the few figures that matter.

## 6. Review against the defaults (what changed and why)

| First instinct | Why it was a default | Revised to |
|---|---|---|
| Hairline-ruled broadsheet grid, zero radius | Generic "serious" look, applied regardless of subject | Graphite tiles on ink with a 1 px gutter and 2 px radius: the convention of trading screens, where tiles group instruments |
| Uppercase tracked pane labels ("ORDER BOOK") | Template chrome | Sentence-case condensed titles, plus provenance captions that carry information |
| Meta strings with middle dots ("block 123 · 84 ms") | Template chrome | Separate labelled cells in the strip |
| Mono for all numbers | Default "data" signal | Archivo tabular figures; mono only where the content is bytes |
| Brass for every interactive element and focus ring | Accent-as-decoration | Brass only for the vault's state and the primary action; focus ring is paper, 2 px |
| Big number + small label + gradient for the hero | Default hero | Big number kept (a terminal's hero is the price), no gradient; its identity is the expanded width and the provenance line under it |
| Skeleton dashes in every vault cell before deployment | Placeholder numbers in disguise | One explicit "Vault not deployed yet" state per pane that lists what will appear |

## 7. Data

- **Every block (~1 s):** `GET /api/snapshot?chain=` (server, `use cache`, 1 s lifetime) returns the precompile snapshot (raw calldata and return hex, decoded values, block, RPC latency) and, once deployed, vault and hook views. The browser can switch to direct reads in the Inspector.
- **HyperCore:** l2Book over the info WebSocket (fallback: 1 s polling), candleSnapshot for history, openOrders / userFills for the CoreAgent every 2 s (deployed only).
- **Events:** chunked `getLogs` from the deployment block, then incremental; throttled for the public RPC.
- **Wallet:** wagmi 3, `injected` + EIP-6963 discovery, custom connect dialog, switch/add chain.

## 8. Build notes (critique log)

- **Chart time axis.** lightweight-charts spaces points by index, not time, so per-second book ticks and minute candles can't share one series axis honestly. The chart opens on **Live** (one point per block since the page opened); candle views fold the same per-block buffer into the candle interval (last value per bucket). Switching views loses nothing. HyperCore keeps no BBO history, and the footer says so.
- **Fee preview with no pool.** `computeFee` with `sqrtPriceX96 = 0` reads a 100% gap and flips buys to Dislocated. The preview places the pool at the book mid (`priceX18ToSqrtPriceX96(ref)`, gap 0 exactly) and says so under the table.
- **Testnet.** A 3 px hatched band runs along the top of the header and the network switch is hatched when testnet is selected. The strip adds a sentence when the spread is over 100 bp, so a 1,289 bp spread reads as true rather than broken. The mainnet mid appears only as a labelled reference cell.
- **Phones.** Visibility is CSS (`max-md:hidden`) keyed off tab state that is identical on server and client, so phones never flash the desktop grid before hydration.
- **Stale reads.** A read with no book (rate limit, timeout) becomes a query error; the previous block stays on screen with its block number and a stale line under the strip.
- **Lower panel default.** Inspector before deployment (live bytes are the most useful thing there), Book leg orders after.
- Removed: dashes in empty vault cells (replaced by one explicit state per pane), a dashed double-box skew meter (replaced by one track with band ticks).
