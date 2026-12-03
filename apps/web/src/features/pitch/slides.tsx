import { Glyph } from "@/features/site/components/Glyph";
import { Mark } from "@/features/site/components/Mark";
import { ONE_LINER, REPO_URL, SITE_URL } from "@/features/site/content";
import { Weight } from "@/features/site/mechanism/Weight";
import type { ReactNode } from "react";
import type { DeckSlide } from "./Deck";

/*
 * Seven slides, one assertion each. Every fact here is traceable:
 * - mechanism, curation: docs/PROTOCOL_DESIGN.md sections 1, 5, 6, 9; content/docs/curation.mdx
 * - venues: content/docs/venues.mdx
 * - proof: docs/HANDOFF.md sections 3, 4.8, 4.11 and content/docs/security.mdx
 * - devnet demo (target weight 50% to 35%): tools/local-devnet/scenario.mjs step 4
 * Drawings carry no numbers: the book bars and the pool band are shapes, not data.
 */

const REPO_LABEL = REPO_URL.replace(/^https:\/\//, "");
const SITE_LABEL = SITE_URL.replace(/^https:\/\//, "");

/* ---------- 1. Title ---------- */

function Title() {
  return (
    <div className="pk-body pk-body--title">
      <div className="pk-fig pk-fig--hero" aria-hidden="true">
        <svg className="pk-svg" viewBox="0 0 1400 520" focusable="false">
          <HeroDrawing />
        </svg>
        <p className="pk-hero-l1">One inventory.</p>
        <p className="pk-hero-l2">
          <span>Two</span>
          <span>venues.</span>
        </p>
        <p className="pk-hero-venue pk-hero-venue--pool">Uniswap v4 pool</p>
        <p className="pk-hero-venue pk-hero-venue--book">HyperCore order book</p>
      </div>
      <p className="cb-sr">One inventory. Two venues.</p>
      <div className="pk-title-name">
        <h1 className="pk-name">
          <Mark className="pk-name-mark" />
          <span translate="no">Counterbook</span>
        </h1>
        <p className="pk-occasion">
          <span translate="no">UHI11</span> hookathon, Active Management and Curation
        </p>
      </div>
      <p className="pk-title-line">{ONE_LINER}</p>
    </div>
  );
}

function HeroDrawing() {
  const pan = (cx: number) => (
    <g stroke="var(--cb-ink)" fill="none">
      <path d={`M${cx} 224V258`} strokeWidth="2.4" />
      <path d={`M${cx - 130} 258H${cx + 130}`} strokeWidth="3" strokeLinecap="round" />
      <path d={`M${cx - 130} 258L${cx - 146} 440M${cx + 130} 258L${cx + 146} 440`} strokeWidth="1.6" />
      <path d={`M${cx - 152} 440H${cx + 152}L${cx + 145} 449Q${cx} 456 ${cx - 145} 449Z`} fill="var(--cb-ink)" stroke="none" />
    </g>
  );
  return (
    <>
      {/* beam, hooks, knife-edge, post and base */}
      <rect x="80" y="207" width="1240" height="5" rx="2.5" fill="var(--cb-ink)" />
      <circle cx="260" cy="219" r="6.5" fill="var(--cb-paper)" stroke="var(--cb-ink)" strokeWidth="2.4" />
      <circle cx="1140" cy="219" r="6.5" fill="var(--cb-paper)" stroke="var(--cb-ink)" strokeWidth="2.4" />
      <circle cx="700" cy="209" r="8" fill="var(--cb-paper)" stroke="var(--cb-ink)" strokeWidth="3.2" />
      <path d="M700 211L714 232H686Z" fill="var(--cb-ink)" />
      <rect x="696.5" y="230" width="7" height="252" fill="var(--cb-ink)" />
      <path d="M630 482H770L788 500H612Z" fill="var(--cb-ink)" />
      {pan(260)}
      {pan(1140)}
      {/* pool leg: one concentrated range, drawn as uniform ticks either side of the pool price */}
      <g fill="var(--cb-ink)">
        {Array.from({ length: 10 }, (_, i) => (
          <rect key={`h${i}`} x="190" y={286 + i * 6} width="140" height="1.8" />
        ))}
        <rect x="182" y="348" width="156" height="3" />
      </g>
      <g fill="#9aa09b">
        {Array.from({ length: 10 }, (_, i) => (
          <rect key={`u${i}`} x="190" y={360 + i * 6} width="140" height="1.8" />
        ))}
      </g>
      {/* book leg: asks above the mid, bids below (shapes only) */}
      <Book cx={1140} top={284} step={15} h={9} mid={349} />
    </>
  );
}

/** A drawn order book: four asks over a mid rule over four bids. Shapes only, no prices. */
function Book({ cx, top, step, h, mid }: { cx: number; top: number; step: number; h: number; mid: number }) {
  const asks = [96, 150, 120, 190];
  const bids = [200, 128, 166, 104];
  return (
    <g>
      {asks.map((w, i) => (
        <rect key={`a${i}`} x={cx - w / 2} y={top + i * step} width={w} height={h} rx="1" fill="var(--cb-ask)" />
      ))}
      <rect x={cx - 110} y={mid} width="220" height="1.6" fill="var(--cb-pencil)" />
      {bids.map((w, i) => (
        <rect key={`b${i}`} x={cx - w / 2} y={mid + 12 + i * step} width={w} height={h} rx="1" fill="var(--cb-bid)" />
      ))}
    </g>
  );
}

/* ---------- 2. Problem ---------- */

function Problem() {
  return (
    <div className="pk-body pk-body--problem">
      <h2 className="pk-h pk-h--xl">LPs lose twice.</h2>
      <div className="pk-loss pk-loss--1">
        <div className="pk-fig pk-fig--stale" aria-hidden="true">
          <svg className="pk-svg" viewBox="0 0 640 300" focusable="false">
            <defs>
              <pattern id="pk-hatch" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <path d="M0 0V9" stroke="var(--cb-ink)" strokeWidth="1.6" />
              </pattern>
            </defs>
            <rect x="214" y="100" width="186" height="118" fill="url(#pk-hatch)" />
            <path d="M30 218H400V108H610" fill="none" stroke="var(--cb-pencil)" strokeWidth="4" strokeDasharray="10 7" />
            <path d="M30 210H214V100H610" fill="none" stroke="var(--cb-ink)" strokeWidth="4.5" />
          </svg>
          <p className="pk-lab pk-lab--book">book price</p>
          <p className="pk-lab pk-lab--pool">pool quote, stale</p>
          <p className="pk-lab pk-lab--gap">taken by arbitrage</p>
        </div>
        <p className="pk-copy">
          <span className="pk-lead">First,</span> stale quotes are picked off by arbitrage.
        </p>
      </div>
      <div className="pk-loss pk-loss--2">
        <div className="pk-fig pk-fig--skew" aria-hidden="true">
          <div className="pk-glyph pk-glyph--a">
            <Glyph kind="tilted" id="pk-g1" />
          </div>
          <svg className="pk-svg" viewBox="0 0 640 300" focusable="false">
            <path d="M262 112H370" stroke="var(--cb-ink)" strokeWidth="3" />
            <path d="M360 102L374 112L360 122" fill="none" stroke="var(--cb-ink)" strokeWidth="3" />
          </svg>
          <div className="pk-glyph pk-glyph--b">
            <Glyph kind="elsewhere" id="pk-g2" />
          </div>
          <p className="pk-lab pk-lab--ga">skewed</p>
          <p className="pk-lab pk-lab--gb">swapped through an AMM</p>
        </div>
        <p className="pk-copy">
          <span className="pk-lead">Then</span> one-sided flow leaves the position skewed. Managers fix it by swapping through
          AMMs, paying fees and slippage.
        </p>
      </div>
    </div>
  );
}

/* ---------- 3. Insight ---------- */

function Insight() {
  return (
    <div className="pk-body pk-body--insight">
      <h2 className="pk-h">On Hyperliquid, the order book is chain state.</h2>
      <div className="pk-insight-copy">
        <p className="pk-copy">
          A contract reads HyperCore&rsquo;s best bid and ask in the same block, and can place orders on that book.
        </p>
        <p className="pk-copy pk-copy--strong">An EVM transaction can&rsquo;t move the in&#8209;block price.</p>
      </div>
      <div className="pk-fig pk-fig--chain" aria-hidden="true">
        <svg className="pk-svg" viewBox="0 0 640 520" focusable="false">
          {/* the two sides */}
          <path d="M300 70V470" stroke="var(--cb-guide-strong)" strokeWidth="2" strokeDasharray="4 6" />
          {/* the contract */}
          <rect x="12" y="150" width="140" height="230" rx="4" fill="var(--cb-paper)" stroke="var(--cb-ink)" strokeWidth="2.4" />
          <path d="M34 196H130M34 214H112M34 232H122" stroke="var(--cb-guide-strong)" strokeWidth="3" strokeLinecap="round" />
          {/* the book */}
          <Book cx={540} top={178} step={22} h={13} mid={268} />
          {/* read: the book, into the contract, in the same block */}
          <path d="M440 204H170" stroke="var(--cb-ink)" strokeWidth="2.6" strokeDasharray="7 5" />
          <path d="M182 194L164 204L182 214" fill="none" stroke="var(--cb-ink)" strokeWidth="2.6" />
          {/* write: an order, out of the contract, onto the book */}
          <path d="M160 336H430" stroke="var(--cb-transit-strong)" strokeWidth="2.6" strokeDasharray="7 5" />
          <path d="M420 326L438 336L420 346" fill="none" stroke="var(--cb-transit-strong)" strokeWidth="2.6" />
        </svg>
        <p className="pk-lab pk-lab--side pk-lab--evm">HyperEVM</p>
        <p className="pk-lab pk-lab--side pk-lab--core">HyperCore</p>
        <p className="pk-lab pk-lab--contract">contract</p>
        <p className="pk-lab pk-lab--spot">spot order book</p>
        <p className="pk-lab pk-lab--read">best bid and ask, same block</p>
        <p className="pk-lab pk-lab--readhex">
          precompile <span className="pk-hex">0x080e</span>
        </p>
        <p className="pk-lab pk-lab--write">orders, through CoreWriter</p>
        <p className="pk-lab pk-lab--writehex">
          <span className="pk-hex">0x3333&hellip;3333</span>
        </p>
      </div>
    </div>
  );
}

/* ---------- 4. Mechanism ---------- */

function Mechanism() {
  return (
    <div className="pk-body pk-body--mech">
      <h2 className="pk-h">
        Priced from the book.
        <br />
        Rebalanced on the book.
      </h2>
      <div className="pk-mech-copy">
        <p className="pk-copy">
          Past the curator&rsquo;s band, the book leg posts a maker order on HyperCore. When it fills, net exposure is back on
          target, without swapping through an AMM.
        </p>
        <p className="pk-note">The gap term builds on Aven&rsquo;s in-block pricing.</p>
      </div>
      <div className="pk-fig pk-fig--mech">
        <div className="pk-instr" aria-hidden="true">
          <svg className="pk-svg" viewBox="0 0 1400 600" focusable="false">
            <MechStatic />
          </svg>
          <div className="pk-layer pk-needle-layer">
            <svg className="pk-svg" viewBox="0 0 1400 600" focusable="false">
              <path d="M700 150V470" stroke="var(--cb-ink)" strokeWidth="2.4" />
            </svg>
          </div>
          <div className="pk-layer pk-pan pk-pan--pool">
            <svg className="pk-svg" viewBox="0 0 1400 600" focusable="false">
              <MechPan cx={330} />
              <PoolBand />
            </svg>
            <Weight kind="flow" className="pk-w pk-w--s1" />
            <Weight kind="flow" className="pk-w pk-w--s2" />
            <Weight kind="flow" className="pk-w pk-w--s3" />
            <p className="pk-lab pk-lab--hype">HYPE</p>
            <p className="pk-lab pk-lab--usdc">USDC</p>
            <p className="pk-lab pk-lab--price">pool price</p>
          </div>
          <div className="pk-layer pk-pan pk-pan--book">
            <svg className="pk-svg" viewBox="0 0 1400 600" focusable="false">
              <MechPan cx={1070} />
              <Book cx={1040} top={228} step={20} h={12} mid={311} />
            </svg>
            <Weight kind="pending" className="pk-w pk-w--pending" />
            <Weight kind="brass" className="pk-w pk-w--brass" gradientId="pk-brass-mech" />
            <p className="pk-lab pk-lab--order pk-lab--resting">maker order, resting</p>
            <p className="pk-lab pk-lab--order pk-lab--filled">maker order, filled</p>
          </div>
          <div className="pk-layer pk-beam">
            <svg className="pk-svg" viewBox="0 0 1400 600" focusable="false">
              <rect x="150" y="147.5" width="1100" height="5" rx="2.5" fill="var(--cb-ink)" />
              <circle cx="330" cy="159" r="6" fill="var(--cb-paper)" stroke="var(--cb-ink)" strokeWidth="2.4" />
              <circle cx="1070" cy="159" r="6" fill="var(--cb-paper)" stroke="var(--cb-ink)" strokeWidth="2.4" />
              <circle cx="700" cy="150" r="8" fill="var(--cb-paper)" stroke="var(--cb-ink)" strokeWidth="3.2" />
            </svg>
            <p className="pk-formula">fee = base + gap + spread + skew</p>
          </div>
        </div>
        <p className="pk-lab pk-lab--arc pk-lab--hard-l">hard</p>
        <p className="pk-lab pk-lab--arc pk-lab--soft-l">soft</p>
        <p className="pk-lab pk-lab--arc pk-lab--soft-r">soft</p>
        <p className="pk-lab pk-lab--arc pk-lab--hard-r">hard</p>
        <p className="pk-panlabel pk-panlabel--pool">
          <span>Pool leg</span>
          Uniswap v4 position on HyperEVM
        </p>
        <p className="pk-panlabel pk-panlabel--book">
          <span>Book leg</span>
          Float on the HyperCore spot book
        </p>
      </div>
    </div>
  );
}

/** Post, knife-edge, base and the graduated arc (gain 0.8 degrees per 1% skew; long ticks at the soft and hard bands). */
function MechStatic() {
  const R = 330;
  const gain = 0.8;
  const seg = (s: number, r0: number) => {
    const a = (s * gain * Math.PI) / 180;
    const x0 = 700 + r0 * Math.sin(a);
    const y0 = 150 + r0 * Math.cos(a);
    const x1 = 700 + R * Math.sin(a);
    const y1 = 150 + R * Math.cos(a);
    return `M${x0.toFixed(1)} ${y0.toFixed(1)}L${x1.toFixed(1)} ${y1.toFixed(1)}`;
  };
  let minor = "";
  let major = "";
  for (let s = -16; s <= 16; s++) {
    if (s === 0) continue;
    const abs = Math.abs(s);
    if (abs === 5 || abs === 15) major += seg(s, R - 22);
    else minor += seg(s, abs % 5 === 0 ? R - 14 : R - 9);
  }
  const span = (16.6 * gain * Math.PI) / 180;
  const ax = R * Math.sin(span);
  const ay = 150 + R * Math.cos(span);
  return (
    <g>
      <path d="M700 152L714 172H686Z" fill="var(--cb-ink)" />
      <rect x="696.5" y="170" width="7" height="392" fill="var(--cb-ink)" />
      <path d="M625 562H775L793 580H607Z" fill="var(--cb-ink)" />
      <path
        d={`M${(700 - ax).toFixed(1)} ${ay.toFixed(1)}A${R} ${R} 0 0 0 ${(700 + ax).toFixed(1)} ${ay.toFixed(1)}`}
        fill="none"
        stroke="var(--cb-guide-strong)"
        strokeWidth="1.4"
      />
      <path d={minor} stroke="var(--cb-guide-strong)" strokeWidth="1.4" />
      <path d={major} stroke="var(--cb-ink)" strokeWidth="2.2" />
    </g>
  );
}

function MechPan({ cx }: { cx: number }) {
  return (
    <g stroke="var(--cb-ink)" fill="none">
      <path d={`M${cx - 140} 200H${cx + 140}L${cx + 154} 430H${cx - 154}Z`} fill="var(--cb-paper)" stroke="none" />
      <path d={`M${cx} 165V200`} strokeWidth="2.2" />
      <path d={`M${cx - 140} 200H${cx + 140}`} strokeWidth="2.8" strokeLinecap="round" />
      <path d={`M${cx - 140} 200L${cx - 154} 430M${cx + 140} 200L${cx + 154} 430`} strokeWidth="1.5" />
      <circle cx={cx - 140} cy="200" r="2.6" fill="var(--cb-paper)" strokeWidth="1.5" />
      <circle cx={cx + 140} cy="200" r="2.6" fill="var(--cb-paper)" strokeWidth="1.5" />
      <path d={`M${cx - 162} 430H${cx + 162}L${cx + 155} 439Q${cx} 446 ${cx - 155} 439Z`} fill="var(--cb-ink)" stroke="none" />
    </g>
  );
}

function PoolBand() {
  return (
    <g>
      <g fill="var(--cb-ink)">
        {Array.from({ length: 10 }, (_, i) => (
          <rect key={`h${i}`} x="200" y={238 + i * 7} width="170" height="2" />
        ))}
        <rect x="192" y="309" width="186" height="3" />
      </g>
      <g fill="#9aa09b">
        {Array.from({ length: 10 }, (_, i) => (
          <rect key={`u${i}`} x="200" y={322 + i * 7} width="170" height="2" />
        ))}
      </g>
    </g>
  );
}

/* ---------- 5. Curation ---------- */

function Curation() {
  return (
    <div className="pk-body pk-body--curation">
      <h2 className="pk-h pk-h--wide">A curator steers within fixed bounds and is paid only for beating HODL.</h2>
      <ul className="pk-list">
        <li>Parameters change only inside immutable bounds, after a delay. Depositors can exit during it.</li>
        <li>NAV is computed on-chain across both venues.</li>
        <li>The performance fee is charged only on outperformance against HODL, with a high&#8209;water mark.</li>
        <li>A strategy migration, such as a new target weight, rebalances as a maker on the book.</li>
      </ul>
      <div className="pk-fig pk-fig--bounds" aria-hidden="true">
        <svg className="pk-svg" viewBox="0 0 640 400" focusable="false">
          {/* scale, 0% to 100% */}
          <path d="M20 182H620" stroke="var(--cb-ink)" strokeWidth="2" />
          {Array.from({ length: 11 }, (_, i) => {
            const x = 20 + i * 60;
            const long = i === 0 || i === 10;
            return <path key={i} d={`M${x} 182V${long ? 200 : 192}`} stroke="var(--cb-ink)" strokeWidth="1.6" />;
          })}
          {/* immutable bounds: 20% to 80% */}
          <rect x="140" y="172" width="360" height="20" fill="var(--cb-guide-strong)" fillOpacity="0.55" />
          <path d="M140 156V208M500 156V208" stroke="var(--cb-ink)" strokeWidth="3" />
          {/* the change: 50% to 35%, after the delay */}
          <path d="M320 128Q275 82 230 128" fill="none" stroke="var(--cb-ink)" strokeWidth="2" />
          <path d="M228 114L229 130L243 124" fill="none" stroke="var(--cb-ink)" strokeWidth="2" />
          <path d="M320 168L310 146H330Z" fill="var(--cb-ink)" />
          <path d="M230 168L220 146H240Z" fill="none" stroke="var(--cb-transit-strong)" strokeWidth="1.8" strokeDasharray="4 3" />
        </svg>
        <p className="pk-lab pk-lab--title">Target HYPE weight</p>
        <p className="pk-lab pk-lab--delay">after the delay</p>
        <p className="pk-lab pk-lab--p50 num">50%</p>
        <p className="pk-lab pk-lab--p35 num">35%</p>
        <p className="pk-lab pk-lab--p0 num">0%</p>
        <p className="pk-lab pk-lab--p20 num">20%</p>
        <p className="pk-lab pk-lab--p80 num">80%</p>
        <p className="pk-lab pk-lab--p100 num">100%</p>
        <p className="pk-lab pk-lab--bounds">immutable bounds</p>
        <Weight kind="brass" className="pk-w pk-w--legend" gradientId="pk-brass-cur" />
        <p className="pk-lab pk-lab--maker">The vault is now long HYPE against its target, so the book leg sells as a maker.</p>
        <p className="pk-lab pk-lab--demo">Shown in the local devnet demo.</p>
      </div>
    </div>
  );
}

/* ---------- 6. Post-quantum curator ---------- */

const PQ_FACTS: { figure: string; text: ReactNode }[] = [
  { figure: "keccak\u2011256", text: "is the only assumption. No elliptic curve, no lattice." },
  { figure: "2,144 B", text: "one-time signature (WOTS+) plus a Merkle proof. 1,024 keys per tree, rotated by a signed call." },
  { figure: "~92k gas", text: "to verify a signature on-chain. The whole signed strategy change is about 378k, well inside HyperEVM\u2019s 2M-gas fast blocks." },
  { figure: "0 lines", text: "changed in the hook or the vault. The curator is simply this contract\u2019s address." },
];

function Quantum() {
  return (
    <div className="pk-body pk-body--quantum">
      <h2 className="pk-h">
        One key steers the vault.
        <br />
        It can be post&#8209;quantum.
      </h2>
      <ul className="pk-list">
        <li>The curator is the only privileged key. Prices are read in-block, the HyperCore account is contract code, and anyone can poke.</li>
        <li>
          <span className="pk-cmd">PostQuantumCurator</span> holds the role and acts only on a hash-based one-time signature, verified on-chain.
        </li>
        <li>Hybrid mode also requires today&rsquo;s ECDSA signer, so an attacker needs both keys.</li>
      </ul>
      <dl className="pk-ledger pk-ledger--quantum">
        {PQ_FACTS.map((row) => (
          <div className="pk-ledger-row" key={row.figure}>
            <dt className="pk-ledger-fig num">{row.figure}</dt>
            <dd className="pk-ledger-text">{row.text}</dd>
          </div>
        ))}
      </dl>
      <p className="pk-note pk-quantum-note">
        On Dec 2, 2026 the NSA urged an immediate move to post-quantum cryptography; Ethereum&rsquo;s research favours hash-based signatures over
        Keccak&#8209;256. This protects curator authority. Depositors&rsquo; wallets still use HyperEVM&rsquo;s ECDSA.
      </p>
    </div>
  );
}

/* ---------- 7. Proof ---------- */

const PROOF: { figure: string; text: ReactNode }[] = [
  { figure: "170", text: "Foundry tests: unit, integration, fuzz and invariant, including 37 for the post-quantum curator." },
  { figure: "97.3%", text: "of lines covered, and 80.8% of branches (the assembly verifier is fuzzed instead)." },
  {
    figure: "7 fixed",
    text: "findings from an independent review: 1 High, 3 Medium, 3 Low. Each is kept as a regression test.",
  },
  { figure: "Exact", text: "Uniswap’s V4Quoter quotes match the executed swap, including with the vault skewed." },
  {
    figure: "1 command",
    text: (
      <>
        <span className="pk-cmd">pnpm devnet</span> runs the stack locally, with real mainnet prices mirrored and HyperCore
        fills simulated.
      </>
    ),
  },
  {
    figure: "Live",
    text: (
      <>
        <a className="cb-link" href={SITE_URL} translate="no">
          {SITE_LABEL}
        </a>
        : the site, docs and app.
      </>
    ),
  },
];

function Proof() {
  return (
    <div className="pk-body pk-body--proof">
      <h2 className="pk-h">
        Tested and runnable.
        <br />
        Not deployed on&#8209;chain yet.
      </h2>
      <dl className="pk-ledger">
        {PROOF.map((row) => (
          <div className="pk-ledger-row" key={row.figure}>
            <dt className="pk-ledger-fig num">{row.figure}</dt>
            <dd className="pk-ledger-text">{row.text}</dd>
          </div>
        ))}
      </dl>
      <p className="pk-note pk-proof-note">One independent review, not a professional audit; the post-quantum curator was added after it. The local devnet is the demo.</p>
    </div>
  );
}

/* ---------- 8. What's next ---------- */

function Next() {
  return (
    <div className="pk-body pk-body--next">
      <h2 className="pk-h">
        HyperEVM first.
        <br />
        Then more venues.
      </h2>
      <ol className="pk-route">
        <li className="pk-stop pk-stop--now">
          <span className="pk-stop-name">HyperEVM</span>
          <span className="pk-stop-note">The HYPE/USDC mandate, on HyperCore&rsquo;s book.</span>
        </li>
        <li className="pk-stop">
          <span className="pk-stop-name">Elysium</span>
          <span className="pk-stop-note">Once its HyperCore read and write upgrade ships.</span>
        </li>
        <li className="pk-stop">
          <span className="pk-stop-name">Base and Monad</span>
          <span className="pk-stop-note">Same-EVM books, Hanji and Kuru, behind an oracle guard.</span>
        </li>
      </ol>
      <p className="pk-copy pk-next-also">
        Alongside: a vault factory with more curators, and a professional audit, post-quantum curator included, before any outside deposits.
      </p>
      <p className="pk-links">
        <Mark className="pk-links-mark" />
        <a className="cb-link" href={REPO_URL} translate="no">
          {REPO_LABEL}
        </a>
        <a className="cb-link" href={SITE_URL} translate="no">
          {SITE_LABEL}
        </a>
      </p>
    </div>
  );
}

export const SLIDES: DeckSlide[] = [
  { id: "title", title: "Counterbook", node: <Title />, brand: false },
  { id: "problem", title: "LPs lose twice", node: <Problem /> },
  { id: "insight", title: "The order book is chain state", node: <Insight /> },
  { id: "mechanism", title: "Priced from the book, rebalanced on the book", node: <Mechanism /> },
  { id: "curation", title: "Curation", node: <Curation /> },
  { id: "quantum", title: "Post-quantum curator", node: <Quantum /> },
  { id: "proof", title: "Proof", node: <Proof /> },
  { id: "next", title: "What’s next", node: <Next /> },
];
