import { explorer } from "@counterbook/sdk";
import { APP_URL, CONTRACT_GROUPS, DOCS_PATH, HYPERCORE_DOCS, REPO_URL, SYSTEM_ADDRESSES } from "../content";

export function CheckIt() {
  return (
    <section className="cb-section cb-check" aria-labelledby="check">
      <div>
        <h2 className="cb-section-head" id="check">
          Check it yourself
        </h2>
        <p className="cb-lede">
          Every claim on this page should be checkable. These are the places to look, including the ones that do not exist yet.
        </p>
      </div>

      <div>
        <h3 className="cb-dl-group">Product</h3>
        <dl className="cb-dl">
          <div className="cb-dl-row">
            <dt>App</dt>
            <dd>
              <a className="cb-link" href={APP_URL}>
                app.counterbook.xyz
              </a>
            </dd>
          </div>
          <div className="cb-dl-row">
            <dt>
              Docs
              <small>Fee function, both control loops, parameters and limits</small>
            </dt>
            <dd>
              <a className="cb-link" href={DOCS_PATH}>
                counterbook.xyz/docs
              </a>
            </dd>
          </div>
          <div className="cb-dl-row">
            <dt>
              Post-quantum curator
              <small>The curator role held by a hash-based key, verified on-chain over keccak-256</small>
            </dt>
            <dd>
              <a className="cb-link" href={`${DOCS_PATH}/post-quantum`}>
                counterbook.xyz/docs/post-quantum
              </a>
            </dd>
          </div>
          <div className="cb-dl-row">
            <dt>
              Watch it run
              <small>Read-only hosted devnet: simulated HyperCore, prices mirrored live, walkthrough on a loop</small>
            </dt>
            <dd>
              <a className="cb-link" href="https://devnet.counterbook.xyz" rel="noopener noreferrer">
                devnet.counterbook.xyz
              </a>
            </dd>
          </div>
          <div className="cb-dl-row">
            <dt>
              Run it locally
              <small>Real contracts on a local chain, HyperCore prices mirrored live, simulated order book</small>
            </dt>
            <dd>
              <a className="cb-link" href={`${REPO_URL}/tree/main/tools/local-devnet`} rel="noopener noreferrer">
                <code translate="no">pnpm devnet</code>
              </a>
            </dd>
          </div>
          <div className="cb-dl-row">
            <dt>Source code</dt>
            <dd>
              <a className="cb-link" href={REPO_URL} rel="noopener noreferrer">
                github.com/kunal-drall/counterbook
              </a>
            </dd>
          </div>
        </dl>

        {CONTRACT_GROUPS.map((group) => (
          <div key={group.chainId}>
            <h3 className="cb-dl-group">{group.title}</h3>
            <dl className="cb-dl">
              {group.contracts.map((c) => {
                const href = c.address ? explorer.addressUrl(c.address, group.chainId) : null;
                return (
                  <div className="cb-dl-row" key={c.name}>
                    <dt>
                      <span translate="no">{c.name}</span>
                      <small>{c.role}</small>
                    </dt>
                    <dd>
                      {c.address && href ? (
                        <a className="cb-link cb-addr" href={href} rel="noopener noreferrer" translate="no">
                          {c.address}
                        </a>
                      ) : c.address ? (
                        <code className="cb-addr" translate="no">
                          {c.address}
                        </code>
                      ) : (
                        <span className="cb-pending">Not deployed yet</span>
                      )}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </div>
        ))}

        <h3 className="cb-dl-group">Addresses the contracts use</h3>
        <dl className="cb-dl">
          {SYSTEM_ADDRESSES.map((s) => (
            <div className="cb-dl-row" key={s.address}>
              <dt>{s.label}</dt>
              <dd>
                <code className="cb-addr" translate="no">
                  {s.address}
                </code>
              </dd>
            </div>
          ))}
          <div className="cb-dl-row">
            <dt>
              The book on this page
              <small>Read in your browser, not through Counterbook</small>
            </dt>
            <dd>
              HyperCore info API, <code className="cb-addr">l2Book</code> for <code className="cb-addr">@107</code> (HYPE/USDC spot).{" "}
              <a className="cb-link" href={HYPERCORE_DOCS} rel="noopener noreferrer">
                How HyperEVM reads HyperCore
              </a>
            </dd>
          </div>
        </dl>
      </div>
    </section>
  );
}
