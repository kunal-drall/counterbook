// Renders docs/VIDEO_SCRIPT.md + the captured segment durations (out/manifest.json) into a timed PDF:
//   docs/video/counterbook-video-script.pdf
// Run from the repo root: node tools/video/script-pdf.mjs
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");
const { chromium } = await import(pathToFileURL(resolve(root, "apps/web/node_modules/@playwright/test/index.mjs")).href);

const md = readFileSync(resolve(root, "docs/VIDEO_SCRIPT.md"), "utf8");
const manifestPath = resolve(here, "out/manifest.json");
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : null;
const segs = manifest ? (Array.isArray(manifest) ? manifest : manifest.segments) : [];
const dur = Object.fromEntries((segs ?? []).map((s) => [s.id, Number(s.duration)]));

const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const inline = (t) => esc(t).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

// Parse "## SNN: Title (about N s). On screen: ..." sections.
const parts = md.split(/\n## (S\d\d): /);
const segments = [];
for (let i = 1; i < parts.length; i += 2) {
  const id = parts[i];
  const body = parts[i + 1].split(/\n---\n|\n## /)[0];
  const [headLine, ...rest] = body.split("\n");
  const title = headLine.replace(/\s*\(about [^)]*\)\.?.*/, "").trim();
  const onScreen = (headLine.match(/On screen:\s*(.*)$/) || [])[1] || "";
  const narration = rest.filter((l) => l.startsWith("> ")).map((l) => l.slice(2)).join(" ");
  const notes = rest.filter((l) => l.trim() && !l.startsWith("> ")).join(" ");
  const words = narration.split(/\s+/).filter(Boolean).length;
  segments.push({ id, title, onScreen, narration, notes, words, picture: dur[id] ?? null });
}

let t = 0;
const rows = segments.map((s) => {
  const start = t;
  t += s.picture ?? 0;
  return { ...s, start, end: t, speak: (s.words / 145) * 60 };
});
const totalPicture = t;
const totalSpeak = rows.reduce((a, r) => a + r.speak, 0);

const html = `<!doctype html><html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,400..800&family=IBM+Plex+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>
  @page { size: A4; margin: 16mm 15mm 16mm 15mm; }
  * { box-sizing: border-box; }
  body { font-family: Archivo, system-ui, sans-serif; color: #1b1f22; font-size: 10.5pt; line-height: 1.45; margin: 0; }
  h1 { font-stretch: 125%; font-weight: 800; font-size: 26pt; letter-spacing: -0.01em; margin: 0 0 2mm; }
  .sub { color: #555c62; margin: 0 0 6mm; }
  h2 { font-stretch: 110%; font-weight: 700; font-size: 13pt; margin: 7mm 0 2mm; }
  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  th, td { text-align: left; padding: 1.6mm 2mm; border-bottom: 0.3mm solid #cfd2cb; vertical-align: top; }
  th { font-weight: 600; color: #555c62; font-size: 9pt; }
  .num { white-space: nowrap; }
  .total td { font-weight: 700; border-bottom: none; }
  .seg { break-inside: avoid; border-top: 0.4mm solid #1b1f22; padding: 3mm 0 4mm; }
  .seg-head { display: flex; justify-content: space-between; align-items: baseline; gap: 4mm; }
  .seg-id { font-stretch: 125%; font-weight: 800; font-size: 14pt; }
  .seg-title { font-weight: 700; font-size: 12pt; flex: 1; }
  .seg-time { font-variant-numeric: tabular-nums; color: #7a5b24; font-weight: 600; white-space: nowrap; }
  .screen { color: #555c62; font-size: 9.5pt; margin: 1mm 0 2mm; }
  .say { font-size: 12.5pt; line-height: 1.55; border-left: 1.2mm solid #c29a4e; padding-left: 3.5mm; margin: 0; }
  .note { font-size: 9pt; color: #555c62; margin-top: 2mm; }
  code { font-family: "IBM Plex Mono", ui-monospace, monospace; font-size: 9pt; }
  ul { margin: 1mm 0 0 5mm; padding: 0; }
  li { margin: 0.6mm 0; }
  .rule { color: #8e2f22; }
</style></head><body>
<h1>Counterbook demo video</h1>
<p class="sub">Narration script with timing. Record it in your own voice (UHI rules mark down AI voices and bar them from demo day). Adapt the wording freely; keep the claims.</p>

<h2>Timing</h2>
<table>
  <thead><tr><th>Seg</th><th>What is on screen</th><th class="num">Picture</th><th class="num">Length</th><th class="num">Words</th><th class="num">Speech at 145 wpm</th></tr></thead>
  <tbody>
  ${rows
    .map(
      (r) =>
        `<tr><td><strong>${r.id}</strong></td><td>${inline(r.title)}</td><td class="num">${r.picture != null ? `${fmt(r.start)}–${fmt(r.end)}` : "n/a"}</td><td class="num">${r.picture != null ? r.picture.toFixed(1) + " s" : "n/a"}</td><td class="num">${r.words}</td><td class="num">${r.speak.toFixed(0)} s</td></tr>`,
    )
    .join("")}
  <tr class="total"><td></td><td>Total</td><td class="num">${fmt(totalPicture)}</td><td class="num">${totalPicture.toFixed(1)} s</td><td class="num">${rows.reduce((a, r) => a + r.words, 0)}</td><td class="num">${fmt(totalSpeak)}</td></tr>
  </tbody>
</table>
<p class="note">Picture times come from the captured segments. If a take runs longer than its segment, the assembler holds that segment's last frame, so later start times shift. The final video must stay under 5:00.</p>

<h2>Recording</h2>
<ul>
  <li>Quiet room; same microphone and distance for every clip. Earbuds with a mic or a USB mic beat the laptop mic.</li>
  <li>QuickTime Player: File &gt; New Audio Recording (or Voice Memos, saved as .m4a). Start about 0.5 s after pressing record; stop about 0.5 s after finishing.</li>
  <li>Save one clip per segment as <code>S01.m4a</code> … <code>S13.m4a</code> in <code>tools/video/voice/</code>. Re-record any single clip as often as you like.</li>
  <li><strong>Pace:</strong> keep each clip near its Length column, about 140 words a minute (brisk, natural). If a clip runs long the picture holds its last frame, but the whole video must stay under 5:00; a slow read of every clip would push it over.</li>
  <li>Then run <code>node tools/video/assemble.mjs</code> to get <code>tools/video/out/counterbook-demo.mp4</code>.</li>
  <li class="rule">Say plainly that nothing is deployed on-chain and the order-book fills are simulated. Avoid: first, eliminates LVR, zero keepers, zero fees, risk-free, guaranteed, quantum-proof, unbreakable. The post-quantum curator protects the curator role only, not depositors' wallets. Credit Aven for in-block pricing.</li>
</ul>

${rows
  .map(
    (r) => `<section class="seg">
  <div class="seg-head"><span class="seg-id">${r.id}</span><span class="seg-title">${inline(r.title)}</span><span class="seg-time">${r.picture != null ? `${fmt(r.start)}–${fmt(r.end)} · ${r.picture.toFixed(1)} s` : ""}</span></div>
  ${r.onScreen ? `<p class="screen">On screen: ${inline(r.onScreen)}</p>` : ""}
  <p class="say">${inline(r.narration)}</p>
  ${r.notes ? `<p class="note">${inline(r.notes)}</p>` : ""}
</section>`,
  )
  .join("\n")}
</body></html>`;

const outDir = resolve(root, "docs/video");
mkdirSync(outDir, { recursive: true });
const htmlPath = resolve(here, "out", "video-script.html");
mkdirSync(dirname(htmlPath), { recursive: true });
writeFileSync(htmlPath, html);
const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(pathToFileURL(htmlPath).href, { waitUntil: "networkidle" });
const pdfPath = resolve(outDir, "counterbook-video-script.pdf");
await page.pdf({ path: pdfPath, format: "A4", printBackground: true, preferCSSPageSize: true });
await browser.close();
console.log(`wrote ${pdfPath}`);
console.log(`segments ${rows.length}, picture ${fmt(totalPicture)}, speech ~${fmt(totalSpeak)} at 145 wpm`);
