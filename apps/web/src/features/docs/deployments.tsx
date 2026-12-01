import { getDeployment, type Deployment } from "@counterbook/sdk";

type Network = {
  chainId: 998 | 999;
  name: string;
  /** Shown until a deployment record exists for this chain. */
  emptyLabel: string;
  emptyState: "pending" | "none";
  note: string;
};

const NETWORKS: Network[] = [
  {
    chainId: 998,
    name: "HyperEVM testnet (998)",
    emptyLabel: "Not deployed",
    emptyState: "none",
    note: "Would use Counterbook's own PoolManager, because Uniswap has no v4 deployment on 998. Run the stack locally with pnpm devnet.",
  },
  {
    chainId: 999,
    name: "HyperEVM mainnet (999)",
    emptyLabel: "Not deployed yet",
    emptyState: "none",
    note: "Uses Uniswap's PoolManager, 0x12D4Fd9C5DeDd00ab8a0bCe2CF0167bbf94b6B1F.",
  },
];

function Addr({ value }: { value: string }) {
  return <code className="cb-addr">{value}</code>;
}

function Rows({ d }: { d: Deployment }) {
  const rows: Array<[string, string]> = [
    ["CounterbookHook", d.hook],
    ["CounterbookVault", d.vault],
    ["CoreAgent", d.coreAgent],
    ["Pool id", d.poolId],
  ];
  if (d.uniswap) {
    rows.push(["PoolManager", d.uniswap.poolManager], ["StateView", d.uniswap.stateView]);
    if (d.uniswap.quoter) rows.push(["V4Quoter", d.uniswap.quoter]);
  }
  return (
    <>
      {rows.map(([label, value]) => (
        <tr key={label}>
          <td>{label}</td>
          <td>
            <Addr value={value} />
          </td>
        </tr>
      ))}
      <tr>
        <td>Deployed at block</td>
        <td className="num">{d.deployBlock.toLocaleString("en-US")}</td>
      </tr>
    </>
  );
}

/**
 * Counterbook addresses per network, from the deployment records the deploy script writes
 * (read through @counterbook/sdk `getDeployment`). Until a record exists the table says so;
 * it never shows a placeholder address.
 */
export function DeploymentStatus() {
  return (
    <div className="not-prose my-6 grid gap-6">
      {NETWORKS.map((n) => {
        const d = getDeployment(n.chainId);
        return (
          <section key={n.chainId} aria-labelledby={`deploy-${n.chainId}`} className="cb-deploy">
            <div className="cb-deploy-head">
              <h3 id={`deploy-${n.chainId}`} className="cb-deploy-name">
                {n.name}
              </h3>
              {d ? (
                <span className="cb-status" data-state="live">
                  Deployed
                </span>
              ) : (
                <span className="cb-status" data-state={n.emptyState}>
                  {n.emptyLabel}
                </span>
              )}
            </div>
            <p className="cb-deploy-note">{n.note}</p>
            {d ? (
              <div className="cb-deploy-table">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Contract</th>
                      <th scope="col">Address</th>
                    </tr>
                  </thead>
                  <tbody>
                    <Rows d={d} />
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
