/**
 * The core picture: one vault inventory held on a beam across two venues. The pool leg serves EVM
 * swaps; the book leg rebalances on HyperCore. Built in HTML so labels stay legible at 390 px.
 */
export function OneInventory() {
  return (
    <figure className="cb-balance not-prose" aria-labelledby="cb-balance-caption">
      <div className="cb-balance-head">
        <p className="cb-balance-vault">Vault</p>
        <p className="cb-balance-sub">One inventory. NAV counts both legs at the HyperCore reference price.</p>
      </div>
      <div className="cb-balance-beam" aria-hidden="true">
        <span className="cb-balance-fulcrum" />
      </div>
      <div className="cb-balance-legs">
        <section className="cb-balance-leg" aria-label="Pool leg">
          <p className="cb-balance-leg-name">Pool leg</p>
          <p className="cb-balance-leg-where">Uniswap v4 position on HyperEVM</p>
          <ul>
            <li>Routers, liquidators and contracts swap against it atomically.</li>
            <li>The hook prices every swap from the HyperCore order book, read in the same block.</li>
          </ul>
        </section>
        <section className="cb-balance-leg" aria-label="Book leg">
          <p className="cb-balance-leg-name">Book leg</p>
          <p className="cb-balance-leg-where">Spot float on HyperCore</p>
          <ul>
            <li>Held by the vault&apos;s own HyperCore account.</li>
            <li>Rebalances net exposure with maker orders sent through CoreWriter.</li>
          </ul>
        </section>
      </div>
      <p className="cb-balance-sweep">
        <span aria-hidden="true" className="cb-balance-sweep-line" />
        <span>Sweep moves assets between the legs when they drift apart</span>
        <span aria-hidden="true" className="cb-balance-sweep-line" />
      </p>
      <figcaption id="cb-balance-caption" className="sr-only">
        The vault holds one inventory across two venues: a Uniswap v4 position on HyperEVM (the pool leg) and a spot
        float on HyperCore (the book leg). A sweep moves assets between them.
      </figcaption>
    </figure>
  );
}
