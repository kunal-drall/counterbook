import { APP_URL, BEATS, DOCS_PATH, ONE_LINER, type Beat } from "../content";
import { Header } from "../components/Header";
import { Weight } from "./Weight";
import { MotionLoader } from "./MotionLoader";
import { Scene, type SceneState } from "./Scene";

const SECTION_ID = "how-it-works";

/** Timeline positions where each beat is fully shown (see motion.ts BEAT_AT), as a share of 10. */
const ANCHOR_AT: Record<string, number> = { priced: 2.4, skew: 5.0, counterweight: 7.9, verify: 9.3 };

/** The state each beat is drawn in for the static version. */
const STATIC_STATE: Record<string, SceneState> = {
  priced: { k: 4, swaps: 1, order: "none", notes: "priced", read: true },
  skew: { k: 12, swaps: 3, order: "none", notes: "none" },
  counterweight: { k: 0, swaps: 3, order: "filled", notes: "none" },
  verify: { k: 0, swaps: 3, order: "filled", notes: "verify" },
};

function BeatCopy({ beat, as: H = "h2" }: { beat: Beat; as?: "h2" }) {
  return (
    <>
      <H>{beat.title}</H>
      <p>{beat.body}</p>
      {beat.id === "priced" ? (
        <p className="cb-cap-formula" aria-label="fee equals base plus gap plus spread plus skew">
          fee = <var>base</var> + <var>gap</var> + <var>spread</var> + <var>skew</var>
        </p>
      ) : null}
      {beat.note ? <p className="cb-cap-note">{beat.note}</p> : null}
    </>
  );
}

export function Mechanism() {
  return (
    <section className="cb-mech" id={SECTION_ID} aria-label="How Counterbook works">
      <div className="cb-sticky">
        <Header />
        <div className="cb-scene-main">
          <div className="cb-stage">
            <Scene heading idPrefix="hero" />
          </div>
          <div className="cb-captions">
          <div className="cb-cap" data-cap="hero">
            <p className="cb-hero-copy">{ONE_LINER}</p>
            <div className="cb-actions">
              <a className="cb-btn cb-btn--primary" href={APP_URL}>
                <Weight kind="brass" className="cb-btn-weight" gradientId="btn-brass" />
                Open the app
              </a>
              <a className="cb-btn cb-btn--quiet" href={DOCS_PATH}>
                Read the docs
              </a>
            </div>
          </div>
          {BEATS.map((beat) => (
            <div key={beat.id} className="cb-cap" data-cap={beat.id}>
              <BeatCopy beat={beat} />
            </div>
          ))}
          </div>
        </div>
        <nav className="cb-rail" aria-label="Steps of the sequence">
          <ol className="cb-rail-list">
            <li>
              <a href={`#${SECTION_ID}`} data-rail="hero" aria-current="step">
                <span className="cb-rail-label">One inventory, two venues</span>
                <span className="cb-rail-tick" aria-hidden="true" />
              </a>
            </li>
            {BEATS.map((beat) => (
              <li key={beat.id}>
                <a href={`#step-${beat.id}`} data-rail={beat.id}>
                  <span className="cb-rail-label">{beat.rail}</span>
                  <span className="cb-rail-tick" aria-hidden="true" />
                </a>
              </li>
            ))}
          </ol>
        </nav>
      </div>

      {/* Scroll targets for the rail; only laid out in the motion layout. */}
      {BEATS.map((beat) => (
        <span
          key={beat.id}
          id={`step-${beat.id}`}
          className="cb-anchor"
          style={{ top: `calc((640svh - 100svh) * ${(ANCHOR_AT[beat.id] ?? 0) / 10})` }}
          aria-hidden="true"
        />
      ))}

      {/* The complete static version: reduced motion, or no JavaScript. */}
      <div className="cb-static" data-static-copy>
        {BEATS.map((beat) => (
          <article key={beat.id} className="cb-static-beat" aria-labelledby={`static-${beat.id}`}>
            <div className="cb-static-text">
              <h2 id={`static-${beat.id}`}>{beat.title}</h2>
              <p>{beat.body}</p>
              {beat.id === "priced" ? (
                <p className="cb-cap-formula" aria-label="fee equals base plus gap plus spread plus skew">
                  fee = <var>base</var> + <var>gap</var> + <var>spread</var> + <var>skew</var>
                </p>
              ) : null}
              {beat.note ? <p className="cb-cap-note">{beat.note}</p> : null}
            </div>
            <Scene state={STATIC_STATE[beat.id]} idPrefix={`static-${beat.id}`} />
          </article>
        ))}
      </div>

      <MotionLoader sectionId={SECTION_ID} />
    </section>
  );
}
