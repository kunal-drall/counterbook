import type { CSSProperties } from "react";
import { BookPan } from "./BookPan";
import { Weight } from "./Weight";

export type SceneState = {
  /** Vault skew k in percent. Positive = the pool leg took in HYPE (left pan down). */
  k: number;
  swaps: 0 | 1 | 2 | 3;
  order: "none" | "resting" | "filled";
  notes: "none" | "priced" | "verify";
  read?: boolean;
  dispatch?: boolean;
};

export const LEVEL: SceneState = { k: 0, swaps: 0, order: "none", notes: "none" };

/**
 * The instrument: an assay balance whose beam is the headline.
 * Positions live in landing.css as design units (`--u`) so the drawing scales as one piece.
 * The motion script drives the parts by their data attributes; a static copy renders a given state.
 */
export function Scene({
  state = LEVEL,
  heading = false,
  idPrefix,
  live = true,
}: {
  state?: SceneState;
  /** The hero copy carries the page's h1; static copies are decorative. */
  heading?: boolean;
  idPrefix: string;
  live?: boolean;
}) {
  const style = { "--k": state.k } as CSSProperties;
  const Beam = heading ? "h1" : "p";

  return (
    <div
      className="cb-box"
      style={style}
      data-scene
      data-notes={state.notes}
      data-order={state.order}
      data-swaps={state.swaps}
      data-read={state.read ? "on" : undefined}
      data-dispatch={state.dispatch ? "on" : undefined}
      aria-hidden={heading ? undefined : true}
    >
      {/* Fixed parts: post, fulcrum, base, graduated arc */}
      <div className="cb-post" aria-hidden="true" />
      <div className="cb-fulcrum" aria-hidden="true" />
      <div className="cb-base" aria-hidden="true" />
      <svg className="cb-arc cb-arc--narrow" viewBox="-230 930 460 170" aria-hidden="true" focusable="false">
        <ArcScale gain={0.8} span={15} />
      </svg>
      <svg className="cb-arc cb-arc--wide" viewBox="-230 930 460 170" aria-hidden="true" focusable="false">
        <ArcScale gain={0.6} span={18} />
      </svg>
      <div className="cb-pointer" data-pointer aria-hidden="true">
        <span className="cb-pointer-needle" />
      </div>
      <p className="cb-note cb-note--skew" data-note="priced" aria-hidden="true">
        skew
      </p>

      {/* The beam: "One inventory." rests on the knife-edge; the post splits "Two venues." */}
      <div className="cb-beam" data-beam>
        <p className="cb-note cb-note--nav" data-note="verify" aria-hidden="true">
          NAV = P&#8202;&middot;&#8202;X + Y, both legs valued at the book mid
        </p>
        <Beam className="cb-headline">
          <span className="cb-l1">One inventory.</span>{" "}
          <span className="cb-l2">
            <span className="cb-l2-a">Two</span> <span className="cb-l2-b">venues.</span>
          </span>
        </Beam>
        <span className="cb-rule" aria-hidden="true" />
        <span className="cb-hook cb-hook--pool" aria-hidden="true" />
        <span className="cb-hook cb-hook--book" aria-hidden="true" />
        <span className="cb-boss" aria-hidden="true" />
        <span className="cb-read" data-read aria-hidden="true">
          <span className="cb-read-line" />
          <span className="cb-read-label">book read in the same block</span>
        </span>
        <span className="cb-dispatch" data-dispatch aria-hidden="true">
          <span className="cb-dispatch-line" />
          <span className="cb-dispatch-label">order sent through CoreWriter</span>
        </span>
      </div>

      {/* Pool leg: one concentrated v4 range is uniform liquidity across its ticks. */}
      <div className="cb-pan cb-pan--pool" data-pan="pool" aria-hidden="true">
        <Hanger />
        <div className="cb-pan-body">
          <div className="cb-band">
            <span className="cb-band-asset cb-band-asset--top">HYPE</span>
            <span className="cb-band-ticks cb-band-ticks--hype" />
            <span className="cb-band-price">
              <span className="cb-band-price-label">pool price</span>
            </span>
            <span className="cb-band-ticks cb-band-ticks--usdc" />
            <span className="cb-band-asset cb-band-asset--bottom">USDC</span>
          </div>
          <div className="cb-gap" data-note="priced">
            <span className="cb-gap-mid" />
            <span className="cb-gap-label">gap to the book</span>
          </div>
          <p className="cb-note cb-note--pool" data-note="verify">
            position valued at the book mid
          </p>
          <div className="cb-swaps">
            <Weight kind="flow" className="cb-swap cb-swap--1" />
            <Weight kind="flow" className="cb-swap cb-swap--2" />
            <Weight kind="flow" className="cb-swap cb-swap--3" />
          </div>
        </div>
      </div>

      {/* Book leg: the live HyperCore book, and where the vault's order rests. */}
      <div className="cb-pan cb-pan--book" data-pan="book">
        <Hanger />
        <div className="cb-pan-body">
          <BookPan live={live} idPrefix={idPrefix} />
          <div className="cb-order" data-order-plate aria-hidden="true">
            <span className="cb-order-plate" />
            <span className="cb-order-fill" data-order-fill />
            <span className="cb-order-label">
              <span className="cb-order-state cb-order-state--resting">vault&rsquo;s maker order, resting</span>
              <span className="cb-order-state cb-order-state--filled">filled</span>
            </span>
          </div>
          <div className="cb-cw" data-cw aria-hidden="true">
            <Weight kind="brass" className="cb-cw-brass" gradientId={`${idPrefix}-brass`} />
          </div>
          <p className="cb-note cb-note--book" data-note="verify" aria-hidden="true">
            balances read from HyperCore, <span className="cb-hex">0x&hellip;0801</span>
          </p>
          <p className="cb-note cb-note--mid" data-note="verify" aria-hidden="true">
            best bid and ask, <span className="cb-hex">0x&hellip;080e</span>
          </p>
        </div>
      </div>

      <p className="cb-pan-label cb-pan-label--pool">
        <span className="cb-pan-label-name">Pool leg</span>
        <span className="cb-pan-label-desc">Uniswap v4 position on HyperEVM</span>
      </p>
      <p className="cb-pan-label cb-pan-label--book">
        <span className="cb-pan-label-name">Book leg</span>
        <span className="cb-pan-label-desc">Float on the HyperCore spot book</span>
      </p>
    </div>
  );
}

/** Rod, crossbar, two hangers and the pan plate, in the pan's design units (narrow 184 x 270, wide 300 x 348). */
function Hanger() {
  return (
    <>
      <svg className="cb-hanger cb-hanger--narrow" viewBox="0 0 184 270" aria-hidden="true" focusable="false">
        <HangerPaths w={184} rodTo={54} bar={14} foot={4} plateY={259} />
      </svg>
      <svg className="cb-hanger cb-hanger--wide" viewBox="0 0 300 348" aria-hidden="true" focusable="false">
        <HangerPaths w={300} rodTo={40} bar={24} foot={6} plateY={336} />
      </svg>
    </>
  );
}

function HangerPaths({ w, rodTo, bar, foot, plateY }: { w: number; rodTo: number; bar: number; foot: number; plateY: number }) {
  const c = w / 2;
  return (
    <g stroke="var(--cb-ink)" fill="none">
      {/* paper inside the cage, so the pointer passes behind the pan */}
      <path d={`M${bar} ${rodTo}H${w - bar}L${w - foot} ${plateY}H${foot}Z`} fill="var(--cb-paper)" stroke="none" />
      <path d={`M${c} 11V${rodTo}`} strokeWidth="2" />
      <path d={`M${bar} ${rodTo}H${w - bar}`} strokeWidth="2.4" strokeLinecap="round" />
      <path d={`M${bar} ${rodTo}L${foot} ${plateY}M${w - bar} ${rodTo}L${w - foot} ${plateY}`} strokeWidth="1.4" />
      <circle cx={bar} cy={rodTo} r="2.2" fill="var(--cb-paper)" strokeWidth="1.4" />
      <circle cx={w - bar} cy={rodTo} r="2.2" fill="var(--cb-paper)" strokeWidth="1.4" />
      <path
        d={`M0 ${plateY}H${w}L${w - 6} ${plateY + 8}Q${c} ${plateY + 14} 6 ${plateY + 8}Z`}
        fill="var(--cb-ink)"
        stroke="none"
      />
    </g>
  );
}

/**
 * Graduations under the pointer: one tick per 1% of skew, long ticks at the curator's
 * soft band and hard band. No values, because the bands are mandate parameters.
 * Geometry: pivot at (0, 0), radius 1000; `gain` degrees of beam tilt per 1% of skew.
 */
function ArcScale({ gain, span }: { gain: number; span: number }) {
  // One path per tick class keeps the markup small (the scene renders several times).
  const seg = (s: number, r0: number) => {
    const a = (s * gain * Math.PI) / 180;
    const sin = Math.sin(a);
    const cos = Math.cos(a);
    return `M${(r0 * sin).toFixed(1)} ${(r0 * cos).toFixed(1)}L${(1000 * sin).toFixed(1)} ${(1000 * cos).toFixed(1)}`;
  };
  let minor = "";
  let major = seg(0, 930);
  let soft = "";
  for (let s = -span; s <= span; s++) {
    const abs = Math.abs(s);
    if (s === 0) continue;
    if (abs === 5) soft += seg(s, 945);
    else if (abs === 15) major += seg(s, 945);
    else minor += seg(s, abs % 5 === 0 ? 962 : 975);
  }
  const label = (s: number, text: string) => {
    const a = (s * gain * Math.PI) / 180;
    return (
      <text x={(1052 * Math.sin(a)).toFixed(1)} y={(1052 * Math.cos(a)).toFixed(1)} className="cb-arc-label" textAnchor="middle">
        {text}
      </text>
    );
  };
  return (
    <g>
      <path d={arcPath(1000, (span + 0.6) * gain)} className="cb-arc-line" />
      <path d={minor} className="cb-arc-minor" />
      <path d={major} className="cb-arc-major" />
      <path d={soft} className="cb-arc-major cb-arc-soft" />
      {label(-5, "soft")}
      {label(5, "soft")}
      {label(-15, "hard")}
      {label(15, "hard")}
    </g>
  );
}

function arcPath(r: number, spanDeg: number) {
  const a = (Math.abs(spanDeg) * Math.PI) / 180;
  const x = r * Math.sin(a);
  const y = r * Math.cos(a);
  return `M ${(-x).toFixed(2)} ${y.toFixed(2)} A ${r} ${r} 0 0 0 ${x.toFixed(2)} ${y.toFixed(2)}`;
}
