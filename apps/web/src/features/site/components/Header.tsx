import { APP_URL, DOCS_PATH } from "../content";
import { Mark } from "./Mark";

export function Header() {
  return (
    <header className="cb-header">
      <a className="cb-brand" href="/about" aria-label="Counterbook, home">
        <Mark className="cb-mark" />
        <span translate="no">Counterbook</span>
      </a>
      <nav className="cb-nav" aria-label="Main">
        <a className="cb-nav-compare" href="#compare">
          <span className="cb-nav-long">How it compares</span>
          <span className="cb-nav-short">Compare</span>
        </a>
        <a href={DOCS_PATH}>Docs</a>
        <a className="cb-nav-app" href={APP_URL}>
          <span className="cb-nav-long">Open the app</span>
          <span className="cb-nav-short">App</span>
        </a>
      </nav>
    </header>
  );
}
