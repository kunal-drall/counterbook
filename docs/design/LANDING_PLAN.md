# Landing: design plan (counterbook.xyz/about)

Owner: site agent. Scope: `apps/web/src/app/(site)/**`, `apps/web/src/features/site/**`, `apps/web/public/site/**`.

## 1. Subject, audience, job

- **Subject.** A curated Uniswap v4 vault on HyperEVM that holds one inventory in two places: a concentrated pool position (the pool leg) and a float on HyperCore's spot order book (the book leg). Swaps are priced from the book read in the same block. When flow skews the vault, the book leg posts a maker order through CoreWriter, and net exposure returns to target without trading through an AMM.
- **Audience.** HyperEVM depositors and LPs, curators, router teams, UHI11 judges. They know what an order book and a v4 hook are. They distrust marketing.
- **Primary job.** Explain the mechanism in under a minute with almost no words, prove that the book is real by showing it live, and send people to the app and the docs.

## 2. The memorable moment

**The headline is the balance beam.** "One inventory." is set very wide and heavy and rests on a knife-edge, like the beam of an assay balance. The fulcrum post splits the second line, "Two venues.", into two halves. Two pans hang from the beam ends: the pool leg (a concentrated v4 range, drawn as a uniform band of ticks) and the book leg (the live HyperCore HYPE/USDC book, its price levels stacked in the pan like weight plates).

As you scroll, swaps drop small carbon weights into the pool pan and the whole headline tips. Then a brass calibration weight, the vault's maker order, is dispatched along the beam (dashed, pending on HyperCore), rests on the book behind the best ask, fills, turns to solid brass, and drops into the book pan. The beam swings back and settles level on a damped spring. That swing is the one moment the page spends its boldness on.

**What the beam measures, so the metaphor stays true.** The beam is a net-exposure gauge, not a scale of HYPE holdings. Left pan: what the pool took in. Right pan: what the book sold. After the fill the pool position is unchanged (still holding the extra HYPE); the book leg holds the offset; net exposure is back on target. The pointer under the beam reads skew `k` against a graduated arc with the curator's soft band and hard band marked (no numbers, because the band values are parameters, not facts). The maker order is placed when the pointer passes the soft band, matching section 6.2 of `PROTOCOL_DESIGN.md` (ALO between soft and hard band).

## 3. Palette (landing semantics on top of `tokens.css`)

| Name | Hex | Role |
|---|---|---|
| Paper | `#ecede8` | the page, a cool grey paper (not warm cream) |
| Carbon | `#1b1f22` | text, the instrument's line work, swap weights (14.1:1) |
| Pencil | `#555c62` | secondary text, captions, pan labels (5.8:1 on paper) |
| Guide | `#cfd2cb` | empty book slots, the graduated arc's minor ticks |
| Brass | `#c29a4e` | the vault only: the counterweight (with a brass-bright / brass-deep metal gradient), echoed once as the small weight on the primary "Open the app" action. Matches the app's rule: brass means "the vault". |
| Patina / Oxide | `#4e8c76` / `#c2553f` | bid and ask bar fills in the live book; text stays carbon |
| Transit | `#9aa8b8` dashed | the order while it is in flight or resting on HyperCore |

Brass text, where needed, uses `#7a5a22` (5.4:1). No gradients anywhere except the brass weight's metal.

## 4. Type

One family: Archivo variable, using the width axis as the main hierarchy device.

| Role | Setting |
|---|---|
| Beam line, "One inventory." | wdth 125, wght 800, tracking -0.02em, fluid (container-relative) |
| Under-beam line, "Two venues." | wdth 70, wght 500, about 0.42 of the beam size |
| Section headings | wdth 112, wght 700, 36-48 px |
| Beat headings | wdth 100, wght 650, 24-30 px |
| Body | wdth 100, wght 400, 17-18 px, line height 1.55, max 60ch |
| Book figures and small labels | wdth 87, wght 500, 12-14 px, tabular lining figures |

IBM Plex Mono appears only for real bytes: precompile and system addresses in "Check it yourself". Sentence case throughout. No tracked capitals.

## 5. Layout

The composition is symmetrical, because the subject is a balance. Copy is centered only inside the instrument's caption slot (short, 2-3 lines). Everything after the instrument is left-aligned on a 12-column grid.

```
Desktop 1440, first frame (sticky scene, beat 1)
+------------------------------------------------------------------------------+
| [mark] Counterbook                                      Docs    Open the app |
|                                                                              |
|            O N E   I N V E N T O R Y .                    <- the beam (h1)   |
|     o=================================^=================================o    |
|     |                  Two         |  |  venues.                         |    |
|   .-+-.                            |  |                                .-+-.  |
|   |   |  ===== HYPE                |  |                       asks ==== |   | |
|   |   |  =====                     |  |                          ===== |   | |
|   |   |  ===== -- pool price       |  |                    62.341 mid  |   | |
|   |   |  ===== USDC                \  /                      bids ==== |   | |
|   '---'  [swap weights land here]   \/  graduated arc        [brass]  '---'  |
|   Pool leg                         ====                       Book leg       |
|   Uniswap v4 on HyperEVM                          HyperCore spot, live 16:35 |
|                                                                              |
|          Curated Uniswap v4 liquidity that rebalances as a maker on          |
|          Hyperliquid's order book.     [Open the app]  [Read the docs]       |
|                                                                        | | | | <- beat rail
+------------------------------------------------------------------------------+

Beats 2-5 keep the instrument fixed and swap the caption in the same slot.
Annotations are drawn on the instrument itself (gap at the pool price, spread
bracket on the live top of book, skew at the pointer), never in side cards.
```

```
Mobile 390, first frame
+-----------------------------+
| [mark] Counterbook    Docs  |
|                             |
|   ONE INVENTORY.            |  beam spans the width; pans hang from
|  o=========^=========o      |  hooks inset from the ends
|    Two    |  venues.        |
| .-----.   |   .-----.       |
| |band |   |   |book |       |  4 levels a side in the book pan
| |     |  \ /  |     |       |
| '-----'  arc  '-----'       |
| Pool leg      Book leg      |
|-----------------------------|
| caption slot: heading,      |  bottom sheet of copy under the
| two sentences, actions      |  instrument, not beside it
+-----------------------------+
```

```
After the sequence (left aligned, quiet)
+------------------------------------------------------------------------------+
|  How it differs                                                              |
|  [glyph] Fee-only hooks (Aven)     prices from the book | still skewed        |
|  [glyph] Liquidity managers        swap leftovers through AMMs                |
|  [glyph] Perp hedges               funding, margin, liquidation risk          |
|  [glyph] Counterbook               book pricing + spot maker rebalancing      |
|  Limits, stated plainly                                                      |
|                                                                              |
|  Check it yourself                 definition list: app, docs, source        |
|                                    (coming), contracts (not deployed yet),   |
|                                    precompile addresses in mono              |
|                                                                              |
|  Open the app / Read the docs      large type, two actions                    |
|  footer: built on / uses, not affiliated, credits, type credits              |
+------------------------------------------------------------------------------+
```

The glyph in each comparison row is a 40 px balance drawn in the instrument's line style, showing the state each approach leaves after one-sided flow (tilted, levelled through another AMM, levelled on margin, levelled by a brass maker order). It carries information; it is not decoration.

## 6. Motion

- One orchestrated sequence: a tall section with a CSS-sticky scene, driven by one scrubbed GSAP timeline (ScrollTrigger) and smoothed by Lenis.
- The beam is never scrubbed directly. Scroll sets a *target* skew; a damped spring (in `gsap.ticker`) moves the beam toward it. The balance therefore swings and settles like an instrument whether you scroll forward or back. The spring sleeps when settled.
- Everything that moves is an HTML layer moved with `transform` and `opacity` only. The live book's bars change width with `scaleX`.
- No fade-up entrances anywhere else on the page. The only other motion is data-driven: the live book updating.
- `prefers-reduced-motion: reduce` (and no JavaScript) gets a complete static version: the hero instrument with the live book, then the four beats as static diagrams with their captions.

## 7. Live element

The book pan shows the real HyperCore HYPE/USDC spot book (`@107`): top levels each side and the mid, from the public info API (WebSocket `l2Book` subscription, HTTP polling fallback). It is labelled "Live" with the time of the last update. States: connecting, live, stale (no update for 15 s), failed ("HyperCore read failed", with a retry button). The vault's order drawn in the sequence is labelled as a drawing, because the vault is not deployed yet.

## 8. Principles

1. The instrument is the page. Copy annotates the drawing; the drawing does not illustrate the copy.
2. Every motion depicts a real step of the mechanism, in the order the contracts do it.
3. Brass means the vault: the counterweight, and its small echo on the action that opens the vault. Nothing else is brass.
4. Numbers only from live reads. Parameters are named, never quoted as facts.
5. Credit prior art in the same breath as the claim it supports.

## 9. Review against the generic defaults

First pass, written before this review: dark trading-desk canvas from the BRAND.md starter (`#0B0D10`) with brass as the single accent; a left text column with a right-hand illustration; an ALL-CAPS "HOW IT WORKS" eyebrow over five numbered cards (01-05); monospace for every number; hairline rules between sections; each section fading up on scroll.

| Default it matched | Revision | Why |
|---|---|---|
| Near-black canvas with one bright accent | Cool paper canvas, carbon line work, brass reserved for one object | Brass on near-black reads as "crypto dashboard". Paper and engraving line work read as a calibrated instrument, which is the subject. The app keeps the dark desk; the landing is the instrument on the bench. |
| Text left, illustration right | The headline *is* the beam | Removes the template split and makes the type part of the mechanism. |
| Eyebrow labels and 01-05 cards | Captions in one slot under the instrument; beats are a real sequence, so a small tick rail shows position | The content is a sequence, but it is shown on one drawing, not chopped into cards. |
| Monospace data labels | Archivo with tabular figures at a narrow width; mono only for addresses | Mono-for-numbers is a tell; Archivo's width axis gives density without it. |
| Broadsheet hairlines between sections | Separation by space and scale; thin lines exist only inside drawings | Lines belong to the instrument. |
| Fade-up on every section | One scroll sequence; the rest of the page is static | One orchestrated moment lands; scattered reveals read as generated. |
| Card grid for comparison | A semantic table with a state glyph per row | The comparison is tabular; the glyph shows the outcome at a glance. |
| WebGL brass weight | SVG with a single metal gradient | The live book must stay as accessible text inside the pan; a second renderer for one object would cost bundle size and first paint without telling the story better. |

## 10. Build notes (kept as I go)

- Scene positions are design units (`--u` = box width / design width) inside a container-query box: narrow 400 x 520 below 900 px, wide 1200 x 666 above. The box is sized by `min(width, available height x aspect)` so the instrument and the caption slot always fit one viewport.
- The motion layout is opted into by an inline head script (`html.cb-motion`) before first paint; GSAP, ScrollTrigger and Lenis load with a dynamic import after hydration (about 51 KB gzipped, fetched after first paint). If that import fails, the class is removed and the static version shows. `prefers-reduced-motion` and no-JS both get the static version: the hero instrument with the live book, then four static instruments, one per beat.
- The beam is driven by a damped spring (stiffness 38, damping 3.6, about 0.3 damping ratio) in `gsap.ticker`; the scrubbed timeline only moves its target. The spring sleeps when settled.
- Tilt gain is 0.6 degrees per 1% skew (wide) and 0.8 (narrow); the arc's graduations are drawn with the same gain, so the pointer reads the right tick. The story pushes skew to 12%, between the soft band and the hard band, which is where the design posts a maker (ALO) order.
- After the fill the pool pan keeps its three swap weights and the book pan holds the brass weight: net exposure is level while the pool position is unchanged, as in section 6.2 of the protocol design. Venue re-equalisation (the sweep) is left to the docs.
- Book rows share CSS metrics (`--rowh`, `--midh`, `--rows`) with the spread bracket and the order plate. Five levels a side show only when the box is at least 1001 px wide; smaller boxes show four, so prices never drop below 11.5 px rows.
- Pans are filled with paper inside their hangers, so on narrow screens the pointer passes behind the book pan instead of across the prices.

### Revisions made while critiquing screenshots

- First pans were domed stirrups; they read as bell jars. Replaced with a crossbar and two hangers, drawn as SVG in the pan's own units.
- The book status line overlapped the asks; moved to the top of the pan.
- The counterweight first landed under the price column and fell through the numbers; it now lands under the bars, straight below the order plate it came from.
- Swap weights first entered at the band's height and crossed the "pool price" and "gap" labels; they now enter above the band and drop.
- The arc labels collided ("softtargetsoft"); the target label was dropped and the gain raised so soft and hard sit apart.
- At 1280 x 720 the rows were 9 px tall under 11 px text; fixed with the shared row metrics and the four-level fallback.
- On mobile the crossbars hit "Two venues." and the pointer crossed the pan labels; the pans hang lower, the arc sits above the labels, and the labels moved to the bench corners.
- The dashed read line in transit grey was invisible on paper; the in-block read is now an ink dashed line, and transit is kept for the pending order (with a darker `#6f7d8c` outline so it reads at 3.9:1).
