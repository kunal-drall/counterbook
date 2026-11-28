import { APP_URL, DOCS_PATH } from "../content";

export function Closing() {
  return (
    <section className="cb-section cb-closing" aria-labelledby="closing">
      <h2 className="cb-closing-head" id="closing">
        Level, and checkable.
      </h2>
      <div>
        <p>
          The app reads the vault and the HyperCore book side by side. The docs cover the fee function, both control loops and the
          known limits.
        </p>
        <div className="cb-actions">
          <a className="cb-btn cb-btn--primary" href={APP_URL}>
            Open the app
          </a>
          <a className="cb-btn cb-btn--quiet" href={DOCS_PATH}>
            Read the docs
          </a>
        </div>
      </div>
    </section>
  );
}
