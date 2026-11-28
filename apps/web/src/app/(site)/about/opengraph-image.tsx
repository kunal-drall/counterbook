import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ImageResponse } from "next/og";

export const alt =
  "Counterbook. A balance whose beam reads “One inventory.” with “Two venues.” beneath it: a Uniswap v4 pool on one pan, the HyperCore order book on the other, held level by a brass counterweight.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// Read once at module load (sync), so the route has no async I/O and is prerendered at build time.
// Archivo is OFL-licensed; see src/features/site/og/fonts/OFL.txt.
const FONT_DIR = join(process.cwd(), "src/features/site/og/fonts");
const WIDE = readFileSync(join(FONT_DIR, "Archivo-Expanded-ExtraBold.ttf"));
const MEDIUM = readFileSync(join(FONT_DIR, "Archivo-Medium.ttf"));
const CONDENSED = readFileSync(join(FONT_DIR, "Archivo-Condensed-Medium.ttf"));

const INK = "#1b1f22";
const PAPER = "#ecede8";
const PENCIL = "#555c62";

export default function Image() {

  // Pan geometry, in px: pool pan centred at 270, book pan at 930, beam at y 228.
  const askW = [70, 120, 96, 150, 210];
  const bidW = [230, 160, 120, 180, 90];

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", position: "relative", background: PAPER, color: INK }}>
        {/* beam text */}
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 96,
            display: "flex",
            justifyContent: "center",
            fontFamily: "ArchivoWide",
            fontSize: 104,
            letterSpacing: -3,
            lineHeight: 1,
          }}
        >
          One inventory.
        </div>
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 240,
            display: "flex",
            justifyContent: "center",
            fontFamily: "ArchivoCondensed",
            fontSize: 46,
            lineHeight: 1,
          }}
        >
          <span style={{ width: 200, display: "flex", justifyContent: "flex-end" }}>Two</span>
          <span style={{ width: 44 }} />
          <span style={{ width: 200, display: "flex" }}>venues.</span>
        </div>

        <svg width="1200" height="630" viewBox="0 0 1200 630" style={{ position: "absolute", left: 0, top: 0 }}>
          <defs>
            <linearGradient id="brass" x1="0" x2="1" y1="0" y2="0">
              <stop offset="0" stopColor="#8e6b2e" />
              <stop offset="0.3" stopColor="#dcb66b" />
              <stop offset="0.48" stopColor="#f0d79c" />
              <stop offset="0.65" stopColor="#c29a4e" />
              <stop offset="1" stopColor="#7d5c24" />
            </linearGradient>
          </defs>
          {/* beam, hooks, boss, fulcrum, post, base */}
          <rect x="150" y="226" width="900" height="4" rx="2" fill={INK} />
          <circle cx="270" cy="237" r="6" fill="none" stroke={INK} strokeWidth="2.4" />
          <circle cx="930" cy="237" r="6" fill="none" stroke={INK} strokeWidth="2.4" />
          <circle cx="600" cy="228" r="7" fill={PAPER} stroke={INK} strokeWidth="3" />
          <path d="M600 228 L613 246 L587 246 Z" fill={INK} />
          <rect x="597" y="244" width="6" height="296" fill={INK} />
          <path d="M540 540 H660 L676 556 H524 Z" fill={INK} />
          {/* pans */}
          {[270, 930].map((cx) => (
            <g key={cx}>
              <path d={`M${cx} 243 V268`} stroke={INK} strokeWidth="2" />
              <path d={`M${cx - 120} 268 H${cx + 120}`} stroke={INK} strokeWidth="2.6" strokeLinecap="round" />
              <path d={`M${cx - 120} 268 L${cx - 136} 520 M${cx + 120} 268 L${cx + 136} 520`} stroke={INK} strokeWidth="1.5" />
              <path d={`M${cx - 142} 520 H${cx + 142} L${cx + 136} 528 Q${cx} 534 ${cx - 136} 528 Z`} fill={INK} />
            </g>
          ))}
          {/* pool band: HYPE ticks above the price, USDC below */}
          {Array.from({ length: 15 }, (_, i) => (
            <rect key={`h${i}`} x="172" y={300 + i * 6} width="128" height="1.6" fill={INK} />
          ))}
          <rect x="166" y="391" width="140" height="2.6" fill={INK} />
          {Array.from({ length: 15 }, (_, i) => (
            <rect key={`u${i}`} x="172" y={398 + i * 6} width="128" height="1.6" fill="#9aa09b" />
          ))}
          {/* swap weights on the pool plate */}
          {[
            [318, 474],
            [356, 474],
            [337, 432],
          ].map(([x, y]) => (
            <g key={`${x}${y}`} transform={`translate(${x} ${y}) scale(0.9)`}>
              <ellipse cx="20" cy="6" rx="7" ry="4.6" fill={INK} />
              <rect x="15.5" y="9.5" width="9" height="6.5" fill={INK} />
              <path d="M5 19.5Q5 16 8.5 16H31.5Q35 16 35 19.5L37.6 43Q37.9 46 35 46H5Q2.1 46 2.4 43Z" fill={INK} />
            </g>
          ))}
          {/* book plates: asks above the mid, bids below */}
          {askW.map((w, i) => (
            <rect key={`a${i}`} x={890 - w / 2} y={300 + i * 15} width={w} height="9" rx="1" fill="#c2553f" />
          ))}
          <rect x="806" y="380" width="168" height="1.5" fill={PENCIL} />
          {bidW.map((w, i) => (
            <rect key={`b${i}`} x={890 - w / 2} y={392 + i * 15} width={w} height="9" rx="1" fill="#4e8c76" />
          ))}
          {/* the counterweight */}
          <g transform="translate(864 458) scale(1.3)">
            <ellipse cx="20" cy="6" rx="7" ry="4.6" fill="url(#brass)" stroke="#6f5220" strokeWidth="0.6" />
            <rect x="15.5" y="9.5" width="9" height="6.5" fill="url(#brass)" stroke="#6f5220" strokeWidth="0.6" />
            <path
              d="M5 19.5Q5 16 8.5 16H31.5Q35 16 35 19.5L37.6 43Q37.9 46 35 46H5Q2.1 46 2.4 43Z"
              fill="url(#brass)"
              stroke="#6f5220"
              strokeWidth="0.6"
            />
          </g>
        </svg>

        <div
          style={{
            position: "absolute",
            left: 64,
            right: 64,
            bottom: 34,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-end",
            fontFamily: "ArchivoMedium",
            fontSize: 22,
            color: PENCIL,
          }}
        >
          <span style={{ color: INK, fontSize: 26 }}>Counterbook</span>
          <span style={{ fontSize: 20 }}>Curated Uniswap v4 liquidity that rebalances as a maker on Hyperliquid&rsquo;s order book.</span>
        </div>
      </div>
    ),
    {
      ...size,
      fonts: [
        { name: "ArchivoWide", data: WIDE, style: "normal", weight: 800 },
        { name: "ArchivoMedium", data: MEDIUM, style: "normal", weight: 500 },
        { name: "ArchivoCondensed", data: CONDENSED, style: "normal", weight: 500 },
      ],
    },
  );
}
