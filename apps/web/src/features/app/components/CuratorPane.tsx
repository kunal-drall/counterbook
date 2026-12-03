"use client";

import { DEFAULT_PARAMS_HYPE_USDC } from "@counterbook/sdk";
import { fmtBlocksAsDuration, fmtInt, fmtNum, shortHex } from "../lib/format";
import { explorerAddressUrl } from "../lib/links";
import { NETWORK_LABEL } from "../state/chain";
import { useNetwork } from "../state/network";
import type { ParamsJSON, VaultJSON } from "../data/types";
import { usePqCurator } from "../data/usePqCurator";
import { ExternalLink, Note, cx } from "./ui";

type Unit = "bp" | "mult" | "frac" | "ticks" | "blocks";
type Def = { k: string; label: string; unit: Unit; bound?: { k: string; op: "≤" | "≥" } };

const PARAMS: Def[] = [
  { k: "baseFee", label: "Base fee", unit: "bp" },
  { k: "minFee", label: "Minimum fee", unit: "bp" },
  { k: "maxFee", label: "Maximum fee", unit: "bp", bound: { k: "maxFeeCap", op: "≤" } },
  { k: "alpha", label: "Gap weight α", unit: "mult", bound: { k: "maxAlpha", op: "≤" } },
  { k: "beta", label: "Spread weight β", unit: "mult", bound: { k: "maxBeta", op: "≤" } },
  { k: "gamma", label: "Skew weight γ", unit: "mult", bound: { k: "maxGamma", op: "≤" } },
  { k: "targetWeight", label: "Target base weight", unit: "frac" },
  { k: "rangeHalfWidth", label: "Range half-width", unit: "frac" },
  { k: "softBand", label: "Soft skew band", unit: "frac" },
  { k: "hardBand", label: "Hard skew band", unit: "frac" },
  { k: "coreFloatTarget", label: "Book leg target", unit: "frac", bound: { k: "maxCoreFloat", op: "≤" } },
  { k: "maxOrderFraction", label: "Largest order", unit: "frac", bound: { k: "maxOrderFraction", op: "≤" } },
  { k: "offsetTicks", label: "Maker offset", unit: "ticks" },
  { k: "ttlBlocks", label: "Order lifetime", unit: "blocks" },
  { k: "cooldownBlocks", label: "Dispatch cooldown", unit: "blocks", bound: { k: "minCooldownBlocks", op: "≥" } },
  // Bounds gained ceilings for the three caps (maxBasisCap / maxSpreadCap / maxGapCap); shown when the vault has them.
  { k: "basisCap", label: "Basis cap", unit: "bp", bound: { k: "maxBasisCap", op: "≤" } },
  { k: "spreadCap", label: "Spread cap", unit: "bp", bound: { k: "maxSpreadCap", op: "≤" } },
  { k: "gapCap", label: "Gap cap", unit: "bp", bound: { k: "maxGapCap", op: "≤" } },
];

function fmt(v: string | number | undefined, unit: Unit): string {
  if (v == null || v === "") return "";
  const n = Number(v);
  switch (unit) {
    case "bp":
      return `${fmtNum(n / 100, 2)} bp`;
    case "mult":
      return `${fmtNum(n / 1e6, 3)}×`;
    case "frac":
      return `${fmtNum(n / 1e4, 2)}%`;
    case "ticks":
      return `${fmtInt(n)} ticks`;
    case "blocks":
      return `${fmtInt(n)} blocks`;
  }
}

export function CuratorPane({ vault, blockNumber }: { vault: VaultJSON | null; blockNumber: number | null }) {
  const { net, chainId } = useNetwork();
  const dep = net.deployment;

  if (!dep) {
    const d = DEFAULT_PARAMS_HYPE_USDC as unknown as Record<string, number>;
    return (
      <div className="flex flex-col gap-3 p-3 lg:flex-row lg:items-start">
        <div className="flex flex-col gap-3 lg:w-[38%]">
          <Note tone="transit" title={`No curator on ${NETWORK_LABEL[chainId].long} yet`}>
            After deployment this tab reads <code className="font-mono text-[11px] text-fog">params()</code>,{" "}
            <code className="font-mono text-[11px] text-fog">bounds()</code> and <code className="font-mono text-[11px] text-fog">pendingParams()</code>{" "}
            from the vault, and counts down any pending change in blocks.
          </Note>
          <p className="text-[12.5px] leading-[1.5] text-steel">
            The curator proposes parameters inside bounds fixed at deployment. A change waits out a delay before anyone can activate it, so
            depositors who disagree can redeem first. The curator can pause new deposits; it cannot move funds, change the HyperCore account,
            pause redemptions or skip the delay.
          </p>
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="type-label mb-1">SDK default parameters for this mandate, illustrative; the deployed vault&rsquo;s values replace them</h3>
          <ParamTable rows={PARAMS.map((p) => ({ def: p, current: d[p.k] }))} preview />
        </div>
      </div>
    );
  }

  if (!vault?.params) {
    return <p className="p-3 text-[12.5px] text-steel">{vault ? "params() did not return; retrying." : "Reading the vault…"}</p>;
  }

  const p = vault.params;
  const b = vault.bounds ?? {};
  const pending = vault.pending?.exists ? vault.pending : null;
  const activatesAt = pending ? Number(pending.activatesAt) : null;
  const left = activatesAt != null && blockNumber != null ? activatesAt - blockNumber : null;
  const curatorUrl = vault.curator ? explorerAddressUrl(net, vault.curator) : null;

  return (
    <div className="flex flex-col gap-3 p-3 lg:flex-row lg:items-start">
      <div className="flex flex-col gap-3 lg:w-[34%]">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="type-label">Curator</span>
          {vault.curator ? (
            curatorUrl ? (
              <ExternalLink href={curatorUrl} className="font-mono text-[12px] text-fog">
                {shortHex(vault.curator, 8, 6)}
              </ExternalLink>
            ) : (
              <span className="font-mono text-[12px] text-fog" translate="no">
                {shortHex(vault.curator, 8, 6)}
              </span>
            )
          ) : null}
        </div>
        <CuratorKey curator={vault.curator} blockNumber={blockNumber} refresh={`${vault.pending?.exists ?? false}:${vault.pending?.activatesAt ?? ""}`} />
        {pending ? (
          <div className="transit-outline rounded-[2px] px-3 py-2.5" role="status" aria-live="polite">
            <p className="type-value text-transit">Parameter change pending</p>
            <p className="mt-1 text-[12.5px] leading-[1.5] text-steel">
              Activates at block <span className="num text-fog">{fmtInt(activatesAt ?? 0)}</span>.{" "}
              {left != null && left > 0 ? (
                <>
                  <span className="num text-fog">{fmtInt(left)}</span> blocks to go, about {fmtBlocksAsDuration(left)}.
                </>
              ) : (
                <>The delay has passed; anyone can call activateParams().</>
              )}
            </p>
            <p className="mt-1 text-[12px] leading-[1.5] text-steel">If you disagree with the change, you can redeem before it activates.</p>
          </div>
        ) : (
          <p className="text-[12.5px] text-steel">No parameter change is pending.</p>
        )}
        <dl className="flex flex-col">
          <Fixed label="Fallback fee" value={fmt(b.fallbackFee, "bp")} />
          <Fixed label="Curator performance fee" value={fmt(b.curatorPerfFee, "frac")} />
          <Fixed label="Protocol performance fee" value={fmt(b.protocolPerfFee, "frac")} />
          <Fixed label="Change delay" value={b.paramDelayBlocks ? `${fmt(b.paramDelayBlocks, "blocks")}, about ${fmtBlocksAsDuration(Number(b.paramDelayBlocks))}` : ""} />
          <Fixed label="Crystallize at most every" value={fmt(b.crystallizeEveryBlocks, "blocks")} />
        </dl>
      </div>
      <div className="min-w-0 flex-1">
        <h3 className="type-label mb-1">Parameters against their immutable bounds</h3>
        <ParamTable
          rows={PARAMS.map((d) => ({ def: d, current: p[d.k], bound: d.bound ? b[d.bound.k] : undefined, pending: pending?.params[d.k] }))}
          showPending={!!pending}
        />
      </div>
    </div>
  );
}

const PQ_DOCS = "https://counterbook.xyz/docs/post-quantum";

/** What holds the curator role. A PostQuantumCurator shows its hash-based key's state, read on-chain. */
function CuratorKey({ curator, blockNumber, refresh }: { curator: VaultJSON["curator"]; blockNumber: number | null; refresh: string }) {
  const k = usePqCurator(curator, blockNumber, refresh);
  if (!curator || k.kind === "loading") return null;
  if (k.kind !== "pq") {
    return (
      <p className="text-[12px] leading-[1.5] text-steel">
        Curator key: {k.kind === "account" ? "an ECDSA account" : "a contract"}. A{" "}
        <ExternalLink href={PQ_DOCS} className="text-fog">
          PostQuantumCurator
        </ExternalLink>{" "}
        can hold this role instead.
      </p>
    );
  }
  const relay = /^0x0{40}$/i.test(k.operator);
  return (
    <div className="rounded-[2px] border border-brass/50 px-3 py-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="type-label">Curator key</span>
        <span className="type-dense font-medium text-brass-bright">Hash-based, post-quantum</span>
      </div>
      <p className="mt-1 text-[12px] leading-[1.45] text-steel">
        Each action needs a one-time WOTS+ signature over keccak-256, verified on-chain. No ECDSA key can call the vault.{" "}
        <ExternalLink href={PQ_DOCS} className="text-fog">
          How it works
        </ExternalLink>
      </p>
      <dl className="mt-1 grid grid-cols-2 gap-x-4">
        <Fixed label="Keys used" value={`${fmtInt(k.used)} of ${fmtInt(k.capacity)}`} />
        <Fixed label="Epoch" value={fmtInt(k.epoch)} />
        <Fixed label={relay ? "Relay" : "Operator"} value={relay ? "anyone" : shortHex(k.operator, 4, 4)} />
        <Fixed label="Root" value={shortHex(k.root, 4, 4)} />
      </dl>
    </div>
  );
}

function Fixed({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-[2px]">
      <dt className="type-dense text-steel">{label}</dt>
      <dd className="type-dense num text-fog">{value}</dd>
    </div>
  );
}

function ParamTable({
  rows,
  preview,
  showPending,
}: {
  rows: { def: Def; current: string | number | undefined; bound?: string; pending?: string }[];
  preview?: boolean;
  showPending?: boolean;
}) {
  return (
    <div className="pane-scroll">
      <table className={cx("w-full min-w-[420px]", preview && "opacity-90")}>
        <thead>
          <tr className="type-label text-left">
            <th scope="col" className="py-1 pr-2 font-medium">Parameter</th>
            <th scope="col" className="px-2 py-1 text-right font-medium">{preview ? "Default" : "Current"}</th>
            {showPending ? <th scope="col" className="px-2 py-1 text-right font-medium">Pending</th> : null}
            {!preview ? <th scope="col" className="py-1 pl-2 text-right font-medium">Bound</th> : null}
          </tr>
        </thead>
        <tbody className="type-dense num">
          {rows.map(({ def, current, bound, pending }) => {
            const changed = showPending && pending != null && String(pending) !== String(current);
            return (
              <tr key={def.k} className="border-t border-slate/60">
                <th scope="row" className="py-[3px] pr-2 text-left font-normal text-steel">{def.label}</th>
                <td className="px-2 py-[3px] text-right text-fog">{fmt(current, def.unit)}</td>
                {showPending ? (
                  <td className={cx("px-2 py-[3px] text-right", changed ? "text-transit" : "text-steel/70")}>{changed ? fmt(pending, def.unit) : "same"}</td>
                ) : null}
                {!preview ? (
                  <td className="py-[3px] pl-2 text-right text-steel">{def.bound && bound != null ? `${def.bound.op} ${fmt(bound, def.unit)}` : ""}</td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export type { ParamsJSON };
