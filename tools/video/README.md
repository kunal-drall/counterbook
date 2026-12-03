# Demo video: visual track and assembler

Two scripts build the Counterbook hookathon demo video (at most 5:00):

- `capture.mjs` records the **silent** visual track: thirteen segments, `out/segments/S01.mp4` ... `S13.mp4`,
  plus `out/manifest.json` and `out/preview-silent.mp4` (all segments joined, for rehearsing).
- `assemble.mjs` lays **your own recorded voice** over them and writes `out/counterbook-demo.mp4`.

The UHI rules mark down AI voices and bar them from demo day. Nothing here generates, synthesizes, clones or
alters a voice. You record the narration; the assembler only places it in time and normalizes loudness (the
same as "normalize loudness" in any editor). Never put a generated voice in `voice/`.

Everything on screen is real: the `/pitch` deck, the app on a local devnet running the real contracts while
the real walkthrough (`pnpm devnet:scenario --step`) runs, and the captured output of a real `forge test`.
Waits (the curator countdown, the order fill, the sweep, the crystallize interval) are sped up, and the factor
shows in the corner while it plays ("6x speed").

`out/` and `voice/` are gitignored.

## 1. Capture the visual track

Terminal A (leave it running):

```sh
cd /Volumes/Counterbook/counterbook
pnpm devnet --fresh          # wait for "Ready to record" (2-4 minutes)
```

Terminal B:

```sh
cd /Volumes/Counterbook/counterbook
node tools/video/capture.mjs
```

It takes about 8 minutes: the walkthrough runs once on the devnet (about 4 minutes, plus a 30 s chart
warm-up), each slide is recorded for its length, and `forge test` runs once in `contracts/`. It prints a
table of segment durations and the paths of the preview and the manifest.

The app segments need a **fresh** devnet (no demo swaps, no curator proposal, no order). The script checks
this first and stops with "this devnet is not fresh ... run `pnpm devnet --fresh`" if not.

Re-capturing:

| Command | What it does |
|---|---|
| `node tools/video/capture.mjs --only S04` | one segment (or a list: `--only S01,S13`, a range: `--only S01-S05`) |
| `node tools/video/capture.mjs --only slides` | S01-S06 and S13 |
| `node tools/video/capture.mjs --only devnet` | S07-S11 |
| `node tools/video/capture.mjs --recut` | re-cut the segments from the raw recordings in `out/raw/` without recording again |
| `--reuse-forge` | S12 reuses `out/raw/forge-test.ansi` instead of running `forge test` again |

S07-S11 are one continuous run of the walkthrough, so asking for any of them runs the whole devnet session
on a fresh devnet (restart it with `pnpm devnet --fresh` first) and rewrites only the segments you asked for.
Re-capturing all five together keeps them consistent with each other.

### Segments

| ID | Target | On screen |
|---|---|---|
| S01 | 12 s | `/pitch#1`, title slide |
| S02 | 22 s | slide 2, the problem |
| S03 | 22 s | slide 3, the insight |
| S04 | 28 s | slide 4, entered at the start so the counterweight animation plays, then held |
| S05 | 18 s | slide 5, curation |
| S06 | 26 s | slide 6, the post-quantum curator |
| S07 | 15 s | the devnet app: whole terminal with the "Local devnet. Not a live deployment." banner, then the market strip and the book ladder |
| S08 | 28 s | swaps: sell 4 HYPE, buy with 600 USDC, arbitrage back; the fee pane (terms, regime, "matches the hook") and the Activity feed |
| S09 | 22 s | curator proposes 50% -> 35% (countdown sped up), then activates; Inventory skew and the fee pane |
| S10 | 32 s | `poke()` places the maker order: the ladder, Book leg orders (joined by cloid), the fill (or the TTL cancel), Inventory skew after |
| S11 | 20 s | redeem, the claim waiting, sweep, claim, crystallize: "Your position" > Claim and Activity |
| S12 | 22 s | 12 s of the recorded `forge test` output scrolling to its summary line, then `/pitch#7` |
| S13 | 16 s | `/pitch#8`, what's next |

What each segment actually showed in your capture (the order outcome, speed-up factors, the swap checks) is in
`out/manifest.json` under `onScreen`. Read it before you write your talking points: if the order did not fill,
say that the hook cancelled it after its time to live; if HyperCore rejected an order silently, that is worth a
sentence (the hook never hears back from HyperCore).

The app is shown at 1920x1080. Camera moves are CSS transforms on the page only: the panes grid zooms under
the header, so the devnet banner and the LOCAL DEVNET badge stay in frame the whole time. The page's wallet
is a read-only provider for alice (anvil dev account 3, the walkthrough's depositor), so "Your position" shows
her real shares and claim; it refuses to send transactions, and every transaction comes from the walkthrough.

## 2. Record your voice

Watch `out/preview-silent.mp4` once or twice and say your points along with it (talking points:
`docs/DEMO_RECORDING.md`). Then record **one clip per segment** and save them in `tools/video/voice/`:

```
tools/video/voice/S01.m4a
tools/video/voice/S02.m4a
...
tools/video/voice/S13.m4a
```

Accepted: `.m4a`, `.wav`, `.mp3`, `.aac`, `.mov` (one file per segment).

- **QuickTime Player**: File > New Audio Recording, pick your microphone with the arrow next to the record
  button (Quality: High), record, File > Save, name it `S01`. QuickTime saves `.m4a`.
- **Voice Memos**: record, rename the memo to `S01`, then drag it from the list into `tools/video/voice/` (or
  Share > Save to Files). It exports `.m4a`.
- Keep each clip roughly the segment's length (the table above). A longer clip is fine: the segment holds its
  last frame until you finish. The voice starts 0.3 s into each segment, and each segment ends at least 0.3 s
  after the voice.
- Record in a quiet room, 15 to 20 cm from the mic, the same distance for every clip so they sound alike.
  Leave half a second of silence at the start and end. Ordinary noise reduction on your own recording is fine;
  no voice changers or AI voice tools.

Or record **one continuous take** while the preview plays: start a QuickTime New Audio Recording, then start
the preview about 0.3 s later (the take is laid over the video from 0.3 s), wear headphones so the preview
isn't picked up, save it as `tools/video/voice/full.m4a`, and use `--single` below.

## 3. Assemble

```sh
cd /Volumes/Counterbook/counterbook
node tools/video/assemble.mjs                       # one clip per segment
node tools/video/assemble.mjs --single voice/full.m4a   # one continuous take
node tools/video/assemble.mjs --allow-silent        # build anyway, silent where a clip is missing
```

Output: `tools/video/out/counterbook-demo.mp4`, 1920x1080, H.264 (crf 18), AAC 192 kbit/s, loudness
normalized to -16 LUFS (two-pass `loudnorm`), no music. It prints a per-segment table (video, voice, final
length, seconds of held last frame) and the total, and stops if:

- a voice clip is missing (it lists which ones), unless `--allow-silent`;
- the total is over **5:00** (judges stop watching at five minutes): shorten the longest clips and run again.

It checks the result (codec, size, pixel format, frame rate, AAC audio, duration, loudness) and writes
everything to `out/assemble-report.json`.

## Troubleshooting

- **"this devnet is not fresh"**: the walkthrough or a capture already ran on it. Ctrl-C the devnet, run
  `pnpm devnet --fresh`, wait for "Ready to record", run the capture again.
- **"the app is not answering at http://localhost:3105"**: the devnet is not running, or still starting.
- **The order did not fill** (S10 shows the TTL cancel): that is the market, not a bug. Say so in the
  narration, or restart the devnet and capture `--only devnet` again for a fill.
- **A segment came out longer than its target**: the walkthrough's waits vary with the market and the
  cooldowns. Sped-up parts keep it close; the manifest lists each part and its factor. Trim your narration
  rather than the video, or re-capture.
- **A capture step timed out**: `out/raw/scenario.log` has the walkthrough's full output, `out/raw/*.json`
  the timeline of each recording, and `out/raw/*.mp4` the raw recordings.
- **ffprobe "Bad CPU type"**: `ffprobe-static` 3.1.0 ships an x86_64 binary even for Apple silicon, which
  needs Rosetta. The scripts fall back to reading the same fields from `ffmpeg -i` and say which one they used
  (`probe.tool` in the report). Installing Rosetta (`softwareupdate --install-rosetta`) makes ffprobe work.
- **Clean up after recording**: running the devnet adds `.next-devnet/...` lines to `apps/web/tsconfig.json`;
  remove them before committing (see `docs/DEMO_RECORDING.md`).
