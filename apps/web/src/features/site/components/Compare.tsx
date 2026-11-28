import { APPROACHES } from "../content";
import { Glyph } from "./Glyph";

export function Compare() {
  return (
    <section className="cb-section" aria-labelledby="compare">
      <h2 className="cb-section-head" id="compare">
        How it compares
      </h2>
      <p className="cb-lede">
        Each approach below solves part of the problem. Counterbook combines book pricing with rebalancing on the book itself, and
        it has limits of its own.
      </p>
      <table className="cb-compare">
        <caption className="cb-sr">How Counterbook compares with fee-only hooks, liquidity managers and perp hedges</caption>
        <thead>
          <tr>
            <td aria-hidden="true" />
            <th scope="col">Approach</th>
            <th scope="col">What it does</th>
            <th scope="col">What it leaves</th>
          </tr>
        </thead>
        <tbody>
          {APPROACHES.map((a, i) => (
            <tr key={a.name} data-ours={a.ours ? "" : undefined}>
              <td className="cb-compare-glyph">
                <Glyph kind={a.glyph} id={`glyph-${i}`} />
              </td>
              <th scope="row" className="cb-compare-name">
                {a.name}
                {a.examples.length ? (
                  <small>
                    for example{" "}
                    {a.examples.map((e, j) => (
                      <span key={e.href}>
                        {j > 0 ? (j === a.examples.length - 1 ? " and " : ", ") : null}
                        <a className="cb-link" href={e.href} rel="noopener noreferrer">
                          {e.label}
                        </a>
                      </span>
                    ))}
                  </small>
                ) : (
                  <small>this vault</small>
                )}
              </th>
              <td className="cb-compare-does">{a.does}</td>
              <td className="cb-compare-leaves" data-label="Leaves">
                {a.leaves}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="cb-limits">
        <h3>Limits, stated plainly</h3>
        <ul>
          <li>HyperCore executes CoreWriter orders a few seconds after the EVM block. The vault never sees a fill directly; it infers fills from its balances.</li>
          <li>Maker orders can go unfilled. Past the hard band the vault uses an immediate-or-cancel order instead, which pays the taker fee.</li>
          <li>Redeeming the book leg is asynchronous: your share of the HyperCore float is returned through a claim after it moves back to HyperEVM.</li>
          <li>If a HyperCore read fails, the swap still goes through, at a fixed fallback fee.</li>
        </ul>
      </div>
    </section>
  );
}
