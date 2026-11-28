import { CREDITS } from "../content";
import { Mark } from "./Mark";

export function Footer() {
  return (
    <footer className="cb-footer">
      <div>
        <p className="cb-brand" style={{ marginBottom: 12 }}>
          <Mark className="cb-mark" />
          <span translate="no">Counterbook</span>
        </p>
        <p>One inventory. Two venues.</p>
      </div>
      <div>
        <p>
          <strong>Built on Uniswap v4. Uses Hyperliquid HyperCore.</strong> Counterbook is independent and is not affiliated with or
          endorsed by Uniswap Labs or Hyperliquid.
        </p>
      </div>
      <div>
        <p style={{ marginBottom: 8 }}>
          <strong>Builds on</strong>
        </p>
        <ul>
          {CREDITS.map((c) => (
            <li key={c.href}>
              <a className="cb-link" href={c.href} rel="noopener noreferrer">
                {c.label}
              </a>
              , {c.what}
            </li>
          ))}
          <li>Set in Archivo and IBM Plex Mono</li>
        </ul>
      </div>
    </footer>
  );
}
